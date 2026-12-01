import { Hono } from "hono";
import { billingOverview, billingPortalUrl, cancelSubscription, handlePaymentEvent, resumeSubscription, startCheckout } from "../lib/billing.js";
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
  .post("/checkout", async (c) => {
    const result = await startCheckout(c.get("user"));
    if ("error" in result) {
      return c.json({ error: result.error }, 400);
    }
    return c.json({ url: result.url, transactionId: result.transactionId });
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

export const paymentWebhookRoutes = new Hono().post("/", async (c) => {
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
