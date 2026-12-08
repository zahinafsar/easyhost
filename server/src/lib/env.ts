import { createPrivateKey } from "node:crypto";

const REQUIRED = [
  "DATABASE_URL",
  "JWT_SECRET",
  "APP_URL",
  "API_URL",
  "RESEND_API_KEY",
  "EMAIL_FROM",
  "MINIO_URL",
  "MINIO_ROOT_PASSWORD",
  "STORAGE_PUBLIC_URL",
  "USERDB_PUBLIC_HOST",
  "USERDB_PUBLIC_PORT",
  "USERDB_PUBLIC_DIRECT_PORT",
  "USERDB_PUBLIC_SSLMODE",
  "PLATFORM_DOMAIN",
  "APPS_DOMAIN",
  "APPS_PROTOCOL",
  "PUBLIC_IP",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "PADDLE_ENVIRONMENT",
  "PADDLE_API_KEY",
  "PADDLE_CLIENT_TOKEN",
  "PADDLE_WEBHOOK_SECRET",
  "PADDLE_PRO_PRICE_ID",
  "PADDLE_ENTERPRISE_PRICE_ID",
  "PADDLE_TOKENS_PRODUCT_ID",
  "GCP_PROJECT_ID",
  "GCB_BUCKET",
  "GCP_SERVICE_ACCOUNT_KEY",
  "REGISTRY_URL",
  "REGISTRY_PASSWORD",
  "GITHUB_APP_ID",
  "GITHUB_APP_SLUG",
  "GITHUB_APP_CLIENT_ID",
  "GITHUB_APP_CLIENT_SECRET",
  "GITHUB_APP_PRIVATE_KEY",
  "GITHUB_WEBHOOK_SECRET",
] as const;

const NPM_REQUIRED = ["NPM_API_URL", "NPM_API_EMAIL", "NPM_API_PASSWORD"] as const;

type EnvName = (typeof REQUIRED)[number];

const missing = REQUIRED.filter((name) => !process.env[name]?.trim());
if (missing.length) {
  throw new Error(`Missing required environment variables: ${missing.join(", ")}`);
}

const raw = (name: EnvName) => process.env[name] as string;

const integer = (name: EnvName) => {
  const value = Number(raw(name));
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Environment variable ${name} must be a positive integer, got "${raw(name)}"`);
  }
  return value;
};

const url = (name: EnvName) => {
  try {
    return new URL(raw(name));
  } catch {
    throw new Error(`Environment variable ${name} must be a valid URL`);
  }
};

const oneOf = <T extends string>(name: EnvName, options: readonly T[]) => {
  const value = raw(name);
  if (!options.includes(value as T)) {
    throw new Error(`Environment variable ${name} must be one of ${options.join(", ")}, got "${value}"`);
  }
  return value as T;
};

const databaseUrl = url("DATABASE_URL");
const databasePort = Number(databaseUrl.port);
if (
  !["postgres:", "postgresql:"].includes(databaseUrl.protocol) ||
  !databaseUrl.hostname ||
  !Number.isInteger(databasePort) ||
  databasePort <= 0 ||
  databasePort > 65535 ||
  !databaseUrl.username ||
  !databaseUrl.password ||
  databaseUrl.pathname.length <= 1 ||
  !["require", "verify-ca", "verify-full"].includes(databaseUrl.searchParams.get("sslmode") as string)
) {
  throw new Error("Environment variable DATABASE_URL must be a Postgres URL with a host, explicit port from 1 to 65535, username, password, database name, and sslmode=require, verify-ca, or verify-full");
}

const apiUrl = url("API_URL");
if (!["http:", "https:"].includes(apiUrl.protocol) || apiUrl.pathname !== "/") {
  throw new Error("Environment variable API_URL must be an http(s) origin like https://api.reverhost.com");
}

const readServiceAccount = () => {
  let parsed: { client_email?: unknown; private_key?: unknown };
  try {
    parsed = JSON.parse(Buffer.from(raw("GCP_SERVICE_ACCOUNT_KEY"), "base64").toString("utf8"));
  } catch {
    throw new Error("Environment variable GCP_SERVICE_ACCOUNT_KEY must be a base64 encoded service account JSON key");
  }
  if (typeof parsed.client_email !== "string" || typeof parsed.private_key !== "string") {
    throw new Error("Environment variable GCP_SERVICE_ACCOUNT_KEY must contain client_email and private_key");
  }
  return { clientEmail: parsed.client_email, privateKey: parsed.private_key };
};

const registryUrl = url("REGISTRY_URL");
if (registryUrl.protocol !== "https:" || registryUrl.pathname !== "/") {
  throw new Error("Environment variable REGISTRY_URL must be an https origin like https://registry.reverhost.com");
}

const readNpm = () => {
  if (process.env.NODE_ENV !== "production") {
    return null;
  }
  const missingNpm = NPM_REQUIRED.filter((name) => !process.env[name]?.trim());
  if (missingNpm.length) {
    throw new Error(`Missing required production environment variables: ${missingNpm.join(", ")}`);
  }
  return {
    apiUrl: process.env.NPM_API_URL as string,
    email: process.env.NPM_API_EMAIL as string,
    password: process.env.NPM_API_PASSWORD as string,
  };
};

const matching = (name: EnvName, pattern: RegExp, hint: string) => {
  const value = raw(name).trim();
  if (!pattern.test(value)) {
    throw new Error(`Environment variable ${name} must be ${hint}`);
  }
  return value;
};

const readPaddle = () => {
  const environment = oneOf("PADDLE_ENVIRONMENT", ["sandbox", "production"] as const);
  let tokenPrefix = "test_";
  if (environment === "production") {
    tokenPrefix = "live_";
  }
  return {
    environment,
    apiKey: raw("PADDLE_API_KEY").trim(),
    clientToken: matching("PADDLE_CLIENT_TOKEN", new RegExp(`^${tokenPrefix}[A-Za-z0-9]+$`), `a ${environment} client-side token starting with ${tokenPrefix}`),
    webhookSecret: raw("PADDLE_WEBHOOK_SECRET").trim(),
    proPriceId: matching("PADDLE_PRO_PRICE_ID", /^pri_[a-z\d]{26}$/, "a Paddle price ID like pri_..."),
    enterprisePriceId: matching("PADDLE_ENTERPRISE_PRICE_ID", /^pri_[a-z\d]{26}$/, "a Paddle price ID like pri_..."),
    tokensProductId: matching("PADDLE_TOKENS_PRODUCT_ID", /^pro_[a-z\d]{26}$/, "a Paddle product ID like pro_..."),
  };
};

const readGithub = () => {
  const privateKey = Buffer.from(raw("GITHUB_APP_PRIVATE_KEY"), "base64").toString("utf8");
  try {
    createPrivateKey(privateKey);
  } catch {
    throw new Error("Environment variable GITHUB_APP_PRIVATE_KEY must be the base64 encoded private key (.pem) of the GitHub App");
  }
  return {
    appId: matching("GITHUB_APP_ID", /^\d+$/, "the numeric GitHub App ID"),
    slug: matching("GITHUB_APP_SLUG", /^[a-z0-9-]+$/, "the GitHub App slug from its public URL"),
    clientId: raw("GITHUB_APP_CLIENT_ID").trim(),
    clientSecret: raw("GITHUB_APP_CLIENT_SECRET").trim(),
    privateKey,
    webhookSecret: raw("GITHUB_WEBHOOK_SECRET").trim(),
  };
};

export const env = {
  isProduction: process.env.NODE_ENV === "production",
  jwtSecret: raw("JWT_SECRET"),
  appUrl: raw("APP_URL"),
  apiUrl: apiUrl.origin,
  resendApiKey: raw("RESEND_API_KEY"),
  emailFrom: raw("EMAIL_FROM"),
  minio: {
    url: url("MINIO_URL"),
    password: raw("MINIO_ROOT_PASSWORD"),
    publicUrl: url("STORAGE_PUBLIC_URL").origin,
  },
  userdb: {
    url: databaseUrl.toString(),
    publicHost: raw("USERDB_PUBLIC_HOST"),
    publicPort: integer("USERDB_PUBLIC_PORT"),
    publicDirectPort: integer("USERDB_PUBLIC_DIRECT_PORT"),
    publicSslMode: oneOf("USERDB_PUBLIC_SSLMODE", ["no-verify", "require", "verify-full"] as const),
  },
  platformDomain: raw("PLATFORM_DOMAIN"),
  appsDomain: raw("APPS_DOMAIN"),
  appsProtocol: oneOf("APPS_PROTOCOL", ["http", "https"] as const),
  publicIp: raw("PUBLIC_IP"),
  googleAiApiKey: raw("GOOGLE_GENERATIVE_AI_API_KEY"),
  paddle: readPaddle(),
  npm: readNpm(),
  gcp: {
    projectId: raw("GCP_PROJECT_ID"),
    bucket: raw("GCB_BUCKET"),
    serviceAccount: readServiceAccount(),
  },
  github: readGithub(),
  registry: {
    url: registryUrl.origin,
    host: registryUrl.host,
    password: raw("REGISTRY_PASSWORD"),
  },
};
