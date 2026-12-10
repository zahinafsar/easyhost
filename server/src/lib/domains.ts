import { lookup } from "node:dns/promises";
import { parse } from "tldts";
import type { AppDomain } from "@prisma/client";
import { prisma } from "./prisma.js";
import { env } from "./env.js";
import { APP_PORT, containerName } from "./docker.js";
import {
  createNpmCertificate,
  createNpmProxyHost,
  deleteNpmCertificate,
  deleteNpmProxyHost,
  findNpmCertificate,
  findNpmProxyHost,
  updateNpmProxyHost,
} from "./npm.js";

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

export const provisionDomain = async (domain: AppDomain, slug: string) => {
  if (!env.npm) {
    return { npmCertificateId: null, npmProxyHostId: null };
  }
  const existingHost = await findNpmProxyHost(env.npm, domain.hostname);
  if (existingHost && !existingHost.ours) {
    throw new Error(`${domain.hostname} is already in use on this server`);
  }
  let npmCertificateId = await findNpmCertificate(env.npm, domain.hostname);
  if (!npmCertificateId) {
    npmCertificateId = await createNpmCertificate(env.npm, domain.hostname);
  }
  if (npmCertificateId !== domain.npmCertificateId) {
    await prisma.appDomain.update({ where: { id: domain.id }, data: { npmCertificateId } });
  }
  const upstream = { host: containerName(slug), port: APP_PORT };
  if (existingHost) {
    await updateNpmProxyHost(env.npm, existingHost.id, domain.hostname, npmCertificateId, upstream);
    return { npmCertificateId, npmProxyHostId: existingHost.id };
  }
  const npmProxyHostId = await createNpmProxyHost(env.npm, domain.hostname, npmCertificateId, upstream);
  return { npmCertificateId, npmProxyHostId };
};

export const releaseDomain = async (domain: AppDomain) => {
  if (!env.npm) {
    return;
  }
  if (domain.npmProxyHostId) {
    await deleteNpmProxyHost(env.npm, domain.npmProxyHostId);
  }
  if (domain.npmCertificateId) {
    await deleteNpmCertificate(env.npm, domain.npmCertificateId);
  }
};

const isUnder = (hostname: string, domain: string) => hostname === domain || hostname.endsWith(`.${domain}`);

export const isPlatformHostname = (hostname: string) => {
  return isUnder(hostname, env.appsDomain) || isUnder(hostname, env.platformDomain);
};

export const markDomainFailed = (id: string, error: string) => {
  return prisma.appDomain.update({ where: { id }, data: { status: "FAILED", error } });
};
