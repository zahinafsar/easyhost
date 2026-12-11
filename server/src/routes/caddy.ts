import { Hono } from "hono";
import { customDomainSlug } from "../lib/domains.js";

const NOT_FOUND_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Domain not found</title>
</head>
<body style="font-family: ui-sans-serif, system-ui, sans-serif; display: flex; min-height: 100vh; align-items: center; justify-content: center; margin: 0;">
<p>This domain is not connected to an app.</p>
</body>
</html>`;

export const caddyRoutes = new Hono()
  .get("/ask", async (c) => {
    const slug = await customDomainSlug(c.req.query("domain") ?? "");
    if (!slug) {
      return c.body(null, 404);
    }
    return c.body(null, 200);
  })
  .get("/route", async (c) => {
    const host = c.req.header("x-forwarded-host") ?? c.req.header("host") ?? "";
    const slug = await customDomainSlug(host);
    if (!slug) {
      c.header("Cache-Control", "no-store");
      return c.html(NOT_FOUND_PAGE, 404);
    }
    c.header("X-Easyhost-App", slug);
    return c.body(null, 200);
  });
