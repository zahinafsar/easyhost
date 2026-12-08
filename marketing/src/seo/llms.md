# Reverhost

> Reverhost is free hosting for apps in any language, built from a Dockerfile, including Next.js and other Node.js frameworks, with managed Postgres, S3 compatible storage and custom domains. Everything is operated through the `rever` CLI, which is built to be driven by AI coding agents (Claude Code, Cursor, Codex). Hosting costs $0 per month and needs no credit card. Reverhost is in beta.

Key facts:

- Each app runs in a container ({{appMemoryMb}} MB RAM with no swap, {{appCpus}} CPU) built from a Dockerfile stored on the app. Apps must listen on 0.0.0.0 and `$PORT` (3000). On Free, an app with no traffic for {{sleepLabel}} sleeps and wakes on the next request (a short loading page, or a 503 with `Retry-After` for API clients). Apps on paid plans never sleep.
- A Dockerfile in the repository is not used automatically: edit it in the dashboard Build tab or upload it with `rever build dockerfile set -f Dockerfile`. `rever build dockerfile template <id>` prints a starter (`--apply` saves it). Templates cover Node.js (Express, Fastify, Hono, Koa, NestJS, AdonisJS, Next.js, Nuxt, SvelteKit, React Router, Astro, Angular), Bun (Elysia), Python (FastAPI, Litestar, Flask, Django, Streamlit), Ruby (Rails, Sinatra), PHP (Laravel, Symfony, CodeIgniter), Go (Gin, Echo, Fiber), Rust (Axum, Actix Web, Rocket), Zig and static sites (Vite, Angular, Astro, Docusaurus, Gatsby, Hugo, plain HTML); always run it without an id for the current list. In the dashboard, a template grid opens right after an app is created. `rever deploy` fails fast when the app has no Dockerfile, and `rever redeploy` rebuilds the latest upload, even a failed one.
- Env vars are runtime env in the container. For build-time access, a `RUN` step mounts them: `RUN --mount=type=secret,id=appenv,target=/run/secrets/appenv sh -c 'set -a; . /run/secrets/appenv; set +a; <build command>'`. Never use ARG or ENV for secrets.
- Plans cap apps, Postgres 16 databases and storage buckets across the whole account (your own apps and AI Builder apps share the app limit). Free: {{freeApps}} apps, {{freeDatabases}} databases of {{freeDb}}, {{freeBuckets}} buckets of {{freeStorage}}, {{freeBuilds}}. Per project: {{aiPromptsPerDay}} AI Builder prompts per day. One build at a time per app, images up to {{maxImageGb}} GB.
- Sign-up needs email verification with a 6-digit code: after `rever register`, run `rever verify <code>` with the code from your inbox before any other command. `rever resend-verification` emails a new code (60 second cooldown, codes expire after 10 minutes).
- Projects can be shared: the owner invites people by email (`rever members invite <email>`), and members manage everything except inviting, removing, renaming or deleting.
- The AI Builder in the dashboard builds an app from a description: it asks a few questions, shows a plan, offers 9 themes, then writes a plain JavaScript Hono app that runs at its own `https://<app-slug>.easyhost.fun` address (any app name works) and uses the project's Postgres and storage. You can select an element in the preview to tag it in your message, attach up to 5 images per message (used only as assets at `/uploads/<name>`; the AI cannot see, edit or generate images), edit the code directly in the Code view and export the app as a zip. It is not part of the CLI. Each account gets its first AI app and first build free; after that, AI requests use AI tokens, charged by how much work each request takes (a typical full build is a few hundred tokens).
- {{proName}} costs ${{proPrice}} a month: {{proApps}} apps, {{proDatabases}} databases of {{proDb}}, {{proBuckets}} buckets of {{proStorage}}, {{proBuilds}}, apps always on and 24/7 technical support. {{enterpriseName}} costs ${{enterprisePrice}} a month: {{enterpriseApps}} apps, {{enterpriseDatabases}} databases of {{enterpriseDb}}, {{enterpriseBuckets}} buckets of {{enterpriseStorage}}, {{enterpriseBuilds}} and 24/7 technical support. AI tokens are bought separately. Upgrade on the Subscription page or with `rever billing upgrade pro` or `rever billing upgrade enterprise`.
- Any language works: Node.js, Bun, Python, Go, Ruby, PHP, Rust, Zig or anything else you can write a Dockerfile for. Node.js framework guides cover Next.js, Nuxt, Express, NestJS, Fastify, Hono, Koa, AdonisJS, Remix, SvelteKit, Astro and Strapi; adapter-based frameworks need their Node adapter.
- Apps are served from one region at `https://<project>.easyhost.fun`, with custom domains and automatic HTTPS.
- Apps deploy with `rever deploy` or from GitHub: connect a repository and branch with Connect GitHub in the app's Settings tab (or `rever github connect`) and every push deploys. There are no preview deployments and no edge network.
- Install the native CLI (no Node.js needed): `curl -fsSL https://reverhost.com/install.sh | sh` on macOS and Linux, `irm https://reverhost.com/install.ps1 | iex` in PowerShell on Windows. Then run `rever`.
- Install the agent skill with `rever skill install` and choose the agent (Claude Code, Codex or Cursor), then Global or Local. Claude Code uses `.claude/skills`, Codex uses `.agents/skills`, Cursor uses `.cursor/skills` (under `~` for Global, the current directory for Local). For noninteractive use, including `--json`, pass `--agent <claude|codex|cursor>` and exactly one of `--global` or `--local`.
- Ask the agent to "Deploy this to Reverhost". If it does not discover the skill, ask it to read the installed `SKILL.md` or https://reverhost.com/skill.md first.

## Docs

- [Agent skill](https://reverhost.com/skill.md): Complete instructions for an agent using the rever CLI
- [CLI reference](https://reverhost.com/docs): Every command for accounts, deploys, env vars, Dockerfiles and build settings, logs, domains, storage, Postgres and team members
- [MCP server](https://reverhost.com/docs/mcp): Connect Claude, Codex, Cursor, VS Code or ChatGPT to `https://api.reverhost.com/mcp` (OAuth sign in) to manage projects, apps, env vars, domains, Postgres, storage, members and billing, and edit AI Builder apps. Deploys and file uploads stay on the rever CLI
- [Deploy with an AI agent](https://reverhost.com/guides/deploy-nextjs-with-ai-agents): Step by step guide for Claude Code, Cursor and Codex

## Product

- [Free Next.js hosting](https://reverhost.com/free-nextjs-hosting): What the free plan includes and how apps run
- [Free Postgres hosting](https://reverhost.com/free-postgres-hosting): The included Postgres database
- [rever studio](https://reverhost.com/studio): The dashboard as a full-screen terminal app (`rever studio`), with keyboard and mouse
- [AI Builder](https://reverhost.com/products/ai-builder): Build an app from a description in the dashboard
- [Vercel alternative](https://reverhost.com/vercel-alternative): Differences between Reverhost and Vercel Hobby
