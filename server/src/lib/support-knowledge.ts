import { PLANS, type Plan } from "./plans.js";
import { LIMITS } from "./limits.js";
import { MIN_PURCHASE_TOKENS, MAX_PURCHASE_TOKENS } from "./tokens.js";
import { env } from "./env.js";

const MB = 1024 * 1024;

const size = (bytes: number) => {
  if (bytes >= 1024 * MB) {
    return `${bytes / (1024 * MB)} GB`;
  }
  return `${bytes / MB} MB`;
};

const planLine = (plan: Plan) => {
  let builds = "unlimited build minutes";
  if (plan.buildMinutesPerMonth !== null) {
    builds = `${plan.buildMinutesPerMonth} build minutes per calendar month (UTC, resets on the 1st, counted from build start to finish)`;
  }
  if (plan.buildSpeedup > 1) {
    builds += `, ${plan.buildSpeedup}x faster builds`;
  }
  let sleep = "apps never sleep";
  if (plan.sleepAfterMinutes !== null) {
    sleep = `apps sleep after ${plan.sleepAfterMinutes} minutes without traffic and wake on the next request`;
  }
  let support = "community support";
  if (plan.support) {
    support = "24/7 support";
  }
  return `- ${plan.name} ($${plan.price}/month): ${plan.apps} apps, ${plan.databases} databases, ${plan.buckets} storage buckets across the whole account, ${size(plan.dbBytes)} per database, ${size(plan.storageBytes)} per bucket, ${builds}, ${sleep}, ${support}.`;
};

export const supportKnowledge = () => `
# Reverhost product knowledge

Reverhost hosts apps in any language (built from a Dockerfile), Postgres databases and S3 compatible storage buckets. The dashboard is at ${env.appUrl}. Apps are served at https://<app-slug>.${env.appsDomain}.

## Plans
${PLANS.map(planLine).join("\n")}
Limits count across every project the user owns. There is no limit on the number of projects, but never call anything "unlimited projects". Going over a plan limit pauses the newest apps, blocks databases until data is removed and stops uploads to buckets. Plans are changed on the Subscription page. Failed payments fall back to Free.

## Projects
Everything lives in a project: apps, databases, buckets and members. The project switcher is at the bottom of the left sidebar. Project Settings renames or deletes the project (owner only). Members invites people by email (owner only); invites last 7 days.

## Apps
- "New app" on the Apps page creates an app. Each app builds from a Dockerfile stored on the app (Build tab), not from a Dockerfile in the repo. Templates exist for common stacks. The app must listen on 0.0.0.0 port 3000 (env PORT).
- App page tabs: Deployments, Logs, Environment, Build (Dockerfile and root directory), Domains, Settings (rename, GitHub, transfer, delete).
- Source comes from the rever CLI (\`rever deploy\` in the project folder) or from GitHub (Settings tab, GitHub card, Connect GitHub; every push to the chosen branch deploys).
- Redeploy rebuilds the last source; needed after changing env vars or the Dockerfile.
- Builds run in the cloud, stop after 30 minutes, images must stay under ${size(LIMITS.maxImageBytes)}. Containers get ${size(LIMITS.appMemoryBytes)} memory and half a CPU.
- Build time secrets: env vars are runtime env. In the Dockerfile use \`RUN --mount=type=secret,id=appenv,target=/run/secrets/appenv sh -c 'set -a; . /run/secrets/appenv; set +a; <build command>'\`. Never put secrets in ARG or ENV. \`# syntax=\` lines are rejected.
- Common failures: app not listening on 0.0.0.0:3000, missing env var at build time, npm lockfile out of sync (delete node_modules and package-lock.json, npm install, deploy again), monorepo needs the root directory set in the Build tab, monthly build time used up (wait for the 1st of the month UTC or upgrade).
- Custom domains: Domains tab, add the hostname, create the DNS record shown, then verify.
- Sleeping apps wake on the next request; Start also wakes them.

## Builder
AI app builder: describe an app and the AI writes it, with a live preview. The first AI app and first build are free, after that it uses AI tokens, bought on the AI Tokens page: any amount from ${MIN_PURCHASE_TOKENS} to ${MAX_PURCHASE_TOKENS}, 1 token = $0.01.

## Databases
Postgres. "New database" creates one. The database page shows the connection details (pooled URL for apps, direct URL for migrations), a table editor and a SQL console, and resets the password or deletes it.

## Storage
Public S3 compatible buckets. "New bucket" creates one. The bucket page lists and uploads files, shows the S3 endpoint and keys, rotates keys and deletes the bucket.

## Other
- Subscription page: current plan, usage, upgrade, change plan, cancel or resume.
- MCP page: connect AI assistants (Claude, Cursor and others) to the account.
- CLI: install with \`curl -fsSL https://reverhost.com/install.sh | sh\` (macOS, Linux) or \`irm https://reverhost.com/install.ps1 | iex\` (Windows PowerShell). \`rever login\`, then \`rever deploy\`. \`rever update\` updates the CLI.
`;
