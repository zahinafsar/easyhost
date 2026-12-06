import { Hono } from "hono";
import type { Context } from "hono";
import { cors } from "hono/cors";
import { z } from "zod";
import { prisma } from "../lib/prisma.js";
import { validate } from "../lib/validator.js";
import { requireUser } from "../middleware/require-user.js";
import {
  CODE_TTL_MS,
  createGrant,
  hashSecret,
  isAllowedRedirectUri,
  newAuthorizationCode,
  revokeToken,
  rotateGrant,
  verifyPkce,
} from "../lib/oauth.js";
import type { UserEnv } from "../lib/types.js";

const registerClientSchema = z.object({
  client_name: z.string().trim().max(100).optional(),
  redirect_uris: z.array(z.string().max(2000)).min(1).max(10),
});

const clientQuerySchema = z.object({
  client_id: z.string().min(1, "client_id is required"),
  redirect_uri: z.string().min(1, "redirect_uri is required"),
});

const decisionSchema = clientQuerySchema.extend({
  response_type: z.string().optional(),
  code_challenge: z.string().optional(),
  code_challenge_method: z.string().optional(),
  state: z.string().max(2000).optional(),
  approve: z.boolean(),
});

const oauthError = (c: Context, error: string, description: string, status: 400 | 401 = 400) => {
  return c.json({ error, error_description: description }, status);
};

const findClient = async (clientId: string, redirectUri: string) => {
  const client = await prisma.oAuthClient.findUnique({ where: { id: clientId } });
  if (!client) {
    return { error: "This app is not registered with Reverhost. Reconnect it from the app." };
  }
  if (!client.redirectUris.includes(redirectUri)) {
    return { error: "The redirect address does not match the one this app registered." };
  }
  return { client };
};

const redirectWith = (redirectUri: string, params: Record<string, string | undefined>) => {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      url.searchParams.set(key, value);
    }
  }
  return url.toString();
};

const readBody = async (c: Context) => {
  if (c.req.header("content-type")?.includes("application/json")) {
    const json = await c.req.json().catch(() => ({}));
    return Object.fromEntries(Object.entries(json).map(([key, value]) => [key, String(value)]));
  }
  const body = await c.req.parseBody();
  return Object.fromEntries(Object.entries(body).filter(([, value]) => typeof value === "string")) as Record<string, string>;
};

const publicCors = cors({ origin: "*", allowMethods: ["POST", "OPTIONS"], allowHeaders: ["Content-Type", "Authorization"] });

export const oauthRoutes = new Hono<UserEnv>()
  .use("/register", publicCors)
  .use("/token", publicCors)
  .use("/revoke", publicCors)
  .post("/register", async (c) => {
    const parsed = registerClientSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) {
      return oauthError(c, "invalid_client_metadata", parsed.error.issues[0].message);
    }
    const { client_name, redirect_uris } = parsed.data;
    const invalid = redirect_uris.find((uri) => !isAllowedRedirectUri(uri));
    if (invalid) {
      return oauthError(c, "invalid_redirect_uri", `Redirect URI not allowed: ${invalid}`);
    }
    const client = await prisma.oAuthClient.create({
      data: { name: client_name || "MCP client", redirectUris: redirect_uris },
    });
    return c.json({
      client_id: client.id,
      client_id_issued_at: Math.floor(client.createdAt.getTime() / 1000),
      client_name: client.name,
      redirect_uris: client.redirectUris,
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }, 201);
  })
  .post("/token", async (c) => {
    c.header("Cache-Control", "no-store");
    const body = await readBody(c);
    const clientId = body.client_id;
    if (!clientId) {
      return oauthError(c, "invalid_client", "client_id is required", 401);
    }
    const client = await prisma.oAuthClient.findUnique({ where: { id: clientId }, select: { id: true } });
    if (!client) {
      return oauthError(c, "invalid_client", "Unknown client", 401);
    }

    if (body.grant_type === "authorization_code") {
      if (!body.code || !body.code_verifier || !body.redirect_uri) {
        return oauthError(c, "invalid_request", "code, code_verifier and redirect_uri are required");
      }
      const code = await prisma.oAuthCode.findUnique({ where: { codeHash: hashSecret(body.code) } });
      if (!code || code.clientId !== client.id) {
        return oauthError(c, "invalid_grant", "Invalid authorization code");
      }
      const { count } = await prisma.oAuthCode.deleteMany({ where: { id: code.id } });
      if (!count || code.expiresAt < new Date()) {
        return oauthError(c, "invalid_grant", "Authorization code expired or already used");
      }
      if (code.redirectUri !== body.redirect_uri) {
        return oauthError(c, "invalid_grant", "redirect_uri does not match");
      }
      if (!verifyPkce(body.code_verifier, code.codeChallenge)) {
        return oauthError(c, "invalid_grant", "PKCE verification failed");
      }
      return c.json(await createGrant(client.id, code.userId));
    }

    if (body.grant_type === "refresh_token") {
      if (!body.refresh_token) {
        return oauthError(c, "invalid_request", "refresh_token is required");
      }
      const tokens = await rotateGrant(body.refresh_token, client.id);
      if (!tokens) {
        return oauthError(c, "invalid_grant", "Refresh token is invalid, expired or revoked");
      }
      return c.json(tokens);
    }

    return oauthError(c, "unsupported_grant_type", "Use authorization_code or refresh_token");
  })
  .post("/revoke", async (c) => {
    const body = await readBody(c);
    if (body.token) {
      await revokeToken(body.token);
    }
    return c.body(null, 200);
  })
  .get("/authorize", requireUser, validate("query", clientQuerySchema), async (c) => {
    const { client_id, redirect_uri } = c.req.valid("query");
    const found = await findClient(client_id, redirect_uri);
    if ("error" in found) {
      return c.json({ error: found.error }, 400);
    }
    const url = new URL(redirect_uri);
    return c.json({ client: { id: found.client.id, name: found.client.name }, redirectHost: url.host || url.protocol });
  })
  .post("/authorize", requireUser, validate("json", decisionSchema), async (c) => {
    const user = c.get("user");
    const input = c.req.valid("json");
    const found = await findClient(input.client_id, input.redirect_uri);
    if ("error" in found) {
      return c.json({ error: found.error }, 400);
    }
    if (user.impersonatorId) {
      return c.json({ error: "Apps can't be connected while impersonating a user" }, 403);
    }
    if (!input.approve) {
      return c.json({ redirectUrl: redirectWith(input.redirect_uri, { error: "access_denied", state: input.state }) });
    }
    if (input.response_type !== "code") {
      return c.json({ redirectUrl: redirectWith(input.redirect_uri, { error: "unsupported_response_type", state: input.state }) });
    }
    if (!input.code_challenge || input.code_challenge_method !== "S256") {
      return c.json({
        redirectUrl: redirectWith(input.redirect_uri, {
          error: "invalid_request",
          error_description: "PKCE with code_challenge_method S256 is required",
          state: input.state,
        }),
      });
    }

    const code = newAuthorizationCode();
    await prisma.oAuthCode.create({
      data: {
        codeHash: hashSecret(code),
        clientId: found.client.id,
        userId: user.id,
        redirectUri: input.redirect_uri,
        codeChallenge: input.code_challenge,
        expiresAt: new Date(Date.now() + CODE_TTL_MS),
      },
    });
    return c.json({ redirectUrl: redirectWith(input.redirect_uri, { code, state: input.state }) });
  })
  .get("/connections", requireUser, async (c) => {
    const grants = await prisma.oAuthGrant.findMany({
      where: { userId: c.get("user").id, refreshExpiresAt: { gt: new Date() } },
      select: { id: true, createdAt: true, lastUsedAt: true, client: { select: { name: true } } },
      orderBy: { createdAt: "desc" },
    });
    return c.json({
      connections: grants.map((grant) => ({
        id: grant.id,
        name: grant.client.name,
        createdAt: grant.createdAt,
        lastUsedAt: grant.lastUsedAt,
      })),
    });
  })
  .delete("/connections/:id", requireUser, async (c) => {
    const { count } = await prisma.oAuthGrant.deleteMany({ where: { id: c.req.param("id"), userId: c.get("user").id } });
    if (!count) {
      return c.json({ error: "Connection not found" }, 404);
    }
    return c.json({ message: "Access revoked" });
  });
