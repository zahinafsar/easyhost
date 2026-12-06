import { Hono } from "hono";
import { getConnInfo } from "@hono/node-server/conninfo";
import { billingOverview, billingPortalUrl, cancelSubscription, changePlan, handlePaymentEvent, resumeSubscription, startCheckout } from "../lib/billing.js";
import { planChoiceSchema } from "../lib/validations.js";
import { validate } from "../lib/validator.js";
import { payments } from "../lib/payments.js";
import { requireUser } from "../middleware/require-user.js";
import type { UserEnv } from "../lib/types.js";

const COUNTRY_HEADERS = ["cf-ipcountry", "x-vercel-ip-country", "x-country-code"];

const requestCountry = (header: (name: string) => string | undefined) => {
  for (const name of COUNTRY_HEADERS) {
    const value = header(name)?.trim().toUpperCase();
    if (value && /^[A-Z]{2}$/.test(value) && value !== "XX") {
      return value;
    }
  }
  return null;
};

export const billingRoutes = new Hono<UserEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    return c.json(await billingOverview(c.get("user").id, requestCountry((name) => c.req.header(name))));
  })
  .post("/checkout", validate("json", planChoiceSchema), async (c) => {
    const result = await startCheckout(c.get("user"), c.req.valid("json").plan);
    if ("error" in result) {
      return c.json({ error: result.error }, 400);
    }
    return c.json({ url: result.url, transactionId: result.transactionId });
  })
  .post("/change", validate("json", planChoiceSchema), async (c) => {
    const result = await changePlan(c.get("user").id, c.req.valid("json").plan);
    if ("error" in result) {
      return c.json({ error: result.error }, 400);
    }
    return c.json(result);
  })
  .post("/cancel", async (c) => {
    const result = await cancelSubscription(c.get("user").id);
    if ("error" in result) {
      return c.json({ error: result.error }, 400);
    }
    return c.json(result);
  })
  .post("/resume", async (c) => {
    const result = await resumeSubscription(c.get("user").id);
    if ("error" in result) {
      return c.json({ error: result.error }, 400);
    }
    return c.json(result);
  })
  .get("/portal", async (c) => {
    const url = await billingPortalUrl(c.get("user").id);
    if (!url) {
      return c.json({ error: "Could not open billing. Try again." }, 404);
    }
    return c.json({ url });
  });

const webhookSourceIp = (c: Parameters<typeof getConnInfo>[0]) => {
  const cloudflare = c.req.header("cf-connecting-ip")?.trim();
  if (cloudflare) {
    return cloudflare;
  }
  const forwarded = c.req.header("x-forwarded-for")?.split(",").map((part) => part.trim()).filter(Boolean);
  if (forwarded?.length) {
    return forwarded[forwarded.length - 1];
  }
  return getConnInfo(c).remote.address ?? null;
};

export const paymentWebhookRoutes = new Hono().post("/", async (c) => {
  const ip = webhookSourceIp(c);
  if (!(await payments.isWebhookSource(ip))) {
    console.error("[payments webhook] rejected source", ip);
    return c.json({ error: "Forbidden" }, 403);
  }
  const raw = await c.req.text();
  const event = payments.parseWebhook(raw, {
    "paddle-signature": c.req.header("paddle-signature"),
  });
  if (!event) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  try {
    await handlePaymentEvent(event);
  } catch (error) {
    console.error("[payments webhook] handler failed", error);
    return c.json({ error: "Handler failed" }, 500);
  }
  return c.json({ received: true });
});
