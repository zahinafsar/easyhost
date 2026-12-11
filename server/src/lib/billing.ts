import type { App, BillingEventType, PaidPlan, Subscription, SubscriptionStatus } from "@prisma/client";
import { prisma } from "./prisma.js";
import { containerName, startContainer, stopContainer } from "./docker.js";
import { bucketSize, setBucketQuota } from "./minio.js";
import { databaseSizes, setRoleLogin } from "./userdb.js";
import { startAiApp } from "./ai-apps.js";
import { wakeUserApps } from "./sleep.js";
import { payments, type PaymentEvent, type ProviderSubscription } from "./payments.js";
import { ENTERPRISE, FREE, PRO, nextPlan, planById, type Plan } from "./plans.js";
import { MAX_PURCHASE_TOKENS, MIN_PURCHASE_TOKENS, purchaseCents } from "./tokens.js";

const WORKER_INTERVAL_MS = 5 * 60 * 1000;
const BLOCKED_BUCKET_QUOTA = 1;

export const isSubscriptionActive = (subscription: Pick<Subscription, "status" | "endsAt"> | null) => {
  if (!subscription) {
    return false;
  }
  if (subscription.status === "ACTIVE") {
    return true;
  }
  if (subscription.status === "CANCELLED" && subscription.endsAt && subscription.endsAt > new Date()) {
    return true;
  }
  return false;
};

export const planFor = (subscription: Pick<Subscription, "status" | "endsAt" | "plan"> | null): Plan => {
  if (subscription && isSubscriptionActive(subscription)) {
    return planById(subscription.plan);
  }
  return FREE;
};

export const userPlan = async (userId: string): Promise<Plan> => {
  const subscription = await prisma.subscription.findUnique({ where: { userId } });
  return planFor(subscription);
};

export const ownedAppsWhere = (userId: string) => ({ userId, appEnabled: true, deleting: false });

export const ownedDatabasesWhere = (userId: string) => ({ project: { userId, deleting: false } });

export const ownedBucketsWhere = (userId: string) => ({ project: { userId, deleting: false } });

export const projectOwnerId = async (projectId: string) => {
  const project = await prisma.app.findUniqueOrThrow({ where: { id: projectId }, select: { userId: true } });
  return project.userId;
};

export const projectEntitlement = async (projectId: string) => {
  const ownerId = await projectOwnerId(projectId);
  const plan = await userPlan(ownerId);
  return {
    plan,
    ownerId,
    limits: { apps: plan.apps, databases: plan.databases, buckets: plan.buckets, dbBytes: plan.dbBytes, storageBytes: plan.storageBytes },
  };
};

const monthStart = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
};

export const buildMinutesUsed = async (ownerId: string) => {
  const rows = await prisma.$queryRaw<{ seconds: number | null }[]>`
    SELECT SUM(EXTRACT(EPOCH FROM (COALESCE(d."finishedAt", NOW()) - d."startedAt")))::float8 AS seconds
    FROM deployments d
    JOIN apps a ON a.id = d."appId"
    WHERE a."userId" = ${ownerId} AND d."startedAt" >= ${monthStart()}
  `;
  return Math.ceil((rows[0]?.seconds ?? 0) / 60);
};

export const buildLimitError = async (projectId: string) => {
  const ownerId = await projectOwnerId(projectId);
  const plan = await userPlan(ownerId);
  if (plan.buildMinutesPerMonth === null) {
    return null;
  }
  const used = await buildMinutesUsed(ownerId);
  if (used < plan.buildMinutesPerMonth) {
    return null;
  }
  return `Monthly build time used up (${plan.buildMinutesPerMonth} minutes on ${plan.name}). It resets on the 1st of the month (UTC), or upgrade for more.`;
};

const limitMessage = (plan: Plan, noun: string, pick: (plan: Plan) => number) => {
  const message = `Your ${plan.name} plan includes ${pick(plan)} ${noun}.`;
  const next = nextPlan(plan);
  if (!next) {
    return message;
  }
  return `${message} Upgrade to ${next.name} for ${pick(next)}.`;
};

export const appLimitMessage = (plan: Plan) => {
  return limitMessage(plan, "apps", (item) => item.apps);
};

export const databaseLimitMessage = (plan: Plan) => {
  return limitMessage(plan, "databases", (item) => item.databases);
};

export const bucketLimitMessage = (plan: Plan) => {
  return limitMessage(plan, "storage buckets", (item) => item.buckets);
};

export const SUSPENDED_ERROR = "This app is paused because the account is over its plan limits. Check the Subscription page.";

const suspendApp = async (app: App) => {
  await stopContainer(containerName(app.slug)).catch((error) => console.error("[billing] stop failed", app.slug, error));
  await prisma.app.update({ where: { id: app.id }, data: { suspended: true, status: "STOPPED" } });
};

const resumeApp = async (app: App) => {
  await prisma.app.update({ where: { id: app.id }, data: { suspended: false } });
  try {
    if (app.kind === "AI") {
      await startAiApp({ ...app, suspended: false });
      return;
    }
    if (app.containerId) {
      await startContainer(containerName(app.slug));
      await prisma.app.update({ where: { id: app.id }, data: { status: "RUNNING", lastTrafficAt: new Date() } });
    }
  } catch (error) {
    console.error("[billing] resume failed", app.slug, error);
  }
};

type EnforceOptions = { quotas: boolean };

export const enforceUser = async (userId: string, options: EnforceOptions) => {
  const [plan, databases, buckets, apps] = await Promise.all([
    userPlan(userId),
    prisma.database.findMany({ where: ownedDatabasesWhere(userId), orderBy: { createdAt: "asc" } }),
    prisma.bucket.findMany({ where: ownedBucketsWhere(userId), orderBy: { createdAt: "asc" } }),
    prisma.app.findMany({ where: ownedAppsWhere(userId), orderBy: { createdAt: "asc" } }),
  ]);
  if (plan.sleepAfterMinutes === null) {
    await wakeUserApps(userId);
  }

  const sizes = await databaseSizes(databases.map((database) => database.dbName));
  for (const [index, database] of databases.entries()) {
    const over = (sizes.get(database.dbName) ?? 0) > plan.dbBytes;
    const block = over || index >= plan.databases;
    if (block !== database.blocked) {
      await setRoleLogin(database.roleName, !block);
      await prisma.database.update({ where: { id: database.id }, data: { blocked: block } });
    }
  }

  if (options.quotas) {
    for (const [index, bucket] of buckets.entries()) {
      let quota = plan.storageBytes;
      if (index >= plan.buckets) {
        quota = BLOCKED_BUCKET_QUOTA;
      }
      await setBucketQuota(bucket.minioName, quota).catch((error) => {
        console.error("[billing] bucket quota failed", bucket.minioName, error);
      });
    }
  }

  for (const [position, app] of apps.entries()) {
    const shouldSuspend = position >= plan.apps;
    if (shouldSuspend && !app.suspended) {
      await suspendApp(app);
    }
    if (!shouldSuspend && app.suspended) {
      await resumeApp(app);
    }
  }
};

export const enforceProject = async (projectId: string, options: EnforceOptions) => {
  const project = await prisma.app.findUnique({ where: { id: projectId }, select: { userId: true } });
  if (project) {
    await enforceUser(project.userId, options);
  }
};

export const billingOverview = async (userId: string, country: string | null) => {
  const [subscription, projects, databases, buckets, apps, account, buildMinutes] = await Promise.all([
    prisma.subscription.findUnique({ where: { userId } }),
    prisma.app.findMany({ where: { userId, parentProjectId: null, deleting: false }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, slug: true } }),
    prisma.database.findMany({ where: ownedDatabasesWhere(userId), select: { projectId: true, dbName: true } }),
    prisma.bucket.findMany({ where: ownedBucketsWhere(userId), select: { projectId: true, minioName: true } }),
    prisma.app.findMany({ where: ownedAppsWhere(userId), select: { id: true, parentProjectId: true } }),
    prisma.user.findUniqueOrThrow({ where: { id: userId }, select: { tokenBalance: true, billingCustomerId: true } }),
    buildMinutesUsed(userId),
  ]);
  const plan = planFor(subscription);
  const sizes = await databaseSizes(databases.map((database) => database.dbName));
  const bucketSizes = await Promise.all(buckets.map(async (bucket) => ({ projectId: bucket.projectId, bytes: await bucketSize(bucket.minioName) })));
  const items = projects.map((project) => {
    const projectDatabases = databases.filter((database) => database.projectId === project.id);
    const projectBuckets = bucketSizes.filter((bucket) => bucket.projectId === project.id);
    return {
      id: project.id,
      name: project.name,
      slug: project.slug,
      usage: {
        apps: apps.filter((app) => (app.parentProjectId ?? app.id) === project.id).length,
        databases: projectDatabases.length,
        buckets: projectBuckets.length,
        dbBytes: projectDatabases.reduce((total, database) => total + (sizes.get(database.dbName) ?? 0), 0),
        storageBytes: projectBuckets.reduce((total, bucket) => total + bucket.bytes, 0),
      },
    };
  });
  return {
    plan,
    plans: { free: FREE, pro: PRO, enterprise: ENTERPRISE },
    usage: { apps: apps.length, databases: databases.length, buckets: buckets.length, buildMinutes },
    subscription: subscription && {
      status: subscription.status,
      plan: subscription.plan,
      renewsAt: subscription.renewsAt,
      endsAt: subscription.endsAt,
    },
    tokenBalance: account.tokenBalance,
    checkout: { ...payments.clientConfig(account.billingCustomerId), country },
    projects: items,
  };
};

export const startCheckout = async (user: { id: string; email: string }, plan: PaidPlan) => {
  const subscription = await prisma.subscription.findUnique({ where: { userId: user.id } });
  if (isSubscriptionActive(subscription) || subscription?.status === "PAST_DUE") {
    return { error: "You already have a subscription. Switch plans from the Subscription page." } as const;
  }
  const checkout = await payments.createSubscriptionCheckout(user, plan);
  if (!checkout) {
    return { error: "Could not start checkout. Try again." } as const;
  }
  return checkout;
};

export const changePlan = async (userId: string, plan: PaidPlan) => {
  const subscription = await prisma.subscription.findUnique({ where: { userId } });
  if (!subscription || subscription.status !== "ACTIVE") {
    if (subscription?.status === "CANCELLED") {
      return { error: "Resume your subscription before switching plans." } as const;
    }
    return { error: "You need an active subscription to switch plans." } as const;
  }
  if (subscription.plan === plan) {
    return { error: `You are already on ${planById(plan).name}.` } as const;
  }
  const fresh = await payments.changePlan(subscription.providerSubscriptionId, plan);
  if (!fresh) {
    return { error: "Could not switch plans. Check your payment method and try again." } as const;
  }
  await prisma.subscription.update({ where: { id: subscription.id }, data: subscriptionData(fresh) });
  await recordBillingEvent({ userId, providerSubscriptionId: subscription.providerSubscriptionId, type: "PLAN_CHANGED" });
  await enforceUser(userId, { quotas: true });
  return { plan: fresh.plan } as const;
};

export const startTokenCheckout = async (user: { id: string; email: string }, tokens: number) => {
  if (!Number.isInteger(tokens) || tokens < MIN_PURCHASE_TOKENS || tokens > MAX_PURCHASE_TOKENS) {
    return { error: `Choose between ${MIN_PURCHASE_TOKENS} and ${MAX_PURCHASE_TOKENS} tokens.` } as const;
  }
  const purchase = await prisma.tokenPurchase.create({ data: { userId: user.id, tokens, amountCents: purchaseCents(tokens) } });
  const checkout = await payments.createTokenCheckout(user, purchase);
  if (!checkout) {
    await prisma.tokenPurchase.delete({ where: { id: purchase.id } });
    return { error: "Could not start checkout. Try again." } as const;
  }
  await prisma.tokenPurchase.update({ where: { id: purchase.id }, data: { transactionId: checkout.transactionId } });
  return { purchaseId: purchase.id, ...checkout } as const;
};

export const tokenPurchaseStatus = (userId: string, purchaseId: string) => {
  return prisma.tokenPurchase.findFirst({ where: { id: purchaseId, userId }, select: { id: true, tokens: true, status: true } });
};

const linkBillingCustomer = async (userId: string, customerId: string | null) => {
  if (!customerId) {
    return;
  }
  await prisma.user.update({ where: { id: userId }, data: { billingCustomerId: customerId } });
};

const creditTokenPurchase = async (event: { purchaseId: string; transactionId: string; amountCents: number; customerId: string | null }) => {
  const purchase = await prisma.tokenPurchase.findUnique({ where: { id: event.purchaseId } });
  if (!purchase || purchase.status === "PAID") {
    return;
  }
  if (purchase.transactionId !== event.transactionId || purchase.amountCents !== event.amountCents) {
    console.error("[billing] token purchase mismatch", purchase.id, event.transactionId, event.amountCents);
    return;
  }
  await linkBillingCustomer(purchase.userId, event.customerId);
  await prisma.$transaction(async (tx) => {
    const { count } = await tx.tokenPurchase.updateMany({ where: { id: purchase.id, status: "PENDING" }, data: { status: "PAID", paidAt: new Date() } });
    if (count) {
      await tx.user.update({ where: { id: purchase.userId }, data: { tokenBalance: { increment: purchase.tokens } } });
    }
  });
};

export const billingPortalUrl = async (userId: string) => {
  const subscription = await prisma.subscription.findUnique({ where: { userId } });
  if (!subscription) {
    return null;
  }
  const fresh = await payments.fetchSubscription(subscription.providerSubscriptionId);
  if (!fresh) {
    return null;
  }
  await prisma.subscription.update({ where: { id: subscription.id }, data: subscriptionData(fresh) });
  return fresh.portalUrl;
};

const changeSubscription = async (userId: string, action: "cancel" | "resume") => {
  const subscription = await prisma.subscription.findUnique({ where: { userId } });
  if (!subscription) {
    return { error: "No subscription yet" } as const;
  }
  if (action === "cancel" && subscription.status !== "ACTIVE") {
    return { error: "Only an active subscription can be cancelled." } as const;
  }
  if (action === "resume" && subscription.status !== "CANCELLED") {
    return { error: "This subscription is not scheduled to cancel." } as const;
  }
  let fresh: ProviderSubscription | null;
  if (action === "cancel") {
    fresh = await payments.cancelSubscription(subscription.providerSubscriptionId);
  } else {
    fresh = await payments.resumeSubscription(subscription.providerSubscriptionId);
  }
  if (!fresh) {
    return { error: "Could not update the subscription. Try again." } as const;
  }
  const data = subscriptionData(fresh);
  await prisma.subscription.update({ where: { id: subscription.id }, data: { status: data.status, plan: data.plan, renewsAt: data.renewsAt, endsAt: data.endsAt } });
  const change = statusChangeEvent(subscription.status, fresh.status);
  if (change) {
    await recordBillingEvent({ userId, providerSubscriptionId: subscription.providerSubscriptionId, type: change });
  }
  return { status: fresh.status } as const;
};

export const cancelSubscription = (userId: string) => changeSubscription(userId, "cancel");

export const resumeSubscription = (userId: string) => changeSubscription(userId, "resume");

const subscriptionData = (subscription: ProviderSubscription) => {
  return {
    status: subscription.status,
    plan: subscription.plan,
    renewsAt: subscription.renewsAt,
    endsAt: subscription.endsAt,
    portalUrl: subscription.portalUrl,
  };
};

const recordBillingEvent = async (data: { userId: string | null; providerSubscriptionId: string; type: BillingEventType; paymentId?: string; amountCents?: number }) => {
  try {
    await prisma.billingEvent.create({
      data: { userId: data.userId, providerSubscriptionId: data.providerSubscriptionId, type: data.type, paymentId: data.paymentId ?? null, amountCents: data.amountCents ?? 0 },
    });
  } catch (error) {
    console.error("[billing] failed to record billing event", error);
  }
};

const statusChangeEvent = (from: SubscriptionStatus, to: SubscriptionStatus): BillingEventType | null => {
  if (from === to) {
    return null;
  }
  if (to === "CANCELLED") {
    return "CANCELLED";
  }
  if (to === "EXPIRED") {
    return "EXPIRED";
  }
  if (to === "PAST_DUE") {
    return "PAYMENT_FAILED";
  }
  return "REACTIVATED";
};

export const handlePaymentEvent = async (event: PaymentEvent) => {
  if (event.type === "ignored") {
    return;
  }

  if (event.type === "tokens.paid") {
    await creditTokenPurchase(event);
    return;
  }

  if (event.type === "payment.refunded") {
    const payment = await prisma.billingEvent.findUnique({ where: { paymentId: event.transactionId } });
    if (!payment || payment.amountCents <= 0) {
      return;
    }
    const existing = await prisma.billingEvent.findUnique({ where: { paymentId: event.refundId } });
    if (existing) {
      return;
    }
    await recordBillingEvent({
      userId: payment.userId,
      providerSubscriptionId: payment.providerSubscriptionId,
      type: "REFUNDED",
      paymentId: event.refundId,
      amountCents: -Math.min(event.amountCents, payment.amountCents),
    });
    return;
  }

  if (event.type === "subscription.created") {
    if (!event.userId) {
      console.error("[billing] subscription without user id", event.subscription.providerSubscriptionId);
      return;
    }
    const user = await prisma.user.findUnique({ where: { id: event.userId }, select: { id: true } });
    if (!user) {
      console.error("[billing] subscription for unknown user", event.userId);
      return;
    }
    await linkBillingCustomer(user.id, event.subscription.customerId);
    const existing = await prisma.subscription.findUnique({ where: { providerSubscriptionId: event.subscription.providerSubscriptionId } });
    if (existing) {
      return;
    }
    const data = {
      provider: payments.name,
      providerSubscriptionId: event.subscription.providerSubscriptionId,
      ...subscriptionData(event.subscription),
      lastPaymentId: null,
    };
    await prisma.subscription.upsert({ where: { userId: user.id }, create: { userId: user.id, ...data }, update: data });
    let amountCents: number | null = null;
    if (event.transactionId) {
      amountCents = await payments.transactionAmount(event.transactionId);
    }
    if (amountCents === null) {
      console.error("[billing] no paid amount for new subscription", data.providerSubscriptionId);
    }
    await recordBillingEvent({
      userId: user.id,
      providerSubscriptionId: data.providerSubscriptionId,
      type: "CREATED",
      paymentId: event.transactionId ?? undefined,
      amountCents: amountCents ?? 0,
    });
    await enforceUser(user.id, { quotas: true });
    return;
  }

  if (event.type === "subscription.updated") {
    const existing = await prisma.subscription.findUnique({ where: { providerSubscriptionId: event.subscription.providerSubscriptionId } });
    if (!existing) {
      return;
    }
    await prisma.subscription.update({ where: { id: existing.id }, data: subscriptionData(event.subscription) });
    await linkBillingCustomer(existing.userId, event.subscription.customerId);
    const change = statusChangeEvent(existing.status, event.subscription.status);
    if (change) {
      await recordBillingEvent({ userId: existing.userId, providerSubscriptionId: existing.providerSubscriptionId, type: change });
    }
    if (existing.plan !== event.subscription.plan) {
      await recordBillingEvent({ userId: existing.userId, providerSubscriptionId: existing.providerSubscriptionId, type: "PLAN_CHANGED" });
    }
    await enforceUser(existing.userId, { quotas: true });
    return;
  }

  if (event.type === "subscription.renewed") {
    const existing = await prisma.subscription.findUnique({ where: { providerSubscriptionId: event.providerSubscriptionId } });
    if (!existing || existing.lastPaymentId === event.paymentId) {
      return;
    }
    const { count } = await prisma.subscription.updateMany({
      where: { id: existing.id, OR: [{ lastPaymentId: null }, { lastPaymentId: { not: event.paymentId } }] },
      data: { lastPaymentId: event.paymentId, status: "ACTIVE" },
    });
    if (!count) {
      return;
    }
    if (event.amountCents === null) {
      console.error("[billing] no paid amount for renewal", event.paymentId);
    }
    await recordBillingEvent({
      userId: existing.userId,
      providerSubscriptionId: existing.providerSubscriptionId,
      type: "RENEWED",
      paymentId: event.paymentId,
      amountCents: event.amountCents ?? 0,
    });
    const fresh = await payments.fetchSubscription(existing.providerSubscriptionId);
    if (fresh) {
      await prisma.subscription.update({ where: { id: existing.id }, data: subscriptionData(fresh) });
    }
    await enforceUser(existing.userId, { quotas: true });
    return;
  }
};

const runWorker = async (quotas: boolean) => {
  const users = await prisma.app.findMany({
    where: { parentProjectId: null, deleting: false },
    distinct: ["userId"],
    select: { userId: true },
  });
  for (const { userId } of users) {
    await enforceUser(userId, { quotas }).catch((error) => console.error("[billing] enforce failed", userId, error));
  }
};

export const startBillingWorker = () => {
  let running = false;
  let firstRun = true;
  const tick = () => {
    if (running) {
      return;
    }
    running = true;
    const quotas = firstRun;
    firstRun = false;
    runWorker(quotas)
      .catch((error) => console.error("[billing] worker failed", error))
      .finally(() => {
        running = false;
      });
  };
  tick();
  setInterval(tick, WORKER_INTERVAL_MS);
};
