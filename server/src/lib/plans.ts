const MB = 1024 * 1024;

export type PlanId = "FREE" | "PRO";

export type Plan = {
  id: PlanId;
  name: string;
  price: number;
  projects: number;
  apps: number;
  dbBytes: number;
  storageBytes: number;
  buildsPerDay: number;
  sleepAfterMinutes: number | null;
};

export const FREE: Plan = {
  id: "FREE",
  name: "Free",
  price: 0,
  projects: 3,
  apps: 2,
  dbBytes: 128 * MB,
  storageBytes: 256 * MB,
  buildsPerDay: 10,
  sleepAfterMinutes: 180,
};

export const PRO: Plan = {
  id: "PRO",
  name: "Pro",
  price: 10,
  projects: 10,
  apps: 2,
  dbBytes: 256 * MB,
  storageBytes: 512 * MB,
  buildsPerDay: 50,
  sleepAfterMinutes: null,
};

export const PLANS = [FREE, PRO];
