import { input } from "@inquirer/prompts";
import pc from "picocolors";
import { json, request } from "../lib/api.js";
import { resolveApp, type ProjectOption } from "../lib/project.js";
import { fail, log, output, required } from "../lib/ui.js";

type RegisteredDomain = { id: string; name: string; status: string; dnsReady: boolean; expiresAt: string | null; createdAt: string };

type DomainOrder = { id: string; kind: string; status: string; domainName: string; priceCents: number; error: string | null; createdAt: string };

type Overview = {
  domains: RegisteredDomain[];
  orders: DomainOrder[];
  contact: Record<string, string | null> | null;
  apps: { id: string; name: string; projectName: string }[];
  markupCents: number;
};

type DnsRecord = { name: string; type: string; value: string; ttl: number; prio?: number };

const price = (cents: number) => `$${(cents / 100).toFixed(2)}`;

const findDomain = async (name: string) => {
  const overview = await request<Overview>("/registrar");
  const domain = overview.domains.find((item) => item.name === name.toLowerCase() || item.id === name);
  if (!domain) {
    return fail(`${name} is not one of your domains. See \`ezhst registrar list\`.`);
  }
  return domain;
};

const printRecords = (records: DnsRecord[]) => {
  if (!records.length) {
    log.info("No records.");
  }
  for (const record of records) {
    let value = record.value;
    if (record.prio !== undefined) {
      value = `${record.prio} ${record.value}`;
    }
    log.info(`${record.type.padEnd(6)} ${(record.name || "@").padEnd(24)} ${String(record.ttl).padEnd(6)} ${value}`);
  }
};

export const listRegistered = async () => {
  const overview = await request<Overview>("/registrar");
  output(overview, () => {
    if (!overview.domains.length) {
      log.info("No domains yet. Find one with `ezhst registrar search <name>`.");
    }
    for (const domain of overview.domains) {
      let renew = "";
      if (domain.expiresAt) {
        renew = `renew by ${new Date(domain.expiresAt).toLocaleDateString()}`;
      }
      log.info(`${pc.bold(domain.name.padEnd(32))} ${domain.status.padEnd(8)} ${renew}`);
    }
    for (const order of overview.orders.filter((item) => item.status === "FAILED")) {
      log.warn(`${order.domainName}: ${order.error}`);
    }
    if (!overview.contact) {
      log.dim("\nNo registrant contact yet. Add one with `ezhst registrar contact`.");
    }
  });
};

export const searchRegistrar = async (name: string) => {
  const { results } = await request<{ results: { domain: string; available: boolean; premium: boolean; priceCents: number | null }[] }>(
    `/registrar/search?q=${encodeURIComponent(name)}`,
  );
  output({ results }, () => {
    for (const result of results) {
      let status = pc.dim("taken");
      if (result.available && result.priceCents !== null) {
        status = pc.green(`${price(result.priceCents)}/year`);
      } else if (result.premium) {
        status = pc.dim("premium");
      }
      log.info(`${result.domain.padEnd(32)} ${status}`);
    }
    log.dim("\nBuy with `ezhst registrar buy <domain>`.");
  });
};

type ContactOptions = {
  firstName?: string;
  lastName?: string;
  company?: string;
  email?: string;
  phoneCountryCode?: string;
  phone?: string;
  street?: string;
  number?: string;
  zip?: string;
  city?: string;
  state?: string;
  country?: string;
};

export const setContact = async (options: ContactOptions) => {
  const ask = (message: string) => () => input({ message, required: true });
  const contact = {
    firstName: await required(options.firstName, "--first-name", ask("First name")),
    lastName: await required(options.lastName, "--last-name", ask("Last name")),
    companyName: options.company,
    email: await required(options.email, "--email", ask("Email")),
    phoneCountryCode: await required(options.phoneCountryCode, "--phone-country-code", ask("Phone country code (like +1)")),
    phoneNumber: await required(options.phone, "--phone", ask("Phone number")),
    street: await required(options.street, "--street", ask("Street")),
    houseNumber: await required(options.number, "--number", ask("House number")),
    zipcode: await required(options.zip, "--zip", ask("Postal code")),
    city: await required(options.city, "--city", ask("City")),
    state: options.state,
    country: await required(options.country, "--country", ask("Country code (like US)")),
  };
  const result = await request<{ contact: Record<string, string | null> }>("/registrar/contact", json("PUT", contact));
  output(result, () => log.success("Registrant contact saved."));
};

export const buyDomain = async (domain: string) => {
  const result = await request<{ url: string; orderId: string }>("/registrar/checkout", json("POST", { domain }));
  output(result, () => {
    log.info(`Finish payment in your browser: ${result.url}`);
    log.dim("The domain is registered once payment completes. Check with `ezhst registrar list`.");
  });
};

export const renewRegistered = async (name: string) => {
  const domain = await findDomain(name);
  const result = await request<{ url: string; orderId: string }>(`/registrar/domains/${domain.id}/renew`, { method: "POST" });
  output(result, () => log.info(`Finish payment in your browser: ${result.url}`));
};

export const listDnsRecords = async (name: string) => {
  const domain = await findDomain(name);
  const result = await request<{ records: DnsRecord[] }>(`/registrar/domains/${domain.id}/records`);
  output(result, () => printRecords(result.records));
};

type RecordOptions = { type: string; name?: string; value: string; ttl: string; prio?: string };

const toRecord = (options: RecordOptions) => {
  const record: DnsRecord = { type: options.type.toUpperCase(), name: options.name ?? "", value: options.value, ttl: Number(options.ttl) };
  if (options.prio !== undefined) {
    record.prio = Number(options.prio);
  }
  return record;
};

export const addDnsRecord = async (name: string, options: RecordOptions) => {
  const domain = await findDomain(name);
  const result = await request<{ records: DnsRecord[] }>(`/registrar/domains/${domain.id}/records`, json("POST", toRecord(options)));
  output(result, () => {
    log.success("Record added.");
    printRecords(result.records);
  });
};

export const removeDnsRecord = async (name: string, options: RecordOptions) => {
  const domain = await findDomain(name);
  const result = await request<{ records: DnsRecord[] }>(`/registrar/domains/${domain.id}/records`, json("DELETE", toRecord(options)));
  output(result, () => {
    log.success("Record removed.");
    printRecords(result.records);
  });
};

export const connectRegistered = async (name: string, options: ProjectOption & { subdomain?: string }) => {
  const domain = await findDomain(name);
  const app = await resolveApp(options);
  const result = await request<{ domain: { hostname: string; status: string }; pending: boolean; message: string }>(
    `/registrar/domains/${domain.id}/connect`,
    json("POST", { appId: app.id, subdomain: options.subdomain ?? "" }),
  );
  output(result, () => {
    if (result.pending) {
      log.warn(result.message);
      log.info(`Run \`ezhst domains verify ${result.domain.hostname}\` once DNS has propagated.`);
      return;
    }
    log.success(result.message);
  });
};
