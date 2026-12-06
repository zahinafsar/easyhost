import { Hono } from "hono";
import { cors } from "hono/cors";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { userFromToken } from "../lib/auth.js";
import { MCP_PATH, authorizationServerMetadata, protectedResourceMetadata, protectedResourceMetadataUrl } from "../lib/oauth.js";
import { MCP_INSTRUCTIONS, MCP_TOOLS, ToolError, createApiClient } from "../lib/mcp-tools.js";

type Fetcher = Parameters<typeof createApiClient>[0];

const textResult = (value: unknown, isError = false) => {
  let text = "";
  if (typeof value === "string") {
    text = value;
  } else {
    text = JSON.stringify(value, null, 2);
  }
  return { content: [{ type: "text" as const, text }], isError };
};

const createServer = (api: Fetcher, token: string) => {
  const client = createApiClient(api, token);
  const server = new McpServer({ name: "reverhost", title: "Reverhost", version: "1.0.0" }, { instructions: MCP_INSTRUCTIONS });
  for (const definition of MCP_TOOLS) {
    server.registerTool(
      definition.name,
      { title: definition.title, description: definition.description, inputSchema: definition.input, annotations: definition.annotations },
      async (args: Record<string, unknown>) => {
        try {
          return textResult((await definition.run(args, client)) ?? { ok: true });
        } catch (error) {
          if (error instanceof ToolError) {
            return textResult(error.message, true);
          }
          console.error(`[mcp] ${definition.name} failed`, error);
          return textResult("Something went wrong", true);
        }
      },
    );
  }
  return server;
};

const bearerToken = (header: string | undefined) => {
  if (!header?.startsWith("Bearer ")) {
    return null;
  }
  return header.slice(7).trim() || null;
};

const unauthorized = (message: string) => {
  return new Response(JSON.stringify({ error: "invalid_token", error_description: message }), {
    status: 401,
    headers: {
      "content-type": "application/json",
      "www-authenticate": `Bearer resource_metadata="${protectedResourceMetadataUrl()}", error="invalid_token"`,
    },
  });
};

const publicCors = cors({
  origin: "*",
  allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
  allowHeaders: ["Authorization", "Content-Type", "Mcp-Session-Id", "Mcp-Protocol-Version", "Last-Event-ID"],
  exposeHeaders: ["WWW-Authenticate", "Mcp-Session-Id"],
});

export const mcpRoutes = (api: Fetcher) => new Hono()
  .use("/.well-known/*", publicCors)
  .use(MCP_PATH, publicCors)
  .get("/.well-known/oauth-protected-resource", (c) => c.json(protectedResourceMetadata()))
  .get(`/.well-known/oauth-protected-resource${MCP_PATH}`, (c) => c.json(protectedResourceMetadata()))
  .get("/.well-known/oauth-authorization-server", (c) => c.json(authorizationServerMetadata()))
  .get(`/.well-known/oauth-authorization-server${MCP_PATH}`, (c) => c.json(authorizationServerMetadata()))
  .post(MCP_PATH, async (c) => {
    const token = bearerToken(c.req.header("authorization"));
    if (!token) {
      return unauthorized("Sign in to Reverhost to use this server");
    }
    const user = await userFromToken(token);
    if (!user) {
      return unauthorized("The access token is invalid or expired");
    }
    const server = createServer(api, token);
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  })
  .on(["GET", "DELETE"], MCP_PATH, (c) => {
    c.header("Allow", "POST");
    return c.json({ error: "Method not allowed" }, 405);
  });
