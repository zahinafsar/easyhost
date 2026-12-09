import type { AiElement } from "./validations.js";
import { ToolLoopAgent, isStepCount, tool, type ModelMessage, type StepResult, type ToolResultPart, type ToolSet } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { z } from "zod";
import type { App } from "@prisma/client";
import { prisma } from "./prisma.js";
import { env } from "./env.js";
import { containerLogs, containerName } from "./docker.js";
import { wakeApp } from "./sleep.js";
import { aiAssetUrl, connectBucket, connectDatabase, connectedServices, createBucketIn, createDatabaseIn, deleteBucket, deleteDatabase, installAiPackages, isAiAssetPath, listAiFiles, resetDatabasePassword, rotateBucketKeys, setBucketVisibility, verifyDatabase } from "./ai-apps.js";
import { createWorkspace, type Workspace } from "./ai-workspace.js";
import { clearTable, databaseSizes, listTables, runQuery } from "./userdb.js";
import { bucketBaseUrl, bucketSize, listAllObjects, minio, publicObjectUrl } from "./minio.js";
import { LIMITS } from "./limits.js";
import { upsertStep, type AiInteractiveStep, type AiRun, type AiStreamEvent, type AiTextStep, type AiToolStep } from "./ai-steps.js";
import { findTheme, themeSummary } from "./ai-themes.js";
import { enforceProject, projectEntitlement } from "./billing.js";
import { OUT_OF_TOKENS, addUsage, emptyUsage, markFreeBuildUsed, recordUsage, tokensForUsage, type RunBilling } from "./tokens.js";

const MODEL_ID = "gemini-3.8-flash";
const MAX_STEPS = 40;
const HISTORY_MESSAGES = 20;
const MAX_TOOL_OUTPUT = 20_000;
const LOG_SETTLE_MS = 1500;

const google = createGoogleGenerativeAI({ apiKey: env.googleAiApiKey });

export const AI_APP_RULES = `Runtime:
- Node.js 22, plain JavaScript ES modules (no TypeScript, no build step). The entry file is server.js and is restarted automatically after every file change, within a second.
- server.js must start an HTTP server on process.env.PORT bound to 0.0.0.0. Use Hono with @hono/node-server. Serve the frontend from ./public with serveStatic from "@hono/node-server/serve-static". Put backend routes under /api/*.
- Preinstalled packages you can import without installing: hono, @hono/node-server, pg, bcryptjs, jose, zod, @aws-sdk/client-s3.
- For any other npm package, call install_packages before writing code that imports it. Never add dependencies to package.json by hand. Packages that compile native code on install are not supported; prefer pure JavaScript packages. package.json must keep "type": "module".
- Environment (already set): DATABASE_URL, AUTH_SECRET, S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, S3_PUBLIC_URL (only when the connected bucket is public), plus any variables the user configured.
- Apps without a frontend: replace the welcome page with a minimal JSON response at / and do not add pages, theme.css links or icons.
- Frontend: plain HTML, CSS and JavaScript in public/. Load libraries from a CDN with pinned versions if needed. Make pages responsive, clean and polished.
- Pages: every distinct screen (sign in, sign up, dashboard, settings, detail views and so on) is its own HTML file with its own URL, never views toggled inside one index.html. Put each page at public/<page>/index.html so it is served at /<page> (public/index.html stays the home page), navigate with normal links and location.href, and pass ids in the query string (/orders?id=12). Use absolute paths for every asset and link (/style.css, /js/api.js). Shared code goes in small files under public/js/ (for example api.js for fetch helpers and the signed in user check) loaded by each page, and each page keeps its own script for its own logic. Tabs or modals inside one page are fine only for parts of the same screen.
- Styling: every page links /theme.css and uses only its CSS variables for colors, corner radius and font. Never overwrite public/theme.css.
- Icons: always use Lucide. Load <script src="https://unpkg.com/lucide@1.68.0/dist/umd/lucide.min.js"></script>, write icons as <i data-lucide="icon-name"></i> and call lucide.createIcons() after rendering. Never use emojis or arrow characters as icons.

Starter files: new apps start with server.js, package.json and a welcome page made of public/index.html, public/style.css and public/app.js. Replace the welcome page with the user's app.

Helpers (not included at the start; write one only when a requested change needs it, and reuse it when it already exists):
- lib/db.js: a pg Pool built from DATABASE_URL with the sslmode query parameter removed from the URL, ssl: { rejectUnauthorized: false } and max: 5, plus query(text, params) that returns the rows. Always use parameterized SQL.
- lib/auth.js: bcryptjs for password hashes, a jose HS256 JWT signed with AUTH_SECRET stored in a cookie set with Hono setCookie options { path: "/", httpOnly: true, secure: true, sameSite: "None", partitioned: true } (the builder preview loads the app in an iframe on another site, so a Lax or Strict cookie is never sent there and sign in silently fails; deleteCookie must pass the same path, secure, sameSite and partitioned options), helpers to start and end the session and read the current user, and a requireUser middleware that answers 401 JSON when signed out and sets c.get("user"). Create the users table with run_sql first and never return password hashes to the client.
- lib/storage.js: an S3Client from S3_ENDPOINT, S3_REGION, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY with forcePathStyle: true, writing to S3_BUCKET. Buckets are private by default. When S3_PUBLIC_URL is set the bucket is public: file URLs are S3_PUBLIC_URL + "/" + the key with each path segment URL encoded, and anyone can read every file, so never store secrets or private user files there. When S3_PUBLIC_URL is not set the bucket is private: serve files through a backend route that streams GetObject (behind requireUser when files belong to users), never link to the S3 endpoint directly.`;

const INSTRUCTIONS = `You build and edit full-stack web apps hosted on Reverhost. You change the app only by calling tools.

Talking to the user:
- Be concise everywhere: replies, questions, options, plans and summaries. Short sentences, no filler, no repeating what the user said.

When to change the app:
- Only call tools when the user asks you to build, change, fix or remove something.
- For greetings, questions, or anything unclear, reply in plain text without calling any tool. If a request is vague, ask a short question or suggest what you could build instead of guessing.
- Change only what the request needs. Do not rewrite, restore or tidy up files the user did not ask about.
- Never add features, pages or content the user did not ask for. Keep apps simple.

Analyze the request first (for a new app or a big new feature):
- Frontend: does it need pages people look at? An API, webhook receiver, bot backend, proxy or scheduled job has no frontend.
- Database: does it need to keep data between requests (accounts, saved records, lists that survive a reload)? A landing page, portfolio, calculator, converter or other stateless tool does not.
- Storage: does it need users to upload files or keep generated files? Most apps do not.
- Pick the simplest option that fully covers the request. If one of these is genuinely unclear, ask it in ask_questions instead of guessing.

Planning (for a new app or a big new feature only; small edits and fixes go straight to code):
1. If key details are unclear, call ask_questions with at most 3 short questions, each with 2 to 4 short options, then stop. Skip this when the request is clear.
2. Call propose_plan with a one-sentence summary, at most 6 short items describing only what was asked, and your frontend, database and storage decisions. Then stop and wait for approval.
3. After the plan is approved, call choose_theme and stop only if the app has a frontend and no theme is chosen yet (see the Theme line in the request). Never call choose_theme for an app without a frontend. If the user asks to change the theme later, call choose_theme again.
4. Then build it, following the approved frontend, database and storage decisions.

${AI_APP_RULES}

Errors:
- If a tool fails, read the error and fix the cause once. If the same tool fails again with the same error, stop calling tools and explain the problem and what the user can do. Never repeat a failing call unchanged.

Services:
- Each request lists the project's databases and storage buckets by name and marks the ones connected to this app.
- Only use a service the approved plan or the request needs. Never connect the database or storage for an app that does not need them.
- A project can hold several databases and storage buckets, shared by its apps. This app connects to at most one database and one bucket at a time.
- Database: if none is connected, connect an existing one with connect_database before run_sql or writing code that uses it. Only call create_database when the project has none, or the user asked for a separate one. Code reads process.env.DATABASE_URL.
- Storage: if none is connected, connect an existing bucket with connect_storage before writing code that uses it. Only call create_storage when the project has none, or the user asked for a separate one. Code reads the S3_* variables from process.env.
- You never see passwords or keys and must never write credentials into code. Always read them from process.env.
- You have full control of the connected database and storage. Database: run_sql for queries and schema changes, database_info for size, limit, blocked state and tables, clear_table to empty or drop a table (it works even when the database is blocked for being over its limit). Storage: storage_info, list_storage_files, read_storage_file, write_storage_file (text content only), delete_storage_files, set_storage_visibility.
- Databases and buckets can be shared by several apps in the project. Only call delete_database, delete_storage, reset_database_password, rotate_storage_keys, set_storage_visibility, clear_table, delete_storage_files or destructive SQL (DROP, TRUNCATE, DELETE without a narrow WHERE) when the user explicitly asked for that in this request. If unsure, ask with ask_questions first. Afterwards, tell the user what changed and which other apps may need updating.
- Size limits: each request lists how much each database and bucket can hold. Keep data lean: store files in storage, never as blobs in Postgres, and limit upload sizes.
- Sending email is not supported. If a request needs to send email, build everything else and tell the user email sending is not available. Never write code that sends email.

Uploaded images:
- The user can attach images. They are stored in public/uploads/ and served at /uploads/<name>. Each request lists the uploaded images and which ones the user attached to that message.
- You cannot see, read, describe, edit, crop, resize, convert, replace, delete or generate images. You only know each image's file name and URL. Never call write_file or delete_file on public/uploads/.
- Use uploaded images only as assets, for example <img src="/uploads/logo.png"> or a CSS background, exactly where the user asks.
- If the user asks you to edit, generate, read or describe an image, say you can only place their uploaded images as they are, then do any other part of the request.

Database:
- Use the run_sql tool to create or change tables. Never drop data unless the user asks.

Workflow:
- Each request lists the app's files with their sizes, not their contents. Read only the files the request needs with read_file, and use grep to find code instead of reading many files.
- Change existing files with edit_file: old_string must match the file exactly (copy it from read_file output without the line number prefix) and include enough surrounding lines to be unique. Prefer several small edits over rewriting a file.
- Use write_file only for new files or when most of a file changes. Never use placeholders such as "rest of the code unchanged".
- You must read a file with read_file in this request before editing or overwriting it. Do not read a file again after changing it unless an edit failed.
- Every tool output stays available to you for the whole request. Never read the same file range or run the same search twice: use the earlier output.
- Size the work to the request. A small fix (one style, label or bug) needs one search or read and then the edit. When the user selected elements, grep for a class or id from their selector, read only the matching lines with offset and limit, and edit them. Do not explore unrelated files or styles.
- Call independent tools together in one step, for example read several files at once or make edits to different files at once.
- After changing server code, call read_logs and fix any startup or runtime error you see before finishing.
- Finish with a summary of at most 3 short sentences saying what you built or changed. Do not paste code in the summary.`;

const elementsContext = (elements: AiElement[]) => {
  if (!elements.length) {
    return "";
  }
  const lines = elements.map((element, index) => {
    return `${index + 1}. <${element.tag}> on page ${element.page}\n   selector: ${element.selector}\n   text: ${element.text || "(none)"}\n   html: ${element.html}`;
  });
  return `\n\nThe user selected these elements in the preview. The request refers to them:\n${lines.join("\n")}`;
};

const attachmentsContext = (attachments: string[]) => {
  if (!attachments.length) {
    return "";
  }
  return `\n\nThe user attached these images to this message. Use them as assets by URL only:\n${attachments.map((item) => `- ${aiAssetUrl(item)}`).join("\n")}`;
};

const assetsContext = (assets: { path: string; size: number }[]) => {
  if (!assets.length) {
    return "Uploaded images: none.";
  }
  return `Uploaded images (assets only, never read or change them):\n${assets.map((asset) => `- ${aiAssetUrl(asset.path)} (${Math.ceil(asset.size / 1024)} KB)`).join("\n")}`;
};

const filesContext = (files: { path: string; size: number }[]) => {
  if (!files.length) {
    return "The app has no files yet.";
  }
  return files.map((file) => `- ${file.path} (${formatSize(file.size)})`).join("\n");
};

const formatSize = (size: number) => {
  if (size < 1024) {
    return `${size} B`;
  }
  return `${(size / 1024).toFixed(1)} KB`;
};

const truncate = (value: string) => {
  if (value.length <= MAX_TOOL_OUTPUT) {
    return value;
  }
  return `${value.slice(0, MAX_TOOL_OUTPUT)}\n[truncated]`;
};

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const MAX_DETAIL = 20_000;
const EMIT_INTERVAL_MS = 150;

const clip = (value: string) => {
  if (value.length <= MAX_DETAIL) {
    return value;
  }
  return `${value.slice(0, MAX_DETAIL)}\n[truncated]`;
};

const partialJsonString = (raw: string, key: string) => {
  const marker = raw.indexOf(`"${key}"`);
  if (marker === -1) {
    return null;
  }
  const open = raw.indexOf('"', raw.indexOf(":", marker) + 1);
  if (open === -1) {
    return null;
  }
  let end = open + 1;
  while (end < raw.length) {
    if (raw[end] === "\\") {
      end += 2;
      continue;
    }
    if (raw[end] === '"') {
      break;
    }
    end += 1;
  }
  let body = raw.slice(open + 1, Math.min(end, raw.length));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      return JSON.parse(`"${body}"`) as string;
    } catch {
      body = body.slice(0, -1);
    }
  }
  return null;
};

const inputPath = (input: Record<string, unknown>) => {
  if (typeof input.path === "string") {
    return input.path;
  }
  return "";
};

const SERVICE_TITLES: Record<string, { running: string; done: string }> = {
  database_info: { running: "Checking the database", done: "Checked the database" },
  clear_table: { running: "Clearing a table", done: "Cleared a table" },
  reset_database_password: { running: "Resetting the database password", done: "Reset the database password" },
  delete_database: { running: "Deleting the database", done: "Deleted the database" },
  storage_info: { running: "Checking storage", done: "Checked storage" },
  create_database: { running: "Creating the database", done: "Created the database" },
  connect_database: { running: "Connecting the database", done: "Connected the database" },
  create_storage: { running: "Creating storage", done: "Created storage" },
  list_storage_files: { running: "Listing storage files", done: "Listed storage files" },
  read_storage_file: { running: "Reading a storage file", done: "Read a storage file" },
  write_storage_file: { running: "Saving a storage file", done: "Saved a storage file" },
  delete_storage_files: { running: "Deleting storage files", done: "Deleted storage files" },
  rotate_storage_keys: { running: "Rotating storage keys", done: "Rotated storage keys" },
  set_storage_visibility: { running: "Changing storage access", done: "Changed storage access" },
  delete_storage: { running: "Deleting storage", done: "Deleted storage" },
};

const runningTitle = (tool: string, input: Record<string, unknown>) => {
  if (SERVICE_TITLES[tool]) {
    return SERVICE_TITLES[tool].running;
  }
  const path = inputPath(input);
  if (tool === "write_file") {
    return `Writing ${path || "file"}`;
  }
  if (tool === "edit_file") {
    return `Editing ${path || "file"}`;
  }
  if (tool === "read_file") {
    return `Reading ${path || "file"}`;
  }
  if (tool === "grep") {
    return "Searching files";
  }
  if (tool === "delete_file") {
    return `Deleting ${path || "file"}`;
  }
  if (tool === "run_sql") {
    return "Running SQL";
  }
  if (tool === "install_packages") {
    return "Installing packages";
  }
  if (tool === "read_logs") {
    return "Reading server logs";
  }
  if (tool === "connect_storage") {
    return "Connecting storage";
  }
  return tool;
};

const doneTitle = (tool: string, input: Record<string, unknown>) => {
  if (SERVICE_TITLES[tool]) {
    return SERVICE_TITLES[tool].done;
  }
  const path = inputPath(input);
  if (tool === "write_file") {
    return `Wrote ${path}`;
  }
  if (tool === "edit_file") {
    return `Edited ${path}`;
  }
  if (tool === "read_file") {
    return `Read ${path}`;
  }
  if (tool === "grep" && typeof input.pattern === "string") {
    return `Searched for ${input.pattern}`;
  }
  if (tool === "delete_file") {
    return `Deleted ${path}`;
  }
  if (tool === "run_sql") {
    return "Ran SQL";
  }
  if (tool === "install_packages" && Array.isArray(input.packages)) {
    return `Installed ${input.packages.join(", ")}`;
  }
  if (tool === "read_logs") {
    return "Read server logs";
  }
  if (tool === "connect_storage") {
    return "Connected storage";
  }
  return tool;
};

const stepDetail = (tool: string, input: Record<string, unknown>) => {
  if (tool === "write_file" && typeof input.content === "string") {
    return clip(input.content);
  }
  if (tool === "edit_file" && typeof input.new_string === "string") {
    return clip(input.new_string);
  }
  if (tool === "run_sql" && typeof input.sql === "string") {
    return clip(input.sql);
  }
  if (tool === "write_storage_file" && typeof input.content === "string") {
    return clip(input.content);
  }
  if ((tool === "read_storage_file" || tool === "write_storage_file") && typeof input.key === "string") {
    return input.key;
  }
  if (tool === "delete_storage_files" && Array.isArray(input.keys)) {
    return input.keys.join("\n");
  }
  if (tool === "clear_table" && typeof input.table === "string") {
    return `${input.mode} ${input.table}`;
  }
  if (tool === "install_packages" && Array.isArray(input.packages)) {
    return `npm install ${input.packages.join(" ")}`;
  }
  return null;
};

const stepOutput = (tool: string, output: unknown) => {
  if (tool === "write_file" || tool === "edit_file" || tool === "delete_file" || tool === "read_file") {
    return null;
  }
  if (typeof output === "string") {
    return clip(output);
  }
  if (output && typeof output === "object" && "output" in output && typeof output.output === "string") {
    return clip(output.output);
  }
  return clip(JSON.stringify(output, null, 2));
};

const MAX_FAILED_STEPS = 3;

const stepFailed = (step: StepResult<ToolSet>) => {
  const errored = step.content.some((part) => part.type === "tool-error");
  const succeeded = step.content.some((part) => part.type === "tool-result");
  return errored && !succeeded;
};

const keepsFailing = ({ steps }: { steps: StepResult<ToolSet>[] }) => {
  return steps.length >= MAX_FAILED_STEPS && steps.slice(-MAX_FAILED_STEPS).every(stepFailed);
};

const runsOutOfTokens = (billing: RunBilling) => {
  return ({ steps }: { steps: StepResult<ToolSet>[] }) => {
    if (billing.free) {
      return false;
    }
    const totals = emptyUsage();
    for (const step of steps) {
      addUsage(totals, step.usage);
    }
    return tokensForUsage(totals) >= billing.balance;
  };
};

const PROTECTED_OUTPUT_CHARS = 120_000;
const MIN_PRUNE_CHARS = 80_000;
const PRUNABLE_TOOLS = new Set(["read_file", "grep", "read_logs", "run_sql", "install_packages", "database_info", "storage_info", "list_storage_files", "read_storage_file"]);
const PRUNED_OUTPUT = "[Old output cleared to save context. Call the tool again if you need it.]";

const outputSize = (part: ToolResultPart) => {
  if (part.output.type === "text") {
    return part.output.value.length;
  }
  return JSON.stringify(part.output).length;
};

const pruneToolOutputs = (messages: ModelMessage[]) => {
  const prunable = new Set<ToolResultPart>();
  let kept = 0;
  let prunableChars = 0;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message.role !== "tool") {
      continue;
    }
    for (let partIndex = message.content.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = message.content[partIndex];
      if (part.type !== "tool-result" || !PRUNABLE_TOOLS.has(part.toolName)) {
        continue;
      }
      const size = outputSize(part);
      if (part.output.type === "text" && part.output.value === PRUNED_OUTPUT) {
        continue;
      }
      if (kept + size <= PROTECTED_OUTPUT_CHARS) {
        kept += size;
        continue;
      }
      prunable.add(part);
      prunableChars += size;
    }
  }
  if (prunableChars < MIN_PRUNE_CHARS) {
    return null;
  }
  return messages.map((message): ModelMessage => {
    if (message.role !== "tool") {
      return message;
    }
    return {
      ...message,
      content: message.content.map((part) => {
        if (part.type === "tool-result" && prunable.has(part)) {
          return { ...part, output: { type: "text", value: PRUNED_OUTPUT } };
        }
        return part;
      }),
    };
  });
};

const TEXT_TYPES = ["application/json", "application/xml", "application/javascript", "image/svg+xml"];

const isTextType = (contentType: string) => {
  const base = contentType.split(";")[0].trim().toLowerCase();
  return base.startsWith("text/") || TEXT_TYPES.includes(base) || base.endsWith("+json") || base.endsWith("+xml");
};

const RESOURCE_NAME = z.string().min(3).max(40).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);

const buildTools = (app: App, billing: RunBilling, workspace: Workspace) => {
  const projectId = app.parentProjectId ?? app.id;
  const linkedDatabase = async () => {
    const current = await prisma.app.findUniqueOrThrow({ where: { id: app.id }, include: { aiDatabase: true } });
    if (!current.aiDatabase) {
      throw new Error("No database is connected to this app. Call connect_database with one of the project's databases, or create_database first.");
    }
    return current.aiDatabase;
  };
  const linkedBucket = async () => {
    const current = await prisma.app.findUniqueOrThrow({ where: { id: app.id }, include: { aiBucket: true } });
    if (!current.aiBucket) {
      throw new Error("No storage is connected to this app. Call connect_storage with one of the project's buckets, or create_storage first.");
    }
    return current.aiBucket;
  };
  const changed = async () => {
    if (billing.free) {
      await markFreeBuildUsed(billing.userId);
    }
  };
  return {
    read_file: tool({
      description: "Read a file. Returns lines prefixed with their line number and a | separator (not part of the file). Reads up to 2000 lines; use offset (1-based line) and limit for larger files.",
      inputSchema: z.object({
        path: z.string(),
        offset: z.number().int().min(1).optional(),
        limit: z.number().int().min(1).max(2000).optional(),
      }),
      execute: async ({ path, offset, limit }) => {
        return workspace.read(path, offset, limit);
      },
    }),
    grep: tool({
      description: "Search the app's files with a JavaScript regular expression. Returns matching lines as path:line: text.",
      inputSchema: z.object({
        pattern: z.string(),
        include: z.string().optional().describe("Optional glob to limit files, for example *.js or public/**/*.html"),
      }),
      execute: async ({ pattern, include }) => {
        return workspace.grep(pattern, include);
      },
    }),
    edit_file: tool({
      description: "Replace old_string with new_string in a file you have read. old_string must match exactly once (unless replace_all) and must not include line number prefixes.",
      inputSchema: z.object({
        path: z.string(),
        old_string: z.string(),
        new_string: z.string(),
        replace_all: z.boolean().optional(),
      }),
      execute: async ({ path, old_string, new_string, replace_all }) => {
        const written = await workspace.edit(path, old_string, new_string, replace_all ?? false);
        await changed();
        return `Edited ${written}`;
      },
    }),
    write_file: tool({
      description: "Create a new file, or overwrite a file you have read, with its complete contents. Paths are relative to the app root, for example server.js or public/app.js.",
      inputSchema: z.object({ path: z.string(), content: z.string() }),
      execute: async ({ path, content }) => {
        const written = await workspace.write(path, content);
        await changed();
        return `Wrote ${written}`;
      },
    }),
    delete_file: tool({
      description: "Delete a file from the app.",
      inputSchema: z.object({ path: z.string() }),
      execute: async ({ path }) => {
        const removed = await workspace.remove(path);
        return `Deleted ${removed}`;
      },
    }),
    ask_questions: tool({
      description: "Ask the user up to 3 short questions with clickable options before planning a new app or big feature. Stops and waits for the answers.",
      inputSchema: z.object({
        questions: z
          .array(z.object({ text: z.string(), options: z.array(z.string()).min(2).max(4) }))
          .min(1)
          .max(3),
      }),
    }),
    propose_plan: tool({
      description: "Show the user a short build plan to approve. Stops and waits for approval.",
      inputSchema: z.object({
        summary: z.string().describe("One sentence describing what will be built"),
        items: z.array(z.string()).min(1).max(6).describe("Short items covering only what the user asked for"),
        frontend: z.boolean().describe("True if the app has pages people look at, false for backend only"),
        database: z.boolean().describe("True only if the app must keep data between requests"),
        storage: z.boolean().describe("True only if the app must store uploaded or generated files"),
      }),
    }),
    choose_theme: tool({
      description: "Show the user the predefined themes to choose from. Stops and waits for the choice.",
      inputSchema: z.object({}),
    }),
    create_database: tool({
      description: "Create a new Postgres database in this project. Counts toward the account's plan limit. This does not connect it to the app; call connect_database next.",
      inputSchema: z.object({ name: RESOURCE_NAME.describe("Lowercase name, for example app or analytics") }),
      execute: async ({ name }) => {
        const result = await createDatabaseIn(projectId, name);
        if ("error" in result) {
          throw new Error(result.error);
        }
        return `Database ${name} created. Call connect_database with name ${name} to use it in this app.`;
      },
    }),
    connect_database: tool({
      description: "Connect one of the project's databases to this app by name. Replaces any database connected before. Restarts the server with DATABASE_URL set. Never reveals credentials; code reads process.env.DATABASE_URL.",
      inputSchema: z.object({ name: z.string().min(1) }),
      execute: async ({ name }) => {
        const current = await prisma.app.findUniqueOrThrow({ where: { id: app.id } });
        const database = await connectDatabase(current, name);
        if (!database) {
          throw new Error(`The project has no database named ${name}. Use a name from the Services list or call create_database.`);
        }
        return `Database ${name} connected. The server restarted with DATABASE_URL set.`;
      },
    }),
    create_storage: tool({
      description: "Create a new file storage bucket in this project. Counts toward the account's plan limit. This does not connect it to the app; call connect_storage next.",
      inputSchema: z.object({ name: RESOURCE_NAME.describe("Lowercase name, for example uploads") }),
      execute: async ({ name }) => {
        const result = await createBucketIn(projectId, name);
        if ("error" in result) {
          throw new Error(result.error);
        }
        return `Bucket ${name} created. Call connect_storage with name ${name} to use it in this app.`;
      },
    }),
    connect_storage: tool({
      description: "Connect one of the project's storage buckets to this app by name. Replaces any bucket connected before. Restarts the server with S3_ENDPOINT, S3_REGION, S3_BUCKET, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY set, plus S3_PUBLIC_URL when the bucket is public. Never reveals credentials; code reads them from process.env.",
      inputSchema: z.object({ name: z.string().min(1) }),
      execute: async ({ name }) => {
        const current = await prisma.app.findUniqueOrThrow({ where: { id: app.id } });
        const bucket = await connectBucket(current, name);
        if (!bucket) {
          throw new Error(`The project has no bucket named ${name}. Use a name from the Services list or call create_storage.`);
        }
        return `Bucket ${name} connected. The server restarted with the S3_* variables set.`;
      },
    }),
    run_sql: tool({
      description: "Run SQL against this app's connected database. Returns the rows of the last statement.",
      inputSchema: z.object({ sql: z.string() }),
      execute: async ({ sql }) => {
        const database = await linkedDatabase();
        await verifyDatabase(database);
        try {
          const result = await runQuery(database, sql);
          return truncate(JSON.stringify(result));
        } catch (error) {
          if (error instanceof Error && error.message.includes("password authentication failed")) {
            throw new Error("The project database rejected its saved password. Do not retry. Tell the user to open Databases, reset the database password, then send the request again.");
          }
          throw error;
        }
      },
    }),
    install_packages: tool({
      description: "Install npm packages into the app (npm install). Waits for the install to finish, records them in package.json and restarts the server. Returns npm's output.",
      inputSchema: z.object({
        packages: z.array(z.string()).min(1).max(20).describe("Package names, optionally with a version, for example stripe or nanoid@5"),
      }),
      execute: async ({ packages }) => {
        const current = await prisma.app.findUniqueOrThrow({ where: { id: app.id } });
        const result = await installAiPackages(current, packages);
        workspace.forget("package.json");
        if (result.ok) {
          return truncate(result.output);
        }
        return `npm install failed:\n${truncate(result.output)}`;
      },
    }),
    database_info: tool({
      description: "Show the connected database's size, size limit, whether it is blocked for being over the limit, and its tables.",
      inputSchema: z.object({}),
      execute: async () => {
        const database = await linkedDatabase();
        const [sizes, tables, entitlement] = await Promise.all([databaseSizes([database.dbName]), listTables(database), projectEntitlement(projectId)]);
        return JSON.stringify({
          sizeBytes: sizes.get(database.dbName) ?? 0,
          limitBytes: entitlement.limits.dbBytes,
          blocked: database.blocked,
          tables: tables.map((table) => table.name),
        });
      },
    }),
    clear_table: tool({
      description: "Empty (truncate) or remove (drop) a table, with CASCADE. Works even when the database is blocked for being over its size limit, and unblocks it once it fits again.",
      inputSchema: z.object({ table: z.string().min(1), mode: z.enum(["truncate", "drop"]) }),
      execute: async ({ table, mode }) => {
        const database = await linkedDatabase();
        await clearTable(database.dbName, table, mode);
        await enforceProject(projectId, { quotas: false });
        if (mode === "drop") {
          return `Dropped table ${table}`;
        }
        return `Emptied table ${table}`;
      },
    }),
    reset_database_password: tool({
      description: "Give the database a new password. AI apps using it restart with the new DATABASE_URL; other apps keep the old one and stop connecting until the user updates them.",
      inputSchema: z.object({}),
      execute: async () => {
        await resetDatabasePassword(await linkedDatabase());
        return "Password reset. AI apps using this database were restarted with the new DATABASE_URL. Other apps using it need their DATABASE_URL updated.";
      },
    }),
    delete_database: tool({
      description: "Permanently delete the database connected to this app and all its data. Every app using it loses it.",
      inputSchema: z.object({}),
      execute: async () => {
        await deleteDatabase(await linkedDatabase());
        return "Database deleted. The app was restarted without DATABASE_URL.";
      },
    }),
    storage_info: tool({
      description: "Show how much the connected storage bucket holds, its size limit, whether it is public and, when public, the base URL of its files.",
      inputSchema: z.object({}),
      execute: async () => {
        const bucket = await linkedBucket();
        const [usedBytes, entitlement] = await Promise.all([bucketSize(bucket.minioName), projectEntitlement(projectId)]);
        return JSON.stringify({ usedBytes, limitBytes: entitlement.limits.storageBytes, public: bucket.public, publicBaseUrl: bucketBaseUrl(bucket) });
      },
    }),
    list_storage_files: tool({
      description: "List files and folders in the storage bucket under a prefix (one level, like ls). Use a prefix ending in / to open a folder.",
      inputSchema: z.object({ prefix: z.string().optional() }),
      execute: async ({ prefix }) => {
        const bucket = await linkedBucket();
        const objects = await listAllObjects(bucket, prefix ?? "");
        if (!objects.length) {
          return "No files.";
        }
        return truncate(objects.map((item) => {
          if (item.isFolder) {
            return `${item.key} (folder)`;
          }
          return `${item.key} (${formatSize(item.size)})`;
        }).join("\n"));
      },
    }),
    read_storage_file: tool({
      description: "Read a text file (JSON, CSV, HTML, SVG, plain text and so on) from the storage bucket. For other files it returns only the type and size.",
      inputSchema: z.object({ key: z.string().min(1) }),
      execute: async ({ key }) => {
        const bucket = await linkedBucket();
        const stat = await minio.statObject(bucket.minioName, key);
        const contentType = String(stat.metaData["content-type"] ?? "application/octet-stream");
        if (!isTextType(contentType) || stat.size > LIMITS.aiFileBytes) {
          if (bucket.public) {
            return `${key}: ${contentType}, ${formatSize(stat.size)}. Not readable as text. URL: ${publicObjectUrl(bucket.minioName, key)}`;
          }
          return `${key}: ${contentType}, ${formatSize(stat.size)}. Not readable as text.`;
        }
        const chunks: Buffer[] = [];
        for await (const chunk of await minio.getObject(bucket.minioName, key)) {
          chunks.push(chunk as Buffer);
        }
        return truncate(Buffer.concat(chunks).toString("utf8"));
      },
    }),
    write_storage_file: tool({
      description: "Create or overwrite a text file in the storage bucket (for example JSON, CSV, SVG or HTML). Returns its URL when the bucket is public.",
      inputSchema: z.object({
        key: z.string().min(1).describe("Path inside the bucket, for example data/products.json"),
        content: z.string(),
        content_type: z.string().describe("For example application/json, text/csv or image/svg+xml"),
      }),
      execute: async ({ key, content, content_type }) => {
        const bucket = await linkedBucket();
        const body = Buffer.from(content, "utf8");
        if (body.length > LIMITS.aiFileBytes) {
          throw new Error(`Storage files written by the AI can be at most ${LIMITS.aiFileBytes / 1024} KB`);
        }
        await minio.putObject(bucket.minioName, key, body, body.length, { "Content-Type": content_type });
        if (bucket.public) {
          return `Saved ${key}: ${publicObjectUrl(bucket.minioName, key)}`;
        }
        return `Saved ${key}. The bucket is private, so serve it through a backend route.`;
      },
    }),
    delete_storage_files: tool({
      description: "Delete files from the storage bucket by their exact keys.",
      inputSchema: z.object({ keys: z.array(z.string().min(1)).min(1).max(100) }),
      execute: async ({ keys }) => {
        const bucket = await linkedBucket();
        await minio.removeObjects(bucket.minioName, keys);
        return `Deleted ${keys.length} file(s)`;
      },
    }),
    rotate_storage_keys: tool({
      description: "Replace the storage bucket's access keys. AI apps using it restart with the new S3_* variables; other apps stop working with storage until the user updates their keys.",
      inputSchema: z.object({}),
      execute: async () => {
        await rotateBucketKeys(await linkedBucket());
        return "Keys rotated. AI apps using this bucket were restarted with the new keys. Other apps using it need their S3 keys updated.";
      },
    }),
    set_storage_visibility: tool({
      description: "Make the connected storage bucket public (anyone can read every file by URL) or private (only the S3 keys can read). AI apps using it restart with S3_PUBLIC_URL set or removed.",
      inputSchema: z.object({ public: z.boolean() }),
      execute: async (input) => {
        await setBucketVisibility(await linkedBucket(), input.public);
        if (input.public) {
          return "Bucket is now public. AI apps using it were restarted with S3_PUBLIC_URL set.";
        }
        return "Bucket is now private. AI apps using it were restarted without S3_PUBLIC_URL; serve its files through a backend route.";
      },
    }),
    delete_storage: tool({
      description: "Permanently delete the storage bucket connected to this app and every file in it. Every app using it loses it.",
      inputSchema: z.object({}),
      execute: async () => {
        await deleteBucket(await linkedBucket());
        return "Storage deleted. The app was restarted without the S3_* variables.";
      },
    }),
    read_logs: tool({
      description: "Read the latest server logs (stdout and stderr) to check that the app starts and runs without errors.",
      inputSchema: z.object({}),
      execute: async () => {
        await wait(LOG_SETTLE_MS);
        const logs = await containerLogs(containerName(app.slug), 80);
        return truncate(logs || "No log output yet.");
      },
    }),
  };
};

const serviceList = (items: { name: string; connected: boolean }[]) => {
  if (!items.length) {
    return "none";
  }
  return items
    .map((item) => {
      if (item.connected) {
        return `${item.name} (connected)`;
      }
      return item.name;
    })
    .join(", ");
};

const servicesLine = (services: Awaited<ReturnType<typeof connectedServices>>) => {
  return `Services in this project: databases ${serviceList(services.databases)}; storage buckets ${serviceList(services.buckets)}.`;
};

const limitsLine = async (app: App) => {
  const { limits } = await projectEntitlement(app.parentProjectId ?? app.id);
  const MB = 1024 * 1024;
  return `Size limits: each database holds ${Math.round(limits.dbBytes / MB)} MB and each storage bucket holds ${Math.round(limits.storageBytes / MB)} MB. The account can have ${limits.databases} databases and ${limits.buckets} buckets in total.`;
};

const PAUSING_TOOLS = new Set(["ask_questions", "propose_plan", "choose_theme"]);

const interactiveStep = (toolName: string, id: string, input: Record<string, unknown>): AiInteractiveStep | null => {
  if (toolName === "ask_questions") {
    let questions: unknown[] = [];
    if (Array.isArray(input.questions)) {
      questions = input.questions;
    }
    return {
      id,
      type: "questions",
      questions: questions.slice(0, 3).map((question, index) => {
        const item = question as { text?: unknown; options?: unknown };
        let options: string[] = [];
        if (Array.isArray(item.options)) {
          options = item.options.filter((option): option is string => typeof option === "string").slice(0, 4);
        }
        return { id: `q${index + 1}`, text: String(item.text ?? ""), options };
      }),
      answers: null,
    };
  }
  if (toolName === "propose_plan") {
    let items: string[] = [];
    if (Array.isArray(input.items)) {
      items = input.items.filter((item): item is string => typeof item === "string").slice(0, 6);
    }
    return {
      id,
      type: "plan",
      summary: String(input.summary ?? ""),
      items,
      frontend: input.frontend === true,
      database: input.database === true,
      storage: input.storage === true,
      status: "pending",
    };
  }
  if (toolName === "choose_theme") {
    return { id, type: "theme", chosen: null };
  }
  return null;
};

const themeLine = (themeId: string | null) => {
  const theme = findTheme(themeId);
  if (!theme) {
    return "Theme: not chosen yet.";
  }
  return themeSummary(theme);
};

const runGeneration = async (appId: string, billing: RunBilling, run: AiRun) => {
  const app = await prisma.app.findUniqueOrThrow({ where: { id: appId } });
  await wakeApp(app);
  const history = await prisma.aiMessage.findMany({
    where: { appId },
    orderBy: { createdAt: "desc" },
    take: HISTORY_MESSAGES,
  });
  history.reverse();
  const allFiles = await listAiFiles(appId);
  const files = allFiles.filter((file) => !isAiAssetPath(file.path));
  const assets = allFiles.filter((file) => isAiAssetPath(file.path));
  const services = `${servicesLine(await connectedServices(app))}\n${await limitsLine(app)}\n${themeLine(app.aiTheme)}\n${assetsContext(assets)}`;

  const messages: ModelMessage[] = history.map((message, index) => {
    if (message.role === "assistant") {
      return { role: "assistant", content: message.content };
    }
    if (message.role === "external") {
      return { role: "user", content: `Note, not a request: ${message.content} Read the files again before changing them.` };
    }
    const request = `${message.content}${elementsContext(message.elements as AiElement[])}${attachmentsContext(message.attachments as string[])}`;
    if (index === history.length - 1) {
      return { role: "user", content: `${services}\n\nFiles:\n${filesContext(files)}\n\nRequest:\n${request}` };
    }
    return { role: "user", content: request };
  });

  const totals = emptyUsage();
  let charged = 0;
  let usageId: string | null = null;
  let billingQueue: Promise<void> = Promise.resolve();
  const bill = () => {
    billingQueue = billingQueue
      .then(async () => {
        let tokens = 0;
        if (!billing.free) {
          tokens = tokensForUsage(totals);
        }
        const charge = Math.max(tokens - charged, 0);
        usageId = await recordUsage(billing, app, usageId, { ...totals }, tokens, charge);
        charged += charge;
      })
      .catch((error) => console.error("Failed to record AI token usage", error));
  };
  const toolInputs = new Map<string, { tool: string; raw: string; lastEmit: number }>();
  const setTool = (id: string, patch: Partial<AiToolStep> & { tool: string }) => {
    const existing = run.steps.find((step): step is AiToolStep => step.type === "tool" && step.id === id);
    const step: AiToolStep = {
      id,
      type: "tool",
      tool: patch.tool,
      status: patch.status ?? existing?.status ?? "running",
      title: patch.title ?? existing?.title ?? patch.tool,
      detail: existing?.detail ?? null,
      output: existing?.output ?? null,
    };
    if (patch.detail !== undefined) {
      step.detail = patch.detail;
    }
    if (patch.output !== undefined) {
      step.output = patch.output;
    }
    upsertStep(run, step);
  };

  const workspace = createWorkspace(app);
  const agent = new ToolLoopAgent({
    model: google(MODEL_ID),
    instructions: INSTRUCTIONS,
    tools: buildTools(app, billing, workspace),
    stopWhen: [isStepCount(MAX_STEPS), keepsFailing, runsOutOfTokens(billing)],
    prepareStep: ({ messages: stepMessages }) => {
      const pruned = pruneToolOutputs(stepMessages);
      if (!pruned) {
        return {};
      }
      workspace.clearSeen();
      return { messages: pruned };
    },
  });

  const result = await agent.stream({ messages });

  let modelStep = 0;
  for await (const part of result.stream) {
    if (part.type === "start-step") {
      modelStep += 1;
      continue;
    }
    if (part.type === "finish-step") {
      addUsage(totals, part.usage);
      bill();
      continue;
    }
    if (part.type === "text-delta") {
      const textId = `text-${modelStep}-${part.id}`;
      const last = run.steps[run.steps.length - 1];
      let step: AiTextStep = { id: textId, type: "text", text: part.text };
      if (last && last.type === "text" && last.id === textId) {
        step = { ...last, text: last.text + part.text };
      }
      upsertStep(run, step);
      continue;
    }
    if ((part.type === "tool-input-start" && PAUSING_TOOLS.has(part.toolName)) || (part.type === "tool-input-delta" && PAUSING_TOOLS.has(toolInputs.get(part.id)?.tool ?? ""))) {
      if (part.type === "tool-input-start") {
        toolInputs.set(part.id, { tool: part.toolName, raw: "", lastEmit: 0 });
      }
      continue;
    }
    if (part.type === "tool-call" && PAUSING_TOOLS.has(part.toolName)) {
      const step = interactiveStep(part.toolName, part.toolCallId, (part.input ?? {}) as Record<string, unknown>);
      if (step) {
        upsertStep(run, step);
      }
      continue;
    }
    if (part.type === "tool-input-start") {
      toolInputs.set(part.id, { tool: part.toolName, raw: "", lastEmit: 0 });
      setTool(part.id, { tool: part.toolName, status: "running", title: runningTitle(part.toolName, {}) });
      continue;
    }
    if (part.type === "tool-input-delta") {
      const input = toolInputs.get(part.id);
      if (!input) {
        continue;
      }
      input.raw += part.delta;
      const now = Date.now();
      if (now - input.lastEmit < EMIT_INTERVAL_MS) {
        continue;
      }
      input.lastEmit = now;
      const path = partialJsonString(input.raw, "path");
      let detail: string | undefined = undefined;
      if (input.tool === "write_file") {
        detail = partialJsonString(input.raw, "content") ?? undefined;
      }
      if (input.tool === "edit_file") {
        detail = partialJsonString(input.raw, "new_string") ?? undefined;
      }
      if (input.tool === "run_sql") {
        detail = partialJsonString(input.raw, "sql") ?? undefined;
      }
      setTool(part.id, {
        tool: input.tool,
        title: runningTitle(input.tool, { path: path ?? "" }),
        detail,
      });
      continue;
    }
    if (part.type === "tool-call") {
      const input = (part.input ?? {}) as Record<string, unknown>;
      setTool(part.toolCallId, {
        tool: part.toolName,
        status: "running",
        title: runningTitle(part.toolName, input),
        detail: stepDetail(part.toolName, input),
      });
      continue;
    }
    if (part.type === "tool-result") {
      const input = (part.input ?? {}) as Record<string, unknown>;
      setTool(part.toolCallId, {
        tool: part.toolName,
        status: "done",
        title: doneTitle(part.toolName, input),
        output: stepOutput(part.toolName, part.output),
      });
      continue;
    }
    if (part.type === "tool-error") {
      let message = "Tool failed";
      if (part.error instanceof Error) {
        message = part.error.message;
      } else if (typeof part.error === "string") {
        message = part.error;
      }
      setTool(part.toolCallId, { tool: part.toolName, status: "error", output: clip(message) });
      continue;
    }
    if (part.type === "error") {
      if (part.error instanceof Error) {
        throw part.error;
      }
      throw new Error(String(part.error));
    }
  }

  let summary = run.steps
    .filter((step): step is AiTextStep => step.type === "text")
    .map((step) => step.text.trim())
    .filter(Boolean)
    .join("\n\n");
  const lastError = [...run.steps].reverse().find((step): step is AiToolStep => step.type === "tool" && step.status === "error");
  const finalSteps = await result.steps;
  if (keepsFailing({ steps: finalSteps as StepResult<ToolSet>[] }) && lastError) {
    const notice: AiTextStep = {
      id: "stopped-after-errors",
      type: "text",
      text: `I stopped because the same step kept failing: ${lastError.output ?? lastError.title}`,
    };
    upsertStep(run, notice);
    summary = [summary, notice.text].filter(Boolean).join("\n\n");
  }
  await billingQueue;
  if (!billing.free && tokensForUsage(totals) >= billing.balance) {
    const notice: AiTextStep = { id: "out-of-tokens", type: "text", text: `I stopped because your token balance ran out. ${OUT_OF_TOKENS}` };
    upsertStep(run, notice);
    summary = [summary, notice.text].filter(Boolean).join("\n\n");
  }
  if (!summary) {
    summary = "Done.";
  }
  await prisma.$transaction([
    prisma.aiMessage.create({ data: { appId, role: "assistant", content: summary, steps: run.steps } }),
    prisma.app.update({ where: { id: appId }, data: { aiStatus: "IDLE", aiError: null, aiSteps: [] } }),
  ]);
  run.emit({ type: "done", status: "IDLE", error: null });
};

export const generate = async (appId: string, billing: RunBilling, emit: (event: AiStreamEvent) => void) => {
  const run: AiRun = { steps: [], emit };
  try {
    await runGeneration(appId, billing, run);
  } catch (error) {
    console.error("AI generation failed", error);
    let message = "The AI could not finish this request. Try again.";
    if (error instanceof Error && error.message) {
      message = `The AI could not finish this request: ${error.message}`;
    }
    await prisma.app
      .update({ where: { id: appId }, data: { aiStatus: "FAILED", aiError: message, aiSteps: run.steps } })
      .catch(() => undefined);
    emit({ type: "done", status: "FAILED", error: message });
  }
};

export const resetStuckGenerations = () => {
  return prisma.app.updateMany({
    where: { aiStatus: "GENERATING" },
    data: { aiStatus: "FAILED", aiError: "Generation was interrupted by a server restart. Try again." },
  });
};
