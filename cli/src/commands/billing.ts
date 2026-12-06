import pc from "picocolors";
import { request } from "../lib/api.js";
import { fail, formatBytes, log, output } from "../lib/ui.js";

type Plan = {
  id: string;
  name: string;
  price: number;
  apps: number;
  databases: number;
  buckets: number;
  dbBytes: number;
  storageBytes: number;
  buildsPerDay: number | null;
};

type Overview = {
  plan: Plan;
  plans: { free: Plan; pro: Plan; enterprise: Plan };
  usage: { apps: number; databases: number; buckets: number };
  subscription: { status: string; plan: string; renewsAt: string | null; endsAt: string | null } | null;
  tokenBalance: number;
  projects: { id: string; name: string; slug: string; usage: { apps: number; databases: number; buckets: number; dbBytes: number; storageBytes: number } }[];
};

const PAID_PLANS: Record<string, string> = { pro: "PRO", enterprise: "ENTERPRISE" };

const paidPlan = (name: string) => {
  const plan = PAID_PLANS[name.toLowerCase()];
  if (!plan) {
    return fail("Plan must be pro or enterprise");
  }
  return plan;
};

export const showBilling = async () => {
  const overview = await request<Overview>("/billing");
  output(overview, () => {
    const { plan, usage } = overview;
    log.info(`${pc.bold("Plan")}      ${plan.name} ($${plan.price}/mo)`);
    if (overview.subscription) {
      log.info(`${pc.bold("Status")}    ${overview.subscription.status.toLowerCase().replace("_", " ")}`);
    }
    if (overview.subscription?.renewsAt) {
      log.info(`${pc.bold("Renews")}    ${new Date(overview.subscription.renewsAt).toLocaleDateString()}`);
    }
    log.info(`${pc.bold("Tokens")}    ${overview.tokenBalance}`);
    log.info(`${pc.bold("Apps")}      ${usage.apps} / ${plan.apps}`);
    log.info(`${pc.bold("Databases")} ${usage.databases} / ${plan.databases}`);
    log.info(`${pc.bold("Buckets")}   ${usage.buckets} / ${plan.buckets}`);
    let builds = "unlimited";
    if (plan.buildsPerDay !== null) {
      builds = String(plan.buildsPerDay);
    }
    log.info(`${pc.bold("Limits")}    ${formatBytes(plan.dbBytes)} per database, ${formatBytes(plan.storageBytes)} per bucket, ${builds} builds per day`);
    if (overview.projects.length) {
      log.info(pc.bold("Projects"));
    }
    for (const project of overview.projects) {
      log.info(
        `  ${project.slug.padEnd(40)} apps ${project.usage.apps}  databases ${project.usage.databases} (${formatBytes(project.usage.dbBytes)})  buckets ${project.usage.buckets} (${formatBytes(project.usage.storageBytes)})`,
      );
    }
    const { pro, enterprise } = overview.plans;
    if (plan.id === "FREE") {
      log.info(
        `Upgrade with \`ezhst billing upgrade pro\` ($${pro.price}/mo, ${pro.apps} apps) or \`ezhst billing upgrade enterprise\` ($${enterprise.price}/mo, ${enterprise.apps} apps).`,
      );
    }
    if (plan.id === "PRO") {
      log.info(`Switch to Enterprise ($${enterprise.price}/mo, ${enterprise.apps} apps) with \`ezhst billing change enterprise\`.`);
    }
  });
};

export const upgradeBilling = async (name = "pro") => {
  const plan = paidPlan(name);
  const { url } = await request<{ url: string }>("/billing/checkout", { method: "POST", body: JSON.stringify({ plan }) });
  output({ url }, () => log.info(`Finish checkout in your browser: ${url}`));
};

export const changePlan = async (name: string) => {
  const plan = paidPlan(name);
  const result = await request<{ ok: boolean }>("/billing/change", { method: "POST", body: JSON.stringify({ plan }) });
  output(result, () => log.success("Plan switched. The new limits apply now."));
};

export const buyTokens = async (amount: string) => {
  const tokens = Number(amount);
  if (!Number.isInteger(tokens)) {
    fail("Tokens must be a whole number");
  }
  const { url, purchaseId } = await request<{ url: string; purchaseId: string }>("/tokens/checkout", {
    method: "POST",
    body: JSON.stringify({ tokens }),
  });
  output({ url, purchaseId }, () => log.info(`Finish checkout in your browser: ${url}`));
};

export const cancelBilling = async () => {
  const result = await request<{ status: string }>("/billing/cancel", { method: "POST" });
  output(result, () => log.info("The subscription is cancelled and stays active until the end of the billing period."));
};

export const resumeBilling = async () => {
  const result = await request<{ status: string }>("/billing/resume", { method: "POST" });
  output(result, () => log.info("The subscription is active again and will renew."));
};

export const billingPortal = async () => {
  const { url } = await request<{ url: string }>("/billing/portal");
  output({ url }, () => log.info(`Manage billing: ${url}`));
};
