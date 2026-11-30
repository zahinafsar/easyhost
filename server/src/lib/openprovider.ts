import { env } from "./env.js";

const TOKEN_TTL_MS = 12 * 60 * 60 * 1000;

let cachedToken: { value: string; expiresAt: number } | null = null;

type Envelope<T> = { code?: number; desc?: string; data?: T };

export class OpenproviderError extends Error {
  code: number;

  constructor(message: string, code: number) {
    super(message);
    this.code = code;
  }
}

const login = async () => {
  if (cachedToken && cachedToken.expiresAt > Date.now()) {
    return cachedToken.value;
  }
  const response = await fetch(`${env.openprovider.apiUrl}/auth/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ username: env.openprovider.username, password: env.openprovider.password, ip: "0.0.0.0" }),
  });
  const body = (await response.json().catch(() => ({}))) as Envelope<{ token?: string }>;
  if (!response.ok || body.code || !body.data?.token) {
    throw new OpenproviderError(`Openprovider login failed: ${body.desc ?? response.status}`, body.code ?? response.status);
  }
  cachedToken = { value: body.data.token, expiresAt: Date.now() + TOKEN_TTL_MS };
  return cachedToken.value;
};

const call = async <T>(method: string, pathname: string, body?: unknown, retried = false): Promise<T> => {
  const token = await login();
  const init: RequestInit = { method, headers: { "content-type": "application/json", authorization: `Bearer ${token}` } };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const response = await fetch(`${env.openprovider.apiUrl}${pathname}`, init);
  if (response.status === 401 && !retried) {
    cachedToken = null;
    return call<T>(method, pathname, body, true);
  }
  const parsed = (await response.json().catch(() => ({}))) as Envelope<T>;
  if (!response.ok || parsed.code) {
    throw new OpenproviderError(parsed.desc || `Openprovider request failed (${response.status})`, parsed.code ?? response.status);
  }
  return parsed.data as T;
};

export const splitDomain = (domain: string) => {
  const index = domain.indexOf(".");
  return { name: domain.slice(0, index), extension: domain.slice(index + 1) };
};

type Price = { price?: number; currency?: string };

type CheckResult = {
  domain?: string;
  status?: string;
  is_premium?: boolean;
  price?: { product?: Price; reseller?: Price };
};

const toCents = (price: Price | undefined) => {
  if (!price || typeof price.price !== "number" || price.currency !== "USD") {
    return null;
  }
  return Math.round(price.price * 100);
};

export const checkDomains = async (domains: string[]) => {
  const data = await call<{ results?: CheckResult[] }>("POST", "/domains/check", {
    domains: domains.map(splitDomain),
    with_price: true,
  });
  return (data.results ?? []).map((result) => ({
    domain: (result.domain ?? "").toLowerCase(),
    available: result.status === "free" && !result.is_premium,
    premium: !!result.is_premium,
    costCents: toCents(result.price?.reseller),
  }));
};

export const operationCostCents = async (domain: string, operation: "create" | "renew") => {
  const { name, extension } = splitDomain(domain);
  const query = new URLSearchParams({ "domain.name": name, "domain.extension": extension, operation, period: "1" });
  const data = await call<{ is_premium?: boolean; price?: { reseller?: Price } }>("GET", `/domains/prices?${query}`);
  if (data.is_premium) {
    return null;
  }
  return toCents(data.price?.reseller);
};

export type ContactInput = {
  firstName: string;
  lastName: string;
  companyName?: string | null;
  email: string;
  phoneCountryCode: string;
  phoneNumber: string;
  street: string;
  houseNumber: string;
  zipcode: string;
  city: string;
  state?: string | null;
  country: string;
};

export const createCustomer = async (contact: ContactInput) => {
  const digits = contact.phoneNumber.replace(/\D/g, "");
  const data = await call<{ handle?: string }>("POST", "/customers", {
    name: { first_name: contact.firstName, last_name: contact.lastName },
    company_name: contact.companyName ?? "",
    email: contact.email,
    phone: { country_code: contact.phoneCountryCode, area_code: digits.slice(0, 3), subscriber_number: digits.slice(3) },
    address: {
      street: contact.street,
      number: contact.houseNumber,
      zipcode: contact.zipcode,
      city: contact.city,
      state: contact.state ?? "",
      country: contact.country,
    },
  });
  if (!data.handle) {
    throw new OpenproviderError("Openprovider did not return a contact handle", 0);
  }
  return data.handle;
};

type DomainData = { id?: number; status?: string; renewal_date?: string; expiration_date?: string };

const parseDate = (value: string | undefined) => {
  if (!value) {
    return null;
  }
  const date = new Date(value.replace(" ", "T") + "Z");
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date;
};

const domainDates = (data: DomainData) => parseDate(data.renewal_date) ?? parseDate(data.expiration_date);

export const registerDomain = async (domain: string, handle: string) => {
  const data = await call<DomainData>("POST", "/domains", {
    domain: splitDomain(domain),
    period: 1,
    owner_handle: handle,
    admin_handle: handle,
    tech_handle: handle,
    billing_handle: handle,
    ns_group: "dns-openprovider",
    autorenew: "off",
  });
  if (!data.id) {
    throw new OpenproviderError("Openprovider did not return a domain id", 0);
  }
  return { providerDomainId: data.id, expiresAt: domainDates(data) };
};

export const renewDomain = async (providerDomainId: number, domain: string) => {
  await call("POST", `/domains/${providerDomainId}/renew`, { id: providerDomainId, domain: splitDomain(domain), period: 1 });
};

export const fetchDomainExpiry = async (providerDomainId: number) => {
  const data = await call<DomainData>("GET", `/domains/${providerDomainId}`);
  return domainDates(data);
};

export type DnsRecord = { name: string; type: string; value: string; ttl: number; prio?: number };

const relativeName = (name: string, domain: string) => {
  const lower = name.toLowerCase().replace(/\.$/, "");
  if (lower === domain || lower === "" || lower === "@") {
    return "";
  }
  if (lower.endsWith(`.${domain}`)) {
    return lower.slice(0, -(domain.length + 1));
  }
  return lower;
};

const toApiRecord = (record: DnsRecord, domain: string) => {
  const result: Record<string, unknown> = { name: relativeName(record.name, domain), type: record.type, value: record.value, ttl: record.ttl };
  if (record.prio !== undefined) {
    result.prio = record.prio;
  }
  return result;
};

export const createZone = async (domain: string, records: DnsRecord[]) => {
  await call("POST", "/dns/zones", {
    domain: splitDomain(domain),
    type: "master",
    records: records.map((record) => toApiRecord(record, domain)),
  });
};

const MANAGED_TYPES = ["A", "AAAA", "CNAME", "MX", "TXT", "CAA", "SRV"];

export const listRecords = async (domain: string) => {
  const data = await call<{ results?: (DnsRecord & { prio?: number })[] }>("GET", `/dns/zones/${domain}/records?limit=500`);
  return (data.results ?? [])
    .filter((record) => MANAGED_TYPES.includes(record.type))
    .map((record) => {
      const result: DnsRecord = { name: relativeName(record.name, domain), type: record.type, value: record.value, ttl: record.ttl };
      if (record.type === "MX" || record.type === "SRV") {
        result.prio = record.prio ?? 0;
      }
      return result;
    });
};

export const updateRecords = async (domain: string, changes: { add?: DnsRecord[]; remove?: DnsRecord[] }) => {
  await call("PUT", `/dns/zones/${domain}`, {
    domain: splitDomain(domain),
    records: {
      add: (changes.add ?? []).map((record) => toApiRecord(record, domain)),
      remove: (changes.remove ?? []).map((record) => toApiRecord(record, domain)),
    },
  });
};
