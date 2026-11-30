import type { DomainOrder } from "@prisma/client";
import { prisma } from "./prisma.js";
import { env } from "./env.js";
import { payments } from "./payments.js";
import { DOMAIN_PRICING } from "./plans.js";
import { isPlatformHostname } from "./domains.js";
import {
  checkDomains,
  createCustomer,
  createZone,
  fetchDomainExpiry,
  listRecords,
  operationCostCents,
  registerDomain,
  renewDomain,
  updateRecords,
  type ContactInput,
  type DnsRecord,
} from "./openprovider.js";

const DEFAULT_TTL = 900;

export const priceWithMarkup = (costCents: number) => costCents + DOMAIN_PRICING.markupCents;

const defaultRecords = (): DnsRecord[] => [
  { name: "", type: "A", value: env.publicIp, ttl: DEFAULT_TTL },
  { name: "www", type: "A", value: env.publicIp, ttl: DEFAULT_TTL },
];

const errorMessage = (error: unknown) => {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
};

const candidates = (query: string) => {
  const cleaned = query.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  const dot = cleaned.indexOf(".");
  if (dot > 0) {
    const name = cleaned.slice(0, dot);
    const exact = cleaned;
    const others = DOMAIN_PRICING.suggestedExtensions.map((extension) => `${name}.${extension}`).filter((domain) => domain !== exact);
    return [exact, ...others];
  }
  return DOMAIN_PRICING.suggestedExtensions.map((extension) => `${cleaned}.${extension}`);
};

export const searchDomains = async (query: string) => {
  const domains = candidates(query).filter((domain) => !isPlatformHostname(domain));
  const results = await checkDomains(domains);
  const byName = new Map(results.map((result) => [result.domain, result]));
  return domains.map((domain) => {
    const result = byName.get(domain);
    if (!result || result.costCents === null) {
      return { domain, available: false, premium: result?.premium ?? false, priceCents: null };
    }
    return { domain, available: result.available, premium: result.premium, priceCents: priceWithMarkup(result.costCents) };
  });
};

export const saveContact = async (userId: string, contact: ContactInput) => {
  const handle = await createCustomer(contact);
  const data = {
    handle,
    firstName: contact.firstName,
    lastName: contact.lastName,
    companyName: contact.companyName || null,
    email: contact.email,
    phoneCountryCode: contact.phoneCountryCode,
    phoneNumber: contact.phoneNumber,
    street: contact.street,
    houseNumber: contact.houseNumber,
    zipcode: contact.zipcode,
    city: contact.city,
    state: contact.state || null,
    country: contact.country,
  };
  return prisma.domainContact.upsert({ where: { userId }, create: { userId, ...data }, update: data });
};

const redirectUrl = (orderId: string) => `${env.appUrl}/domains?order=${orderId}`;

export const startRegisterCheckout = async (user: { id: string; email: string }, domain: string) => {
  const contact = await prisma.domainContact.findUnique({ where: { userId: user.id } });
  if (!contact) {
    return { error: "Add your registrant contact details first" } as const;
  }
  if (isPlatformHostname(domain)) {
    return { error: `${domain} can't be registered` } as const;
  }
  const existing = await prisma.registeredDomain.findUnique({ where: { name: domain } });
  if (existing) {
    return { error: `${domain} is already registered` } as const;
  }
  const [result] = await checkDomains([domain]);
  if (!result || !result.available || result.costCents === null) {
    return { error: `${domain} is not available` } as const;
  }
  const priceCents = priceWithMarkup(result.costCents);
  const order = await prisma.domainOrder.create({
    data: { userId: user.id, kind: "REGISTER", domainName: domain, priceCents, costCents: result.costCents },
  });
  const checkout = await payments.createDomainCheckout(
    user,
    { id: order.id, name: `Domain ${domain}`, description: `Registration of ${domain} for 1 year`, amountCents: priceCents },
    redirectUrl(order.id),
  );
  if (!checkout) {
    await prisma.domainOrder.delete({ where: { id: order.id } });
    return { error: "Could not start checkout. Try again." } as const;
  }
  return { url: checkout.url, orderId: order.id } as const;
};

export const startRenewCheckout = async (user: { id: string; email: string }, domainId: string) => {
  const domain = await prisma.registeredDomain.findFirst({ where: { id: domainId, userId: user.id } });
  if (!domain) {
    return { error: "Domain not found" } as const;
  }
  const costCents = await operationCostCents(domain.name, "renew");
  if (costCents === null) {
    return { error: `Renewal price for ${domain.name} is not available. Contact support.` } as const;
  }
  const priceCents = priceWithMarkup(costCents);
  const order = await prisma.domainOrder.create({
    data: { userId: user.id, kind: "RENEW", domainName: domain.name, domainId: domain.id, priceCents, costCents },
  });
  const checkout = await payments.createDomainCheckout(
    user,
    { id: order.id, name: `Renew ${domain.name}`, description: `Renewal of ${domain.name} for 1 year`, amountCents: priceCents },
    redirectUrl(order.id),
  );
  if (!checkout) {
    await prisma.domainOrder.delete({ where: { id: order.id } });
    return { error: "Could not start checkout. Try again." } as const;
  }
  return { url: checkout.url, orderId: order.id } as const;
};

const failOrder = async (order: DomainOrder, error: string) => {
  console.error("[registrar] order failed", order.id, order.domainName, error);
  await prisma.domainOrder.update({ where: { id: order.id }, data: { status: "FAILED", error } });
};

export const ensureZone = async (domainId: string) => {
  const domain = await prisma.registeredDomain.findUniqueOrThrow({ where: { id: domainId } });
  if (domain.dnsReady) {
    return domain;
  }
  try {
    await createZone(domain.name, defaultRecords());
  } catch (error) {
    const existing = await listRecords(domain.name).catch(() => null);
    if (!existing) {
      throw error;
    }
  }
  return prisma.registeredDomain.update({ where: { id: domain.id }, data: { dnsReady: true } });
};

const completeRegister = async (order: DomainOrder) => {
  const contact = await prisma.domainContact.findUnique({ where: { userId: order.userId } });
  if (!contact) {
    await failOrder(order, "Registrant contact is missing. Contact support for a refund.");
    return;
  }
  const taken = await prisma.registeredDomain.findUnique({ where: { name: order.domainName } });
  if (taken) {
    await failOrder(order, `${order.domainName} was registered by someone else. Contact support for a refund.`);
    return;
  }
  let registered: Awaited<ReturnType<typeof registerDomain>>;
  try {
    registered = await registerDomain(order.domainName, contact.handle);
  } catch (error) {
    await failOrder(order, `Registration failed: ${errorMessage(error)}. Contact support for a refund.`);
    return;
  }
  const domain = await prisma.registeredDomain.create({
    data: { userId: order.userId, name: order.domainName, providerDomainId: registered.providerDomainId, expiresAt: registered.expiresAt },
  });
  await prisma.domainOrder.update({ where: { id: order.id }, data: { status: "COMPLETED", domainId: domain.id, error: null } });
  await ensureZone(domain.id).catch((error) => console.error("[registrar] zone setup failed", domain.name, error));
};

const completeRenew = async (order: DomainOrder) => {
  let domain = null;
  if (order.domainId) {
    domain = await prisma.registeredDomain.findUnique({ where: { id: order.domainId } });
  }
  if (!domain) {
    await failOrder(order, "Domain no longer exists. Contact support for a refund.");
    return;
  }
  try {
    await renewDomain(domain.providerDomainId, domain.name);
  } catch (error) {
    await failOrder(order, `Renewal failed: ${errorMessage(error)}. Contact support for a refund.`);
    return;
  }
  const expiresAt = await fetchDomainExpiry(domain.providerDomainId).catch(() => null);
  const data: { status: "ACTIVE"; expiresAt?: Date } = { status: "ACTIVE" };
  if (expiresAt) {
    data.expiresAt = expiresAt;
  }
  await prisma.registeredDomain.update({ where: { id: domain.id }, data });
  await prisma.domainOrder.update({ where: { id: order.id }, data: { status: "COMPLETED", error: null } });
};

export const handleDomainPayment = async (event: { domainOrderId: string; paymentId: string; amountCents: number }) => {
  const order = await prisma.domainOrder.findUnique({ where: { id: event.domainOrderId } });
  if (!order) {
    console.error("[registrar] payment for unknown order", event.domainOrderId);
    return;
  }
  if (event.amountCents !== order.priceCents) {
    console.error("[registrar] payment amount mismatch", order.id, event.amountCents, order.priceCents);
    return;
  }
  const { count } = await prisma.domainOrder.updateMany({
    where: { id: order.id, status: "PENDING", paymentId: null },
    data: { status: "PROCESSING", paymentId: event.paymentId, paidAt: new Date() },
  });
  if (!count) {
    return;
  }
  const claimed = { ...order, status: "PROCESSING" as const, paymentId: event.paymentId };
  try {
    if (order.kind === "REGISTER") {
      await completeRegister(claimed);
      return;
    }
    await completeRenew(claimed);
  } catch (error) {
    await failOrder(claimed, `${errorMessage(error)}. Contact support for a refund.`);
  }
};

export const failInterruptedDomainOrders = async () => {
  const { count } = await prisma.domainOrder.updateMany({
    where: { status: "PROCESSING" },
    data: { status: "FAILED", error: "Processing was interrupted. Contact support, we will finish or refund it." },
  });
  if (count) {
    console.error(`[registrar] marked ${count} interrupted domain orders as failed`);
  }
};

export const domainRecords = async (domainId: string) => {
  const domain = await ensureZone(domainId);
  return listRecords(domain.name);
};

export const addDomainRecord = async (domainId: string, record: DnsRecord) => {
  const domain = await ensureZone(domainId);
  await updateRecords(domain.name, { add: [record] });
};

export const removeDomainRecord = async (domainId: string, record: DnsRecord) => {
  const domain = await ensureZone(domainId);
  await updateRecords(domain.name, { remove: [record] });
};
