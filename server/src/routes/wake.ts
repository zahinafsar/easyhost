import { Hono, type Context } from "hono";
import { prisma } from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { wakeApp } from "../lib/sleep.js";
import { containerName, containerState, startContainer } from "../lib/docker.js";

type WakeState = "starting" | "not_responding" | "unavailable";

const RETRY_SECONDS = 2;
const GIVE_UP_MS = 60_000;
const BOOT_GRACE_MS = 60_000;

const appForHost = async (host: string) => {
  const select = { id: true, slug: true, status: true, suspended: true, deleting: true } as const;
  const suffix = `.${env.appsDomain}`;
  if (host.endsWith(suffix)) {
    return prisma.app.findUnique({ where: { slug: host.slice(0, -suffix.length) }, select });
  }
  const domain = await prisma.appDomain.findUnique({ where: { hostname: host }, select: { app: { select } } });
  if (!domain) {
    return null;
  }
  return domain.app;
};

const runningAppState = async (slug: string): Promise<WakeState> => {
  const name = containerName(slug);
  const container = await containerState(name);
  if (!container.exists) {
    return "unavailable";
  }
  if (container.restarting) {
    return "not_responding";
  }
  if (!container.running) {
    await startContainer(name);
    return "starting";
  }
  if (Date.now() - container.startedAt < BOOT_GRACE_MS) {
    return "starting";
  }
  return "not_responding";
};

const wakeState = async (host: string): Promise<WakeState> => {
  const app = await appForHost(host);
  if (!app || app.suspended || app.deleting) {
    return "unavailable";
  }
  if (app.status === "SLEEPING") {
    await wakeApp(app).catch(() => undefined);
    return "starting";
  }
  if (app.status === "DEPLOYING") {
    return "starting";
  }
  if (app.status !== "RUNNING") {
    return "unavailable";
  }
  return runningAppState(app.slug).catch((): WakeState => "not_responding");
};

const COPY: Record<WakeState, { title: string; text: string }> = {
  starting: { title: "Starting up", text: "This app was asleep and is starting now. The page will load in a few seconds." },
  not_responding: { title: "App not responding", text: "This app is running but not answering requests. It may have crashed or is not listening on port 3000." },
  unavailable: { title: "App unavailable", text: "This app is not running right now. Please try again later." },
};

const page = (state: WakeState) => {
  const copy = COPY[state];
  let script = "";
  if (state === "starting") {
    script = `<script>
(() => {
  const key = "reverhost-wake:" + location.host;
  let started = Number(sessionStorage.getItem(key));
  if (!started || Date.now() - started > ${GIVE_UP_MS * 5}) {
    started = Date.now();
    sessionStorage.setItem(key, String(started));
  }
  if (Date.now() - started > ${GIVE_UP_MS}) {
    sessionStorage.removeItem(key);
    document.querySelector(".loader").remove();
    document.querySelector("h1").textContent = "Still starting";
    document.querySelector("p").textContent = "This app is taking longer than usual to start. Reload the page to try again.";
    return;
  }
  setTimeout(() => location.reload(), ${RETRY_SECONDS * 1000});
})();
</script>`;
  }
  let loader = "";
  if (state === "starting") {
    loader = `<div class="loader" role="status" aria-label="Loading"></div>`;
  }
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${copy.title}</title>
<style>
:root { color-scheme: light dark; --bg: #ffffff; --fg: #0a0a0a; --muted: #6b7280; --line: #e5e7eb; }
@media (prefers-color-scheme: dark) { :root { --bg: #0a0a0a; --fg: #fafafa; --muted: #9ca3af; --line: #27272a; } }
* { box-sizing: border-box; margin: 0; }
body { min-height: 100vh; display: flex; flex-direction: column; background: var(--bg); color: var(--fg); font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif; }
main { flex: 1; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 16px; padding: 24px; text-align: center; }
.loader { width: 32px; height: 32px; border: 3px solid var(--line); border-top-color: var(--fg); border-radius: 50%; animation: spin 0.8s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
h1 { font-size: 18px; font-weight: 600; }
p { max-width: 360px; font-size: 14px; line-height: 1.5; color: var(--muted); }
footer { padding: 20px; text-align: center; font-size: 12px; color: var(--muted); }
footer a { color: inherit; text-decoration: none; font-weight: 500; }
footer a:hover { color: var(--fg); }
</style>
</head>
<body>
<main>
${loader}
<h1>${copy.title}</h1>
<p>${copy.text}</p>
</main>
<footer>Hosted on <a href="https://${env.platformDomain}" target="_blank" rel="noopener">Reverhost</a></footer>
${script}
</body>
</html>`;
};

const wantsHtml = (c: Context) => {
  return c.req.method === "GET" && (c.req.header("accept") ?? "").includes("text/html");
};

export const wakeRoutes = new Hono().all("/", async (c) => {
  const host = (c.req.header("host") ?? "").split(":")[0].toLowerCase();
  const state = await wakeState(host);
  c.header("Cache-Control", "no-store");
  if (state === "starting") {
    c.header("Retry-After", String(RETRY_SECONDS));
  }
  if (wantsHtml(c)) {
    return c.html(page(state), 503);
  }
  if (state === "starting") {
    return c.json({ error: "This app is starting. Try again in a few seconds." }, 503);
  }
  if (state === "not_responding") {
    return c.json({ error: "This app is not responding." }, 502);
  }
  return c.json({ error: "This app is not running." }, 503);
});
