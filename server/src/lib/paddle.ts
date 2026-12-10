import { createHmac, timingSafeEqual } from "node:crypto";
import type { PaidPlan, SubscriptionStatus } from "@prisma/client";
import { env } from "./env.js";
import type { PaymentEvent, PaymentProvider, ProviderSubscription } from "./payments.js";

const SIGNATURE_MAX_AGE_SECONDS = 300;
const WEBHOOK_IPS_TTL_MS = 60 * 60 * 1000;
const WEBHOOK_IPS_RETRY_MS = 60 * 1000;

let apiBase = "https://sandbox-api.paddle.com";
if (env.paddle.environment === "production") {
  apiBase = "https://api.paddle.com";
}

const paddleRequest = async <T>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T | null> => {
  let body: string | undefined;
  if (init.body !== undefined) {
    body = JSON.stringify(init.body);
  }
  const response = await fetch(`${apiBase}${path}`, {
    method: init.method ?? "GET",
    headers: {
      Authorization: `Bearer ${env.paddle.apiKey}`,
      "Content-Type": "application/json",
    },
    body,
  });
  if (!response.ok) {
    console.error("[paddle]", init.method ?? "GET", path, response.status, await response.text());
    return null;
  }
  const json = (await response.json()) as { data: T };
  return json.data;
};

let webhookIps: Set<string> | null = null;
let webhookIpsFetchedAt = 0;
let webhookIpsAttemptedAt = 0;

const refreshWebhookIps = async () => {
  webhookIpsAttemptedAt = Date.now();
  try {
    const response = await fetch(`${apiBase}/ips`);
    if (!response.ok) {
      console.error("[paddle] webhook IP list fetch failed", response.status);
      return;
    }
    const json = (await response.json()) as { data?: { ipv4_cidrs?: unknown } };
    const cidrs = json.data?.ipv4_cidrs;
    if (!Array.isArray(cidrs) || !cidrs.length) {
      console.error("[paddle] webhook IP list is empty");
      return;
    }
    const ips = new Set<string>();
    for (const cidr of cidrs) {
      if (typeof cidr !== "string" || !cidr.endsWith("/32")) {
        console.error("[paddle] unexpected webhook CIDR", cidr);
        return;
      }
      ips.add(cidr.slice(0, -3));
    }
    webhookIps = ips;
    webhookIpsFetchedAt = Date.now();
  } catch (error) {
    console.error("[paddle] webhook IP list fetch failed", error);
  }
};

const isWebhookSource = async (ip: string | null) => {
  if (!ip) {
    return false;
  }
  const now = Date.now();
  const stale = now - webhookIpsFetchedAt > WEBHOOK_IPS_TTL_MS;
  if (stale && now - webhookIpsAttemptedAt > WEBHOOK_IPS_RETRY_MS) {
    await refreshWebhookIps();
  }
  if (!webhookIps) {
    return false;
  }
  return webhookIps.has(ip.replace(/^::ffff:/, ""));
};

const verifySignature = (rawBody: string, header: string | undefined) => {
  if (!header) {
    return false;
  }
  const parts = new Map(
    header.split(";").map((part) => {
      const [key, ...rest] = part.split("=");
      return [key.trim(), rest.join("=").trim()] as const;
    }),
  );
  const ts = parts.get("ts");
  const signature = parts.get("h1");
  if (!ts || !signature || !/^\d+$/.test(ts) || !/^[0-9a-f]+$/i.test(signature)) {
    return false;
  }
  if (Math.abs(Date.now() / 1000 - Number(ts)) > SIGNATURE_MAX_AGE_SECONDS) {
    return false;
  }
  const expected = createHmac("sha256", env.paddle.webhookSecret).update(`${ts}:${rawBody}`).digest("hex");
  const a = Buffer.from(signature, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
};

const toDate = (value: unknown) => {
  if (typeof value !== "string" || !value) {
    return null;
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return date;
};

type PaddleSubscription = {
  id?: string;
  status?: string;
  customer_id?: string;
  next_billed_at?: string | null;
  canceled_at?: string | null;
  current_billing_period?: { ends_at?: string } | null;
  scheduled_change?: { action?: string; effective_at?: string } | null;
  items?: { price?: { id?: string } }[];
  custom_data?: Record<string, unknown> | null;
  transaction_id?: string | null;
};

const mapStatus = (data: PaddleSubscription): SubscriptionStatus => {
  if (data.status === "active" || data.status === "trialing") {
    if (data.scheduled_change?.action === "cancel") {
      return "CANCELLED";
    }
    return "ACTIVE";
  }
  if (data.status === "past_due") {
    return "PAST_DUE";
  }
  return "EXPIRED";
};

const priceIds = (): Record<PaidPlan, string> => {
  return { PRO: env.paddle.proPriceId, ENTERPRISE: env.paddle.enterprisePriceId };
};

const planOfItems = (items: PaddleSubscription["items"]): PaidPlan | null => {
  const ids = (items ?? []).map((item) => item.price?.id);
  if (ids.includes(env.paddle.enterprisePriceId)) {
    return "ENTERPRISE";
  }
  if (ids.includes(env.paddle.proPriceId)) {
    return "PRO";
  }
  return null;
};

const toSubscription = (data: PaddleSubscription, portalUrl: string | null): ProviderSubscription | null => {
  const plan = planOfItems(data.items);
  if (!data.id || !plan) {
    return null;
  }
  const status = mapStatus(data);
  let endsAt = toDate(data.canceled_at);
  if (status === "CANCELLED") {
    endsAt = toDate(data.scheduled_change?.effective_at) ?? toDate(data.current_billing_period?.ends_at);
  }
  return {
    providerSubscriptionId: data.id,
    status,
    plan,
    renewsAt: toDate(data.next_billed_at),
    endsAt,
    portalUrl,
    customerId: data.customer_id ?? null,
  };
};

type PaddleTransaction = {
  id?: string;
  status?: string;
  origin?: string;
  subscription_id?: string | null;
  customer_id?: string | null;
  currency_code?: string;
  custom_data?: Record<string, unknown> | null;
  items?: { price?: { product_id?: string; unit_price?: { amount?: string; currency_code?: string } } }[];
  details?: { totals?: { grand_total?: string } } | null;
};

type PaddleAdjustment = {
  id?: string;
  action?: string;
  status?: string;
  transaction_id?: string | null;
  totals?: { total?: string } | null;
};

const paidCents = (transaction: PaddleTransaction | null) => {
  const amount = Number(transaction?.details?.totals?.grand_total);
  if (!Number.isFinite(amount)) {
    return null;
  }
  return amount;
};

const parseWebhook = (rawBody: string, headers: Record<string, string | undefined>): PaymentEvent | null => {
  if (!verifySignature(rawBody, headers["paddle-signature"])) {
    return null;
  }
  let body: { event_type?: string; data?: unknown };
  try {
    body = JSON.parse(rawBody);
  } catch {
    return null;
  }
  const eventType = body.event_type ?? "";

  if (eventType === "transaction.completed") {
    const data = (body.data ?? {}) as PaddleTransaction;
    if (!data.id) {
      return { type: "ignored" };
    }
    if (data.subscription_id && data.origin === "subscription_recurring") {
      return { type: "subscription.renewed", providerSubscriptionId: data.subscription_id, paymentId: data.id, amountCents: paidCents(data) };
    }
    const purchaseId = data.custom_data?.purchase_id;
    if (data.custom_data?.kind !== "tokens" || typeof purchaseId !== "string") {
      return { type: "ignored" };
    }
    const tokenItem = data.items?.length === 1 && data.items[0].price?.product_id === env.paddle.tokensProductId;
    if (!tokenItem || data.currency_code !== "USD") {
      return { type: "ignored" };
    }
    return {
      type: "tokens.paid",
      purchaseId,
      transactionId: data.id,
      amountCents: Number(data.items?.[0]?.price?.unit_price?.amount ?? 0),
      customerId: data.customer_id ?? null,
    };
  }

  if (eventType === "adjustment.created" || eventType === "adjustment.updated") {
    const data = (body.data ?? {}) as PaddleAdjustment;
    const amount = Number(data.totals?.total);
    if (!data.id || !data.transaction_id || data.action !== "refund" || data.status !== "approved" || !Number.isFinite(amount) || amount <= 0) {
      return { type: "ignored" };
    }
    return { type: "payment.refunded", refundId: data.id, transactionId: data.transaction_id, amountCents: amount };
  }

  if (!eventType.startsWith("subscription.")) {
    return { type: "ignored" };
  }
  const data = (body.data ?? {}) as PaddleSubscription;
  const subscription = toSubscription(data, null);
  if (!subscription) {
    return { type: "ignored" };
  }
  if (eventType === "subscription.created") {
    let userId: string | null = null;
    if (typeof data.custom_data?.user_id === "string") {
      userId = data.custom_data.user_id;
    }
    return { type: "subscription.created", userId, subscription, transactionId: data.transaction_id ?? null };
  }
  return { type: "subscription.updated", subscription };
};

const portalUrlFor = async (customerId: string, subscriptionId: string) => {
  const session = await paddleRequest<{ urls?: { general?: { overview?: string } } }>(`/customers/${customerId}/portal-sessions`, {
    method: "POST",
    body: { subscription_ids: [subscriptionId] },
  });
  return session?.urls?.general?.overview ?? null;
};

const checkoutUrl = (transaction: { id?: string; checkout?: { url?: string | null } } | null) => {
  if (!transaction?.id || !transaction.checkout?.url) {
    return null;
  }
  return { transactionId: transaction.id, url: transaction.checkout.url };
};

export const paddleProvider: PaymentProvider = {
  name: "paddle",
  clientConfig: (customerId) => {
    return {
      environment: env.paddle.environment,
      clientToken: env.paddle.clientToken,
      priceIds: priceIds(),
      customerId,
    };
  },
  createSubscriptionCheckout: async (user, plan) => {
    const transaction = await paddleRequest<{ id?: string; checkout?: { url?: string | null } }>("/transactions", {
      method: "POST",
      body: {
        items: [{ price_id: priceIds()[plan], quantity: 1 }],
        custom_data: { user_id: user.id },
      },
    });
    return checkoutUrl(transaction);
  },
  transactionAmount: async (transactionId) => {
    return paidCents(await paddleRequest<PaddleTransaction>(`/transactions/${transactionId}`));
  },
  createTokenCheckout: async (user, purchase) => {
    const transaction = await paddleRequest<{ id?: string; checkout?: { url?: string | null } }>("/transactions", {
      method: "POST",
      body: {
        items: [
          {
            quantity: 1,
            price: {
              product_id: env.paddle.tokensProductId,
              description: `${purchase.tokens} AI tokens`,
              name: `${purchase.tokens.toLocaleString("en-US")} AI tokens`,
              unit_price: { amount: String(purchase.amountCents), currency_code: "USD" },
              tax_mode: "account_setting",
              quantity: { minimum: 1, maximum: 1 },
            },
          },
        ],
        currency_code: "USD",
        custom_data: { kind: "tokens", purchase_id: purchase.id, user_id: user.id },
      },
    });
    return checkoutUrl(transaction);
  },
  fetchSubscription: async (providerSubscriptionId) => {
    const data = await paddleRequest<PaddleSubscription>(`/subscriptions/${providerSubscriptionId}`);
    if (!data) {
      return null;
    }
    let portalUrl: string | null = null;
    if (data.customer_id && data.id) {
      portalUrl = await portalUrlFor(data.customer_id, data.id);
    }
    return toSubscription(data, portalUrl);
  },
  cancelSubscription: async (providerSubscriptionId) => {
    const data = await paddleRequest<PaddleSubscription>(`/subscriptions/${providerSubscriptionId}/cancel`, {
      method: "POST",
      body: { effective_from: "next_billing_period" },
    });
    if (!data) {
      return null;
    }
    return toSubscription(data, null);
  },
  changePlan: async (providerSubscriptionId, plan) => {
    const data = await paddleRequest<PaddleSubscription>(`/subscriptions/${providerSubscriptionId}`, {
      method: "PATCH",
      body: {
        items: [{ price_id: priceIds()[plan], quantity: 1 }],
        proration_billing_mode: "prorated_immediately",
        on_payment_failure: "prevent_change",
      },
    });
    if (!data) {
      return null;
    }
    return toSubscription(data, null);
  },
  resumeSubscription: async (providerSubscriptionId) => {
    const data = await paddleRequest<PaddleSubscription>(`/subscriptions/${providerSubscriptionId}`, {
      method: "PATCH",
      body: { scheduled_change: null },
    });
    if (!data) {
      return null;
    }
    return toSubscription(data, null);
  },
  parseWebhook,
  isWebhookSource,
};
