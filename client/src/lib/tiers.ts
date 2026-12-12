import { formatBytes } from "@/lib/format";

export type PlanId = "FREE" | "PRO" | "ENTERPRISE";

export type PaidPlanId = Exclude<PlanId, "FREE">;

export type PlanLimits = {
  id: PlanId;
  name: string;
  price: number;
  apps: number;
  databases: number;
  buckets: number;
  dbBytes: number;
  storageBytes: number;
  buildMinutesPerMonth: number | null;
  buildSpeedup: number;
  sleepAfterMinutes: number | null;
  support: boolean;
};

export interface Tier {
  id: PlanId;
  name: string;
  description: string;
  features: string[];
  basePrice: number;
  priceId: string | null;
}

const plural = (count: number, singular: string, many: string) => {
  if (count === 1) {
    return `${count} ${singular}`;
  }
  return `${count} ${many}`;
};

const sleepFeature = (plan: PlanLimits) => {
  if (plan.sleepAfterMinutes === null) {
    return "Apps always on";
  }
  if (plan.sleepAfterMinutes % 60 === 0) {
    const hours = plan.sleepAfterMinutes / 60;
    if (hours === 1) {
      return "Apps sleep after 1 hour without traffic";
    }
    return `Apps sleep after ${hours} hours without traffic`;
  }
  return `Apps sleep after ${plan.sleepAfterMinutes} minutes without traffic`;
};

const buildsFeature = (plan: PlanLimits) => {
  if (plan.buildMinutesPerMonth === null) {
    return "Unlimited build minutes";
  }
  return `${plan.buildMinutesPerMonth} build minutes per month`;
};

export const planFeatures = (plan: PlanLimits) => {
  const features = [
    plural(plan.apps, "app", "apps"),
    `${plural(plan.databases, "Postgres database", "Postgres databases")}, ${formatBytes(plan.dbBytes)} each`,
    `${plural(plan.buckets, "storage bucket", "storage buckets")}, ${formatBytes(plan.storageBytes)} each`,
    buildsFeature(plan),
    sleepFeature(plan),
  ];
  if (plan.buildSpeedup > 1) {
    features.splice(4, 0, `${plan.buildSpeedup}x faster builds`);
  }
  if (plan.support) {
    features.push("24/7 technical support");
  }
  return features;
};

const DESCRIPTIONS: Record<PlanId, string> = {
  FREE: "For side projects and trying things out.",
  PRO: "For apps running in production.",
  ENTERPRISE: "For teams running many apps.",
};

export const buildTiers = (plans: { free: PlanLimits; pro: PlanLimits; enterprise: PlanLimits }, priceIds: Record<PaidPlanId, string>): Tier[] => {
  return [plans.free, plans.pro, plans.enterprise].map((plan) => {
    let priceId: string | null = null;
    if (plan.id !== "FREE") {
      priceId = priceIds[plan.id];
    }
    return {
      id: plan.id,
      name: plan.name,
      description: DESCRIPTIONS[plan.id],
      features: planFeatures(plan),
      basePrice: plan.price,
      priceId,
    };
  });
};
