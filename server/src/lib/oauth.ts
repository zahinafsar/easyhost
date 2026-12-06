import { createHash, randomBytes } from "node:crypto";
import { prisma } from "./prisma.js";
import { env } from "./env.js";

export const ACCESS_TOKEN_PREFIX = "rh_at_";
const REFRESH_TOKEN_PREFIX = "rh_rt_";
const CODE_PREFIX = "rh_code_";

export const ACCESS_TOKEN_TTL_SECONDS = 60 * 60;
const REFRESH_TOKEN_TTL_MS = 60 * 24 * 60 * 60 * 1000;
export const CODE_TTL_MS = 5 * 60 * 1000;
const LAST_USED_INTERVAL_MS = 10 * 60 * 1000;

export const MCP_PATH = "/mcp";
export const MCP_SCOPE = "mcp";

export const mcpResourceUrl = () => `${env.apiUrl}${MCP_PATH}`;

export const protectedResourceMetadataUrl = () => `${env.apiUrl}/.well-known/oauth-protected-resource${MCP_PATH}`;

export const hashSecret = (value: string) => createHash("sha256").update(value).digest("hex");

const secret = (prefix: string) => `${prefix}${randomBytes(32).toString("base64url")}`;

export const newAuthorizationCode = () => secret(CODE_PREFIX);

export const verifyPkce = (verifier: string, challenge: string) => {
  return createHash("sha256").update(verifier).digest("base64url") === challenge;
};

const LOOPBACK_HOSTS = ["localhost", "127.0.0.1", "[::1]"];
const BLOCKED_SCHEMES = ["javascript:", "data:", "vbscript:", "file:", "blob:"];

export const isAllowedRedirectUri = (value: string) => {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return false;
  }
  if (parsed.hash) {
    return false;
  }
  if (parsed.protocol === "https:") {
    return true;
  }
  if (parsed.protocol === "http:") {
    return LOOPBACK_HOSTS.includes(parsed.hostname);
  }
  return !BLOCKED_SCHEMES.includes(parsed.protocol);
};

export const authorizationServerMetadata = () => ({
  issuer: env.apiUrl,
  authorization_endpoint: `${env.appUrl}/oauth/authorize`,
  token_endpoint: `${env.apiUrl}/api/oauth/token`,
  registration_endpoint: `${env.apiUrl}/api/oauth/register`,
  revocation_endpoint: `${env.apiUrl}/api/oauth/revoke`,
  response_types_supported: ["code"],
  grant_types_supported: ["authorization_code", "refresh_token"],
  code_challenge_methods_supported: ["S256"],
  token_endpoint_auth_methods_supported: ["none"],
  revocation_endpoint_auth_methods_supported: ["none"],
  scopes_supported: [MCP_SCOPE],
});

export const protectedResourceMetadata = () => ({
  resource: mcpResourceUrl(),
  authorization_servers: [env.apiUrl],
  scopes_supported: [MCP_SCOPE],
  bearer_methods_supported: ["header"],
  resource_name: "Reverhost",
  resource_documentation: "https://reverhost.com/docs/mcp",
});

const issueSecrets = () => {
  const accessToken = secret(ACCESS_TOKEN_PREFIX);
  const refreshToken = secret(REFRESH_TOKEN_PREFIX);
  return {
    accessToken,
    refreshToken,
    data: {
      accessHash: hashSecret(accessToken),
      accessExpiresAt: new Date(Date.now() + ACCESS_TOKEN_TTL_SECONDS * 1000),
      refreshHash: hashSecret(refreshToken),
      refreshExpiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
    },
  };
};

const tokenResponse = (accessToken: string, refreshToken: string) => ({
  access_token: accessToken,
  token_type: "Bearer",
  expires_in: ACCESS_TOKEN_TTL_SECONDS,
  refresh_token: refreshToken,
  scope: MCP_SCOPE,
});

export const createGrant = async (clientId: string, userId: string) => {
  const issued = issueSecrets();
  await prisma.oAuthGrant.create({ data: { clientId, userId, ...issued.data } });
  return tokenResponse(issued.accessToken, issued.refreshToken);
};

export const rotateGrant = async (refreshToken: string, clientId: string) => {
  const grant = await prisma.oAuthGrant.findUnique({ where: { refreshHash: hashSecret(refreshToken) } });
  if (!grant || grant.clientId !== clientId || grant.refreshExpiresAt < new Date()) {
    return null;
  }
  const issued = issueSecrets();
  const { count } = await prisma.oAuthGrant.updateMany({
    where: { id: grant.id, refreshHash: grant.refreshHash },
    data: issued.data,
  });
  if (!count) {
    return null;
  }
  return tokenResponse(issued.accessToken, issued.refreshToken);
};

export const revokeToken = async (token: string) => {
  const hash = hashSecret(token);
  await prisma.oAuthGrant.deleteMany({ where: { OR: [{ accessHash: hash }, { refreshHash: hash }] } });
};

export const grantForAccessToken = async (token: string) => {
  const grant = await prisma.oAuthGrant.findUnique({
    where: { accessHash: hashSecret(token) },
    select: { id: true, userId: true, accessExpiresAt: true, lastUsedAt: true, client: { select: { name: true } } },
  });
  if (!grant || grant.accessExpiresAt < new Date()) {
    return null;
  }
  if (!grant.lastUsedAt || Date.now() - grant.lastUsedAt.getTime() > LAST_USED_INTERVAL_MS) {
    prisma.oAuthGrant
      .update({ where: { id: grant.id }, data: { lastUsedAt: new Date() } })
      .catch((error) => console.error("Failed to record OAuth token use", error));
  }
  return { userId: grant.userId, clientName: grant.client.name };
};
