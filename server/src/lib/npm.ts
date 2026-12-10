import { API_CONTAINER, API_PORT, APP_CONTAINER_PREFIX } from "./docker.js";

type NpmConfig = { apiUrl: string; email: string; password: string };

const WAKE_MARKER = "easyhost_wake";

const WAKE_CONFIG = [
  `error_page 502 504 = @${WAKE_MARKER};`,
  `location @${WAKE_MARKER} { set $${WAKE_MARKER}_api ${API_CONTAINER}; rewrite ^ /api/wake break; proxy_pass http://$${WAKE_MARKER}_api:${API_PORT}; proxy_set_header Host $host; proxy_set_header X-Forwarded-For $remote_addr; }`,
].join("\n");

const withWakeConfig = (config: string) => {
  const kept = config
    .split("\n")
    .filter((line) => !line.includes(WAKE_MARKER))
    .join("\n")
    .trim();
  if (!kept) {
    return WAKE_CONFIG;
  }
  return `${kept}\n${WAKE_CONFIG}`;
};

type NpmProxyHost = { id: number; domain_names: string[]; forward_host: string; advanced_config: string | null };

let cachedToken: { value: string; expiresAt: number } | null = null;

const readError = async (res: Response) => {
  const text = await res.text();
  try {
    const data = JSON.parse(text);
    return data?.error?.message ?? text;
  } catch {
    return text;
  }
};

const token = async (config: NpmConfig) => {
  if (cachedToken && cachedToken.expiresAt > Date.now() + 60_000) {
    return cachedToken.value;
  }
  const res = await fetch(`${config.apiUrl}/api/tokens`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identity: config.email, secret: config.password }),
  });
  if (!res.ok) {
    throw new Error(`Nginx Proxy Manager login failed: ${await readError(res)}`);
  }
  const data = (await res.json()) as { token?: string; expires?: string };
  if (!data.token || !data.expires) {
    throw new Error("Nginx Proxy Manager login needs a user without two-factor authentication");
  }
  cachedToken = { value: data.token, expiresAt: new Date(data.expires).getTime() };
  return data.token;
};

const request = async <T>(config: NpmConfig, method: string, path: string, body?: unknown) => {
  const init: RequestInit = {
    method,
    headers: { Authorization: `Bearer ${await token(config)}`, "Content-Type": "application/json" },
  };
  if (body !== undefined) {
    init.body = JSON.stringify(body);
  }
  const res = await fetch(`${config.apiUrl}/api${path}`, init);
  if (res.status === 404 && method === "DELETE") {
    return null;
  }
  if (!res.ok) {
    throw new Error(await readError(res));
  }
  if (res.status === 204) {
    return null;
  }
  return (await res.json()) as T;
};

export const createNpmCertificate = async (config: NpmConfig, hostname: string) => {
  const certificate = await request<{ id: number }>(config, "POST", "/nginx/certificates", {
    provider: "letsencrypt",
    nice_name: hostname,
    domain_names: [hostname],
    meta: { dns_challenge: false },
  });
  if (!certificate) {
    throw new Error("Nginx Proxy Manager returned no certificate");
  }
  return certificate.id;
};

type Upstream = { host: string; port: number };

const proxyHostBody = (hostname: string, certificateId: number, upstream: Upstream) => {
  return {
    domain_names: [hostname],
    forward_scheme: "http",
    forward_host: upstream.host,
    forward_port: upstream.port,
    certificate_id: certificateId,
    ssl_forced: true,
    http2_support: true,
    block_exploits: true,
    allow_websocket_upgrade: true,
    caching_enabled: false,
    hsts_enabled: false,
    hsts_subdomains: false,
    access_list_id: 0,
    advanced_config: withWakeConfig("client_max_body_size 100m;"),
    meta: {},
    locations: [],
  };
};

export const createNpmProxyHost = async (config: NpmConfig, hostname: string, certificateId: number, upstream: Upstream) => {
  const host = await request<{ id: number }>(config, "POST", "/nginx/proxy-hosts", proxyHostBody(hostname, certificateId, upstream));
  if (!host) {
    throw new Error("Nginx Proxy Manager returned no proxy host");
  }
  return host.id;
};

export const updateNpmProxyHost = async (config: NpmConfig, id: number, hostname: string, certificateId: number, upstream: Upstream) => {
  await request(config, "PUT", `/nginx/proxy-hosts/${id}`, proxyHostBody(hostname, certificateId, upstream));
};

type NpmCertificate = { id: number; provider: string; domain_names: string[]; expires_on: string | null };

const CERTIFICATE_REUSE_MS = 14 * 24 * 60 * 60 * 1000;

export const findNpmCertificate = async (config: NpmConfig, hostname: string) => {
  const certificates = (await request<NpmCertificate[]>(config, "GET", "/nginx/certificates")) ?? [];
  const usable = certificates.find((certificate) => {
    if (certificate.provider !== "letsencrypt" || certificate.domain_names.length !== 1 || certificate.domain_names[0] !== hostname) {
      return false;
    }
    if (!certificate.expires_on) {
      return false;
    }
    return new Date(certificate.expires_on).getTime() > Date.now() + CERTIFICATE_REUSE_MS;
  });
  if (!usable) {
    return null;
  }
  return usable.id;
};

export const findNpmProxyHost = async (config: NpmConfig, hostname: string) => {
  const hosts = (await request<NpmProxyHost[]>(config, "GET", "/nginx/proxy-hosts")) ?? [];
  const host = hosts.find((item) => item.domain_names.includes(hostname));
  if (!host) {
    return null;
  }
  return { id: host.id, ours: host.forward_host.startsWith(APP_CONTAINER_PREFIX) };
};

export const deleteNpmProxyHost = (config: NpmConfig, id: number) => request(config, "DELETE", `/nginx/proxy-hosts/${id}`);

export const deleteNpmCertificate = (config: NpmConfig, id: number) => request(config, "DELETE", `/nginx/certificates/${id}`);


export const ensureWakeConfig = async (config: NpmConfig, appsDomain: string) => {
  const hosts = (await request<NpmProxyHost[]>(config, "GET", "/nginx/proxy-hosts")) ?? [];
  const wildcard = `*.${appsDomain}`;
  for (const host of hosts) {
    if (!host.domain_names.includes(wildcard) && !host.forward_host.startsWith(APP_CONTAINER_PREFIX)) {
      continue;
    }
    const current = host.advanced_config ?? "";
    const next = withWakeConfig(current);
    if (next === current) {
      continue;
    }
    await request(config, "PUT", `/nginx/proxy-hosts/${host.id}`, { advanced_config: next });
  }
};
