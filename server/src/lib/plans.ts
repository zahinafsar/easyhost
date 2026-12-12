const MB = 1024 * 1024;

export type PlanId = "FREE" | "PRO" | "ENTERPRISE";

export type Plan = {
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

export const FREE: Plan = {
  id: "FREE",
  name: "Free",
  price: 0,
  apps: 5,
  databases: 5,
  buckets: 5,
  dbBytes: 128 * MB,
  storageBytes: 256 * MB,
  buildMinutesPerMonth: 300,
  buildSpeedup: 1,
  sleepAfterMinutes: 60,
  support: false,
};

export const PRO: Plan = {
  id: "PRO",
  name: "Pro",
  price: 10,
  apps: 10,
  databases: 10,
  buckets: 10,
  dbBytes: 256 * MB,
  storageBytes: 512 * MB,
  buildMinutesPerMonth: 500,
  buildSpeedup: 1,
  sleepAfterMinutes: null,
  support: true,
};

export const ENTERPRISE: Plan = {
  id: "ENTERPRISE",
  name: "Enterprise",
  price: 49,
  apps: 50,
  databases: 50,
  buckets: 50,
  dbBytes: 256 * MB,
  storageBytes: 512 * MB,
  buildMinutesPerMonth: 800,
  buildSpeedup: 4,
  sleepAfterMinutes: null,
  support: true,
};

export const PLANS = [FREE, PRO, ENTERPRISE];

export const PAID_PLANS = [PRO, ENTERPRISE];

export const planById = (id: PlanId) => {
  const plan = PLANS.find((item) => item.id === id);
  if (!plan) {
    throw new Error(`Unknown plan ${id}`);
  }
  return plan;
};

export const nextPlan = (plan: Plan) => {
  const index = PLANS.findIndex((item) => item.id === plan.id);
  return PLANS[index + 1] ?? null;
};
