import { formatBytes } from "@/lib/format";

export type PlanLimits = { id: string; name: string; price: number; projects: number; apps: number; dbBytes: number; storageBytes: number };

export interface Tier {
  id: "FREE" | "PRO";
  name: string;
  description: string;
  features: string[];
  basePrice: number;
  priceId: { month: string | null };
}

const limitFeatures = (plan: PlanLimits) => {
  return [
    `${plan.projects} projects`,
    `${plan.apps} apps per project`,
    `${formatBytes(plan.dbBytes)} Postgres database per project`,
    `${formatBytes(plan.storageBytes)} storage per project`,
  ];
};

export const buildTiers = (plans: { free: PlanLimits; pro: PlanLimits }, proPriceId: string): Tier[] => {
  return [
    {
      id: "FREE",
      name: plans.free.name,
      description: "For side projects and trying things out.",
      features: limitFeatures(plans.free),
      basePrice: plans.free.price,
      priceId: { month: null },
    },
    {
      id: "PRO",
      name: plans.pro.name,
      description: "More projects and room to grow.",
      features: limitFeatures(plans.pro),
      basePrice: plans.pro.price,
      priceId: { month: proPriceId },
    },
  ];
};
