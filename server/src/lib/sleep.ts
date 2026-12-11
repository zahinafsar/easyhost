import { open, readdir, stat } from "node:fs/promises";
import path from "node:path";
import type { App } from "@prisma/client";
import { prisma } from "./prisma.js";
import { containerName, isContainerRunning, startContainer, stopContainer } from "./docker.js";
import { env } from "./env.js";
import { normalizeHost } from "./domains.js";
import { userPlan } from "./billing.js";
import { PLANS } from "./plans.js";

const MINUTE_MS = 60 * 1000;
const ACCESS_LOG_DIR = "/var/log/caddy";
const ACCESS_LOG = /\.log$/;
const TAIL_BYTES = 2 * 1024 * 1024;

let lastCheck = Date.now();

const readTail = async (file: string) => {
  const handle = await open(file, "r");
  try {
    const { size } = await handle.stat();
    const start = Math.max(0, size - TAIL_BYTES);
    const buffer = Buffer.alloc(size - start);
    await handle.read(buffer, 0, buffer.length, start);
    return buffer.toString("utf8");
  } finally {
    await handle.close();
  }
};

const requestHost = (line: string, since: number) => {
  try {
    const entry = JSON.parse(line) as { ts?: number; request?: { host?: string } };
    if (typeof entry.ts !== "number" || entry.ts * 1000 < since || !entry.request?.host) {
      return null;
    }
    return normalizeHost(entry.request.host);
  } catch {
    return null;
  }
};

const requestedHosts = async (since: number) => {
  const hosts = new Set<string>();
  for (const name of await readdir(ACCESS_LOG_DIR)) {
    const file = path.join(ACCESS_LOG_DIR, name);
    if (!ACCESS_LOG.test(name) || (await stat(file)).mtimeMs < since) {
      continue;
    }
    for (const line of (await readTail(file)).split("\n")) {
      const host = requestHost(line, since);
      if (host) {
        hosts.add(host);
      }
    }
  }
  return hosts;
};

const requestedSlugs = async (since: number) => {
  const suffix = `.${env.appsDomain}`;
  const slugs = new Set<string>();
  const customHosts: string[] = [];
  for (const host of await requestedHosts(since)) {
    if (host.endsWith(suffix)) {
      slugs.add(host.slice(0, -suffix.length));
    } else {
      customHosts.push(host);
    }
  }
  if (customHosts.length) {
    const domains = await prisma.appDomain.findMany({ where: { hostname: { in: customHosts } }, select: { app: { select: { slug: true } } } });
    for (const domain of domains) {
      slugs.add(domain.app.slug);
    }
  }
  return [...slugs];
};

export const trackTraffic = async (now: Date) => {
  const since = lastCheck - 1000;
  lastCheck = now.getTime();
  await prisma.$executeRaw`UPDATE apps SET "lastTrafficAt" = ${now} WHERE status = 'RUNNING' AND "lastTrafficAt" IS NULL`;
  if (!env.isProduction) {
    return;
  }
  const slugs = await requestedSlugs(since);
  if (slugs.length) {
    await prisma.$executeRaw`UPDATE apps SET "lastTrafficAt" = ${now} WHERE slug = ANY(${slugs})`;
  }
};

const shortestSleepMinutes = () => {
  const minutes = PLANS.flatMap((plan) => {
    if (plan.sleepAfterMinutes === null) {
      return [];
    }
    return [plan.sleepAfterMinutes];
  });
  if (!minutes.length) {
    return null;
  }
  return Math.min(...minutes);
};

const sleepApp = async (app: Pick<App, "id" | "slug">) => {
  const claimed = await prisma.app.updateMany({ where: { id: app.id, status: "RUNNING" }, data: { status: "SLEEPING" } });
  if (!claimed.count) {
    return;
  }
  try {
    await stopContainer(containerName(app.slug));
  } catch (error) {
    console.error("[sleep] stop failed", app.slug, error);
    await prisma.app.updateMany({ where: { id: app.id, status: "SLEEPING" }, data: { status: "RUNNING" } });
  }
};

export const sleepIdleApps = async (now: Date) => {
  const shortest = shortestSleepMinutes();
  if (shortest === null) {
    return;
  }
  const candidates = await prisma.app.findMany({
    where: {
      status: "RUNNING",
      suspended: false,
      deleting: false,
      aiStatus: { not: "GENERATING" },
      lastTrafficAt: { lt: new Date(now.getTime() - shortest * MINUTE_MS) },
    },
    select: { id: true, slug: true, userId: true, lastTrafficAt: true },
  });
  const plans = new Map<string, number | null>();
  for (const app of candidates) {
    if (!plans.has(app.userId)) {
      plans.set(app.userId, (await userPlan(app.userId)).sleepAfterMinutes);
    }
    const minutes = plans.get(app.userId);
    if (minutes === null || minutes === undefined || !app.lastTrafficAt) {
      continue;
    }
    if (app.lastTrafficAt.getTime() > now.getTime() - minutes * MINUTE_MS) {
      continue;
    }
    await sleepApp(app);
  }
};

export const statusAfterFailedDeploy = async (app: Pick<App, "id" | "slug">) => {
  const running = await prisma.deployment.count({ where: { appId: app.id, status: "RUNNING" } });
  if (!running) {
    return "FAILED" as const;
  }
  if (await isContainerRunning(containerName(app.slug)).catch(() => true)) {
    return "RUNNING" as const;
  }
  return "SLEEPING" as const;
};

export const wakeApp = async (app: Pick<App, "id" | "slug" | "status">) => {
  if (app.status !== "SLEEPING") {
    return false;
  }
  const claimed = await prisma.app.updateMany({ where: { id: app.id, status: "SLEEPING" }, data: { status: "RUNNING", lastTrafficAt: new Date() } });
  if (!claimed.count) {
    return false;
  }
  try {
    await startContainer(containerName(app.slug));
  } catch (error) {
    console.error("[sleep] wake failed", app.slug, error);
    await prisma.app.update({ where: { id: app.id }, data: { status: "STOPPED" } });
    throw error;
  }
  return true;
};

export const wakeUserApps = async (userId: string) => {
  const apps = await prisma.app.findMany({ where: { userId, status: "SLEEPING" }, select: { id: true, slug: true, status: true } });
  for (const app of apps) {
    await wakeApp(app).catch(() => undefined);
  }
};
