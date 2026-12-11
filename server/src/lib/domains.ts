import { lookup } from "node:dns/promises";
import { parse } from "tldts";
import type { AppDomain } from "@prisma/client";
import { prisma } from "./prisma.js";
import { env } from "./env.js";

export const appHost = (slug: string) => `${slug}.${env.appsDomain}`;

export const appUrl = (slug: string) => `${env.appsProtocol}://${appHost(slug)}`;

export const resolvesToServer = async (hostname: string) => {
  try {
    const addresses = await lookup(hostname, { all: true });
    const ips = addresses.map((address) => address.address);
    return { ok: ips.includes(env.publicIp), ips };
  } catch {
    return { ok: false, ips: [] as string[] };
  }
};

const verifying = new Set<string>();

export const startVerifying = (id: string) => {
  if (verifying.has(id)) {
    return false;
  }
  verifying.add(id);
  return true;
};

export const stopVerifying = (id: string) => {
  verifying.delete(id);
};

export const isRootDomain = (hostname: string) => {
  const parsed = parse(hostname);
  return Boolean(parsed.domain) && parsed.domain === hostname;
};

const isUnder = (hostname: string, domain: string) => hostname === domain || hostname.endsWith(`.${domain}`);

export const isPlatformHostname = (hostname: string) => {
  return isUnder(hostname, env.appsDomain) || isUnder(hostname, env.platformDomain);
};

export const markDomainFailed = (id: string, error: string) => {
  return prisma.appDomain.update({ where: { id }, data: { status: "FAILED", error } });
};

const ROUTE_CACHE_MS = 30_000;
const ROUTE_CACHE_LIMIT = 10_000;

const routeCache = new Map<string, { slug: string | null; expiresAt: number }>();

export const normalizeHost = (value: string) => value.split(":")[0].trim().toLowerCase();

export const customDomainSlug = async (hostname: string) => {
  const host = normalizeHost(hostname);
  if (!host || isPlatformHostname(host)) {
    return null;
  }
  const cached = routeCache.get(host);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.slug;
  }
  const domain = await prisma.appDomain.findUnique({
    where: { hostname: host },
    select: { status: true, app: { select: { slug: true, deleting: true } } },
  });
  let slug: string | null = null;
  if (domain && domain.status === "ACTIVE" && !domain.app.deleting) {
    slug = domain.app.slug;
  }
  if (routeCache.size >= ROUTE_CACHE_LIMIT) {
    routeCache.clear();
  }
  routeCache.set(host, { slug, expiresAt: Date.now() + ROUTE_CACHE_MS });
  return slug;
};

export const forgetCustomDomain = (hostname: string) => {
  routeCache.delete(normalizeHost(hostname));
};

export const releaseDomain = (domain: AppDomain) => {
  forgetCustomDomain(domain.hostname);
};
