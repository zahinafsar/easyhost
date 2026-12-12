---
name: reverhost
description: Deploy and manage apps on Reverhost (free hosting) with the rever CLI. Use when the user asks to deploy, host, publish or ship an app (any language, built from a Dockerfile) to Reverhost, or to manage its environment variables, build settings, logs, custom domains, S3 storage or Postgres databases.
---

# Reverhost

Reverhost is free hosting for apps in any language, built from a Dockerfile you write, with built-in S3 storage and Postgres. It is in beta. Everything is done through the `rever` CLI. If `rever --version` fails, install it right away without asking: `curl -fsSL https://reverhost.com/install.sh | sh` on macOS and Linux, `irm https://reverhost.com/install.ps1 | iex` in PowerShell on Windows (no Node.js needed). The old npm package `ezhst` is deprecated: if it is installed, remove it with `npm uninstall -g ezhst` and use `rever` (same commands and flags).

## Rules for agents

- Always pass `--json` and parse stdout. Progress and hints go to stderr. On failure the process exits with code 1 and prints `{"error": "..."}`.
- The CLI never prompts without a TTY. Pass every value as a flag.
- Commands that act on a project use the project linked in `.reverhost.json`, or `--project <slug>`. App commands also use `--app <slug-or-id>` or the linked app. With multiple apps, select one explicitly.
- Destructive commands (`projects delete`, `apps delete`, `apps transfer`, `storage delete`, `db delete`) need `--yes`. Only run them when the user explicitly asks.
- Never print secrets (passwords, S3 secret keys, connection strings) back to the user unless they ask. Put them in env vars with `rever env set` instead.
- `.env` files are never uploaded. Environment variables must be set with `rever env set` or `rever env import .env`.

## 1. Authenticate

Check first: `rever whoami --json`. If it fails with "Not logged in":

- Existing account: ask the user for email and password, then `rever login --email <email> --password <password> --json`
- New account: ask for name, email and password, then `rever register --name <name> --email <email> --password <password> --json`. Verification is mandatory: ask the user for the 6-digit code from their inbox and run `rever verify <code> --json` before any other command (`rever resend-verification` sends a new code).
- CI: set `REVER_TOKEN` instead of logging in.

## 2. Pick or create a project

A project holds apps, Postgres databases and storage buckets. The plan caps how many apps, databases and buckets the account has in total. Each app has its own slug and URL: `https://<app-slug>.easyhost.fun`. Existing project apps retain their URLs.

```
rever projects list --json
rever projects create <name> --link --json
rever link --project <slug> --json
```

## 3. Deploy

Every app builds from a Dockerfile stored on the app, not from a file in the repo. Never create, edit or upload a `Dockerfile` file in the user's project. Always write the Dockerfile straight to the app through the CLI. Run inside the app folder:

1. Inspect the repo, then always fetch the current template list from the API with `rever build dockerfile template --json` and pick the id that matches the framework. `rever build dockerfile template <id> --json` returns one template with its Dockerfile. A Dockerfile already in the repo is only a reference: read it, adapt it, and send the result through the CLI like any other.
2. Adapt the template to the repo, then save it to the app by piping it through stdin with a quoted heredoc (`<<'EOF'`, so the shell does not expand `$PORT` or `$(...)`). If the template fits unchanged, `rever build dockerfile template <id> --apply --json` saves it directly.
3. The app must listen on `0.0.0.0` and `$PORT` (3000).
4. Env vars are runtime env. If the build step needs them, use `RUN --mount=type=secret,id=appenv,target=/run/secrets/appenv sh -c 'set -a; . /run/secrets/appenv; set +a; <build command>'`. Never put secrets in `ARG` or `ENV`.
5. Keep the image under 1 GB (slim bases, multi-stage builds for compiled languages). Containers get 256 MB of memory and half a CPU. Download toolchains from fast sources (package managers, official images); a slow download is billed build time and builds stop after 10 minutes.
6. Do not use `# syntax=` lines or images from the Reverhost registry; they are rejected.

```
rever apps create <name> --project <project-slug> --json
rever link --project <project-slug> --app <app-slug> --json
rever env import .env --json
rever build dockerfile set -f - --json <<'EOF'
FROM node:22-alpine
...
EOF
rever deploy --json
```

Success prints `{"deploymentId", "status": "RUNNING", "url"}`. On failure read the build log and fix the cause:

```
rever deployments log --json
```

Common fixes:
- Missing env var at build time: `rever env set KEY=VALUE`, then `rever redeploy`.
- `npm ci` says the lockfile is out of sync: delete `node_modules` and `package-lock.json`, run `npm install`, deploy again.
- Monorepo: `rever build set --root-dir apps/web`.
- Build fails: read the stored Dockerfile with `rever build dockerfile show --json`, fix it, send it back with `rever build dockerfile set -f - <<'EOF'`, then `rever redeploy` (rebuilds the last upload, even a failed one).
- App starts but the URL fails: it is not listening on `0.0.0.0:$PORT`.
- Monthly build time used up: wait for the 1st of the month (UTC) or upgrade (`billing` shows minutes used and the limit); do not loop deploys.

After changing env vars or build settings, run `rever redeploy --json` (rebuilds the last source, upload or GitHub commit). After changing code, run `deploy` again, unless the app deploys from GitHub (`rever github status --json`): then pushing to the connected branch deploys it.

## Commands

Projects and runtime:
- `projects list | info | rename <name> | delete --yes`, `projects create <name> [--link]`, `link --project <slug>`
- `apps list | create <name> | rename <name> | transfer --to <project-slug> --yes | delete --yes` (transfer moves an app to another project you own; only when the user asks)
- `deploy [--verbose] [--app <slug>]`, `redeploy`, `start` (also wakes a sleeping app), `stop`
- `logs [--tail 200]` runtime logs
- `deployments list`, `deployments log [deploymentId]` build logs, `deployments stop [deploymentId]` stops a queued or running build (the active one by default)

Environment and build:
- `env list | set KEY=VALUE... | unset KEY... | import <file>`
- `build show`, `build set --root-dir <dir>` (build context, `""` for the project root), `build reset`
- `build dockerfile show`, `build dockerfile set -f -` (reads stdin; agents always use this), `build dockerfile template [id] [--apply]`

GitHub (deploy on push, only when the user asks for it):
- `github status`, `github connect --repo <owner/name> [--branch <branch>] [--no-auto-deploy]` (deploys the branch head right away; if no GitHub account is linked it fails with an install link: give it to the user, they open it in a browser, then run connect again), `github auto-deploy on|off`, `github deploy [--verbose]` (newest commit), `github disconnect --yes`

Custom domains:
- `domains list | add <hostname> | verify <hostname> | remove <hostname>`
- DNS: CNAME to `<slug>.easyhost.fun`, or an A record to the IP from `domains list` for a root domain. Run `verify` after DNS is set; it issues HTTPS.

Storage (S3 compatible, buckets are private by default; a project can have several buckets):
- `storage list`, `storage create <name>`, and `info | rotate-keys | access public|private | ls [prefix] | upload <files...> [--prefix dir/] | download <key> [output] | rm <key> | delete --yes` on one bucket
- With one bucket in the project it is used automatically; with several pass `--bucket <name>`.
- In app code use any S3 client with endpoint `https://storage.reverhost.com`, region `us-east-1`, `forcePathStyle: true`, and the bucket name and keys from `storage info`. A private bucket is read only with its keys (serve files through your app or presigned URLs); `ls` shows links that expire in 1 hour. Run `storage access public` only when the user wants every file readable by URL: then the file URL is `https://storage.reverhost.com/<bucket>/<key>`.
- Typical setup: `storage create files`, then `env set S3_ENDPOINT=... S3_BUCKET=... S3_ACCESS_KEY_ID=... S3_SECRET_ACCESS_KEY=...` from `storage info --json`.

Database (Postgres; a project can have several databases):
- `db list`, `db create <name>`, and `info | query "<sql>" | query --file <file.sql> | rows <table> [--page n] | reset-password | delete --yes` on one database
- With one database in the project it is used automatically; with several pass `--db <name>`.
- `db info --json` returns `connectionString` (pooled, for the app), `directConnectionString` (for migrations) and `shadowConnectionString` (for `prisma migrate dev`). Set `DATABASE_URL` to `connectionString` with `env set`. Run migrations against `directConnectionString` (for Prisma set `directUrl = env("DIRECT_URL")` and run `prisma migrate deploy`). The pooled URL runs in transaction mode, so `LISTEN/NOTIFY`, session `SET`, advisory locks and temp tables need the direct URL.

Members:
- `members list | invite <email> | revoke <email> | remove <email> --yes | leave --yes`. Only the owner can invite, revoke, remove, rename or delete the project. Members can do everything else.
- `accept-invite <link-or-token>` joins a project. The logged-in email must match the invited email.

Account:
- `whoami`, `logout`, `verify <code>`, `resend-verification`, `forgot-password --email <email>`
- `update` installs the latest rever release in place (`update --check` only reports whether one exists). Run it only when the user asks or a command needs a newer rever.
- If a command fails with "Your email is not verified", ask the user for the 6-digit code from their inbox and run `verify <code>`. Codes expire after 10 minutes; `resend-verification` sends a new one (once a minute).
- Limit errors ("Your Free plan includes ... apps/databases/buckets. Upgrade to ...") are account-wide plan limits: suggest deleting something the user no longer needs, or a bigger plan.
- "This app is paused": the account has more apps than its plan allows, so the newest ones are stopped. "This database is over its size limit": connections are blocked. Free space (drop tables or delete files), delete what is not needed, or upgrade.

Billing:
- `billing` shows the plan, its limits, account usage and usage per project. `billing upgrade [pro|enterprise]` prints a checkout link for the user to open (never pay for them). `billing change <pro|enterprise>` switches an active subscription right away with a prorated charge or credit (only when the user asks). `billing tokens <amount>` prints a checkout link to buy AI tokens (never pay for them). `billing cancel` cancels the subscription at the end of the period and `billing resume` undoes it (only when the user asks). `billing portal` prints the link to manage payment details and invoices.

## Limits

Plans are Free, Pro and Enterprise. Each caps the number of apps, databases and storage buckets across the whole account (AI apps count as apps), the size of each database and bucket, and build minutes per month (each build counts from start to finish). Run `billing --json` for the exact numbers instead of guessing. One build at a time per app; memory and CPU per app are capped. A full bucket rejects uploads; a database over its size is blocked. On Free, an app with no traffic for a while goes to sleep (status `SLEEPING`) and wakes on the next request after a short loading page; API clients get a 503 with `Retry-After` while it starts. Paid plans never sleep and include 24/7 technical support.

Docs: https://reverhost.com/docs
