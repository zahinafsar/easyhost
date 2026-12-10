import type { PaidPlan, SubscriptionStatus } from "@prisma/client";
import { paddleProvider } from "./paddle.js";

export type ProviderSubscription = {
  providerSubscriptionId: string;
  status: SubscriptionStatus;
  plan: PaidPlan;
  renewsAt: Date | null;
  endsAt: Date | null;
  portalUrl: string | null;
  customerId: string | null;
};

export type PaymentEvent =
  | { type: "subscription.created"; userId: string | null; subscription: ProviderSubscription; transactionId: string | null }
  | { type: "subscription.updated"; subscription: ProviderSubscription }
  | { type: "subscription.renewed"; providerSubscriptionId: string; paymentId: string; amountCents: number | null }
  | { type: "payment.refunded"; refundId: string; transactionId: string; amountCents: number }
  | { type: "tokens.paid"; purchaseId: string; transactionId: string; amountCents: number; customerId: string | null }
  | { type: "ignored" };

export type CheckoutSession = { transactionId: string; url: string };

export type PaymentClientConfig = { environment: "sandbox" | "production"; clientToken: string; priceIds: Record<PaidPlan, string>; customerId: string | null };

export type PaymentProvider = {
  name: string;
  clientConfig: (customerId: string | null) => PaymentClientConfig;
  createSubscriptionCheckout: (user: { id: string; email: string }, plan: PaidPlan) => Promise<CheckoutSession | null>;
  changePlan: (providerSubscriptionId: string, plan: PaidPlan) => Promise<ProviderSubscription | null>;
  createTokenCheckout: (user: { id: string; email: string }, purchase: { id: string; tokens: number; amountCents: number }) => Promise<CheckoutSession | null>;
  transactionAmount: (transactionId: string) => Promise<number | null>;
  fetchSubscription: (providerSubscriptionId: string) => Promise<ProviderSubscription | null>;
  cancelSubscription: (providerSubscriptionId: string) => Promise<ProviderSubscription | null>;
  resumeSubscription: (providerSubscriptionId: string) => Promise<ProviderSubscription | null>;
  parseWebhook: (rawBody: string, headers: Record<string, string | undefined>) => PaymentEvent | null;
  isWebhookSource: (ip: string | null) => Promise<boolean>;
};

export const payments: PaymentProvider = paddleProvider;
