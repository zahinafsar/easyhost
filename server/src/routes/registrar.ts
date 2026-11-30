import { Hono } from "hono";
import { prisma } from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { validate } from "../lib/validator.js";
import { activateAppDomain } from "../lib/domains.js";
import { projectAccessWhere } from "../lib/project-apps.js";
import { DOMAIN_PRICING } from "../lib/plans.js";
import { OpenproviderError } from "../lib/openprovider.js";
import {
  addDomainRecord,
  domainRecords,
  removeDomainRecord,
  saveContact,
  searchDomains,
  startRegisterCheckout,
  startRenewCheckout,
} from "../lib/registrar.js";
import { connectDomainSchema, dnsRecordSchema, domainCheckoutSchema, domainContactSchema, domainSearchSchema } from "../lib/validations.js";
import { requireUser } from "../middleware/require-user.js";
import type { UserEnv } from "../lib/types.js";

const providerError = (error: unknown) => {
  if (error instanceof OpenproviderError) {
    return error.message;
  }
  throw error;
};

const contactFields = {
  firstName: true,
  lastName: true,
  companyName: true,
  email: true,
  phoneCountryCode: true,
  phoneNumber: true,
  street: true,
  houseNumber: true,
  zipcode: true,
  city: true,
  state: true,
  country: true,
} as const;

const orderFields = {
  id: true,
  kind: true,
  status: true,
  domainName: true,
  priceCents: true,
  error: true,
  createdAt: true,
} as const;

const findOwnedDomain = (userId: string, id: string) => {
  return prisma.registeredDomain.findFirst({ where: { userId, OR: [{ id }, { name: id.toLowerCase() }] } });
};

export const registrarRoutes = new Hono<UserEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const userId = c.get("user").id;
    await prisma.registeredDomain.updateMany({ where: { userId, status: "ACTIVE", expiresAt: { lt: new Date() } }, data: { status: "EXPIRED" } });
    const [domains, orders, contact, projects] = await Promise.all([
      prisma.registeredDomain.findMany({
        where: { userId },
        orderBy: { createdAt: "desc" },
        select: { id: true, name: true, status: true, dnsReady: true, expiresAt: true, createdAt: true },
      }),
      prisma.domainOrder.findMany({
        where: { userId, status: { not: "PENDING" } },
        orderBy: { createdAt: "desc" },
        take: 20,
        select: orderFields,
      }),
      prisma.domainContact.findUnique({ where: { userId }, select: contactFields }),
      prisma.app.findMany({
        where: projectAccessWhere(userId),
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          name: true,
          appEnabled: true,
          appName: true,
          projectApps: { where: { appEnabled: true, deleting: false }, select: { id: true, name: true, appName: true }, orderBy: { createdAt: "asc" } },
        },
      }),
    ]);
    const apps = projects.flatMap((project) => {
      const items = project.projectApps.map((child) => ({ id: child.id, name: child.appName ?? child.name, projectName: project.name }));
      if (project.appEnabled) {
        items.unshift({ id: project.id, name: project.appName ?? project.name, projectName: project.name });
      }
      return items;
    });
    return c.json({ domains, orders, contact, apps, markupCents: DOMAIN_PRICING.markupCents });
  })
  .get("/search", validate("query", domainSearchSchema), async (c) => {
    try {
      const results = await searchDomains(c.req.valid("query").q);
      return c.json({ results });
    } catch (error) {
      return c.json({ error: providerError(error) }, 502);
    }
  })
  .put("/contact", validate("json", domainContactSchema), async (c) => {
    try {
      await saveContact(c.get("user").id, c.req.valid("json"));
      const contact = await prisma.domainContact.findUniqueOrThrow({ where: { userId: c.get("user").id }, select: contactFields });
      return c.json({ contact });
    } catch (error) {
      return c.json({ error: providerError(error) }, 400);
    }
  })
  .post("/checkout", validate("json", domainCheckoutSchema), async (c) => {
    try {
      const result = await startRegisterCheckout(c.get("user"), c.req.valid("json").domain);
      if ("error" in result) {
        return c.json({ error: result.error }, 400);
      }
      return c.json({ url: result.url, orderId: result.orderId });
    } catch (error) {
      return c.json({ error: providerError(error) }, 502);
    }
  })
  .get("/orders/:id", async (c) => {
    const order = await prisma.domainOrder.findFirst({ where: { id: c.req.param("id"), userId: c.get("user").id }, select: orderFields });
    if (!order) {
      return c.json({ error: "Order not found" }, 404);
    }
    return c.json({ order });
  })
  .post("/domains/:id/renew", async (c) => {
    try {
      const result = await startRenewCheckout(c.get("user"), c.req.param("id"));
      if ("error" in result) {
        return c.json({ error: result.error }, 400);
      }
      return c.json({ url: result.url, orderId: result.orderId });
    } catch (error) {
      return c.json({ error: providerError(error) }, 502);
    }
  })
  .get("/domains/:id/records", async (c) => {
    const domain = await findOwnedDomain(c.get("user").id, c.req.param("id"));
    if (!domain) {
      return c.json({ error: "Domain not found" }, 404);
    }
    try {
      return c.json({ records: await domainRecords(domain.id) });
    } catch (error) {
      return c.json({ error: providerError(error) }, 502);
    }
  })
  .post("/domains/:id/records", validate("json", dnsRecordSchema), async (c) => {
    const domain = await findOwnedDomain(c.get("user").id, c.req.param("id"));
    if (!domain) {
      return c.json({ error: "Domain not found" }, 404);
    }
    try {
      await addDomainRecord(domain.id, c.req.valid("json"));
      return c.json({ records: await domainRecords(domain.id) }, 201);
    } catch (error) {
      return c.json({ error: providerError(error) }, 400);
    }
  })
  .delete("/domains/:id/records", validate("json", dnsRecordSchema), async (c) => {
    const domain = await findOwnedDomain(c.get("user").id, c.req.param("id"));
    if (!domain) {
      return c.json({ error: "Domain not found" }, 404);
    }
    try {
      await removeDomainRecord(domain.id, c.req.valid("json"));
      return c.json({ records: await domainRecords(domain.id) });
    } catch (error) {
      return c.json({ error: providerError(error) }, 400);
    }
  })
  .post("/domains/:id/connect", validate("json", connectDomainSchema), async (c) => {
    const userId = c.get("user").id;
    const domain = await findOwnedDomain(userId, c.req.param("id"));
    if (!domain) {
      return c.json({ error: "Domain not found" }, 404);
    }
    const { appId, subdomain } = c.req.valid("json");
    const app = await prisma.app.findFirst({
      where: {
        id: appId,
        appEnabled: true,
        deleting: false,
        OR: [projectAccessWhere(userId), { parentProject: projectAccessWhere(userId) }],
      },
    });
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    let hostname = domain.name;
    if (subdomain) {
      hostname = `${subdomain}.${domain.name}`;
    }
    const existing = await prisma.appDomain.findUnique({ where: { hostname } });
    if (existing) {
      return c.json({ error: `${hostname} is already connected to an app` }, 400);
    }
    try {
      const records = await domainRecords(domain.id);
      const hasAddress = records.some((record) => record.name === subdomain && ["A", "AAAA", "CNAME"].includes(record.type));
      if (!hasAddress) {
        await addDomainRecord(domain.id, { name: subdomain, type: "A", value: env.publicIp, ttl: 900 });
      }
    } catch (error) {
      return c.json({ error: providerError(error) }, 400);
    }
    const appDomain = await prisma.appDomain.create({ data: { appId: app.id, hostname } });
    const result = await activateAppDomain(appDomain, app.slug);
    if ("error" in result) {
      return c.json({ domain: await prisma.appDomain.findUniqueOrThrow({ where: { id: appDomain.id } }), pending: true, message: result.error });
    }
    return c.json({ domain: result.domain, pending: false, message: `${hostname} is live` });
  });
