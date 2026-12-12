import { z } from "zod";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import { AI_APP_RULES } from "./ai-agent.js";

type Fetcher = {
  request: (input: string, init?: RequestInit) => Response | Promise<Response>;
};

type CallOptions = {
  project?: string;
  json?: unknown;
  query?: Record<string, string | number | undefined>;
  form?: FormData;
};

export class ToolError extends Error {}

const segment = (value: string) => encodeURIComponent(value);

export const createApiClient = (api: Fetcher, token: string) => {
  const projectIds = new Map<string, string>();

  const call = async (method: string, route: string, options: CallOptions = {}): Promise<any> => {
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (options.project) {
      headers["x-project-id"] = await projectId(options.project);
    }
    let body: BodyInit | undefined;
    if (options.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.json);
    }
    if (options.form) {
      body = options.form;
    }
    let url = `/api${route}`;
    if (options.query) {
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(options.query)) {
        if (value !== undefined) {
          params.set(key, String(value));
        }
      }
      const search = params.toString();
      if (search) {
        url = `${url}?${search}`;
      }
    }

    const response = await api.request(url, { method, headers, body });
    const text = await response.text();
    let data: any = {};
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = { message: text };
      }
    }
    if (!response.ok) {
      let message = `Request failed with status ${response.status}`;
      if (typeof data.error === "string") {
        message = data.error;
      }
      throw new ToolError(message);
    }
    return data;
  };

  const projectId = async (ref: string) => {
    const cached = projectIds.get(ref);
    if (cached) {
      return cached;
    }
    const data = await call("GET", `/projects/${segment(ref)}`);
    projectIds.set(ref, data.project.id);
    return data.project.id as string;
  };

  return { call, projectId };
};

type ApiClient = ReturnType<typeof createApiClient>;

export type McpTool = {
  name: string;
  title: string;
  description: string;
  input: z.ZodRawShape;
  annotations: ToolAnnotations;
  run: (args: any, api: ApiClient) => Promise<unknown>;
};

const tool = <Shape extends z.ZodRawShape>(definition: {
  name: string;
  title: string;
  description: string;
  input: Shape;
  annotations: ToolAnnotations;
  run: (args: z.infer<z.ZodObject<Shape>>, api: ApiClient) => Promise<unknown>;
}) => definition as McpTool;

const READ: ToolAnnotations = { readOnlyHint: true, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const EXTERNAL: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

const project = z.string().min(1).describe("Project id or slug, from list_projects");
const app = z.string().min(1).describe("App id or slug, from list_apps");
const database = z.string().min(1).describe("Database id, from list_databases");
const bucket = z.string().min(1).describe("Bucket id, from list_buckets");
const plan = z.enum(["PRO", "ENTERPRISE"]).describe("Paid plan");

const tail = (text: string, chars: number) => {
  if (text.length <= chars) {
    return text;
  }
  return `[... ${text.length - chars} earlier characters omitted]\n${text.slice(-chars)}`;
};

const AI_APP_GUIDE = `You are editing a Reverhost AI app directly. Its files live on Reverhost and every write is applied to the running app within a second, so there is no deploy step and no local folder. Follow the rules below so the code matches the runtime.
Tool names in these rules map to MCP tools: read_file is read_ai_file, grep is search_ai_files, edit_file is edit_ai_file, write_file is write_ai_file, delete_file is delete_ai_file, install_packages is install_ai_packages, connect_database and connect_storage are connect_ai_service, create_database and create_storage are create_database and create_bucket, run_sql is run_sql with the connected database id (aiDatabaseId), read_logs is get_app_logs.
Never edit public/theme.css or files in public/uploads/. Files are edited only while the dashboard builder is not running; if a write returns a wait error, try again later.

${AI_APP_RULES}`;

const numbered = (content: string, offset: number, limit: number) => {
  const lines = content.split("\n");
  const slice = lines.slice(offset - 1, offset - 1 + limit);
  const body = slice.map((line, index) => `${offset + index}: ${line}`).join("\n");
  if (offset - 1 + limit < lines.length) {
    return `${body}\n\n(${lines.length} lines in total. Read more with offset ${offset + limit}.)`;
  }
  return body;
};

const appEnv = async (api: ApiClient, projectRef: string, appRef: string) => {
  const data = await api.call("GET", `/apps/${segment(appRef)}`, { project: projectRef });
  return { id: data.app.id as string, env: (data.app.env ?? {}) as Record<string, string> };
};

export const MCP_INSTRUCTIONS = `Reverhost hosts apps, Postgres databases and S3 storage buckets. These tools manage the account: create, read, update and delete projects, apps, settings, domains, databases, buckets, members and billing. Everything lives in projects: call list_projects first, then pass the project id or slug to project tools.
Deploying code and moving files is done with the rever CLI in the user's terminal, or from GitHub (connect_github_repo: every push to the chosen branch deploys), never by sending source through these tools. If you have a shell: check \`rever --version\` (install from https://reverhost.com/install.sh or install.ps1 if missing), make sure the user is signed in (\`rever login\`, which the user runs themselves), then run \`rever deploy --project <slug> --app <slug> --json\` in the project folder. To upload files to storage use an S3 client with the keys from list_files or create_bucket. Without a shell, tell the user the commands to run.
Apps build from a Dockerfile stored on the app (update_build_settings, starters in list_dockerfile_templates; a Dockerfile in the source is ignored) and must listen on PORT 3000. After changing env vars or build settings, redeploy_app rebuilds the last source (upload or GitHub commit), deploy_from_github builds the newest commit; get_deployment shows status and the build log. Plan limits (apps, databases, buckets, build minutes per month) are account wide; get_billing shows them.
AI builder apps (kind AI, list_ai_apps) are the one exception to the CLI rule: their files live on Reverhost, so you edit them directly with the *_ai_* tools and changes go live within a second. Call get_ai_app first: it returns the file list and the coding rules for these apps.
Tools marked destructive delete data or access: only call them when the user clearly asked for it.`;

export const MCP_TOOLS: McpTool[] = [
  tool({
    name: "get_account",
    title: "Get account",
    description: "The signed-in Reverhost user (id, name, email, role).",
    input: {},
    annotations: READ,
    run: (_args, api) => api.call("GET", "/auth/me"),
  }),
  tool({
    name: "update_account_name",
    title: "Update account name",
    description: "Change the display name of the signed-in user.",
    input: { name: z.string().min(2) },
    annotations: WRITE,
    run: ({ name }, api) => api.call("PUT", "/auth/me", { json: { name } }),
  }),

  tool({
    name: "list_projects",
    title: "List projects",
    description: "Every project the user owns or is a member of, with role and app ids.",
    input: {},
    annotations: READ,
    run: (_args, api) => api.call("GET", "/projects"),
  }),
  tool({
    name: "get_project",
    title: "Get project",
    description: "One project by id or slug.",
    input: { project },
    annotations: READ,
    run: ({ project }, api) => api.call("GET", `/projects/${segment(project)}`),
  }),
  tool({
    name: "create_project",
    title: "Create project",
    description: "Create a new project. Apps, databases and buckets are created inside a project.",
    input: { name: z.string().min(2).max(40) },
    annotations: WRITE,
    run: ({ name }, api) => api.call("POST", "/projects", { json: { name } }),
  }),
  tool({
    name: "rename_project",
    title: "Rename project",
    description: "Rename a project (owner only).",
    input: { project, name: z.string().min(2).max(40) },
    annotations: WRITE,
    run: async ({ project, name }, api) => api.call("PUT", `/projects/${segment(await api.projectId(project))}`, { json: { name } }),
  }),
  tool({
    name: "delete_project",
    title: "Delete project",
    description: "Permanently delete a project with every app, database, bucket and file in it (owner only). Cannot be undone.",
    input: { project },
    annotations: DESTRUCTIVE,
    run: async ({ project }, api) => api.call("DELETE", `/projects/${segment(await api.projectId(project))}`),
  }),

  tool({
    name: "list_apps",
    title: "List apps",
    description: "Apps in a project with status, URL and latest deployment, plus the account app limit.",
    input: { project },
    annotations: READ,
    run: ({ project }, api) => api.call("GET", "/apps", { project }),
  }),
  tool({
    name: "get_app",
    title: "Get app",
    description: "App details: status, URL, environment variables, Dockerfile, root directory, last 20 deployments, custom domains and the DNS target for them.",
    input: { project, app },
    annotations: READ,
    run: ({ project, app }, api) => api.call("GET", `/apps/${segment(app)}`, { project }),
  }),
  tool({
    name: "create_app",
    title: "Create app",
    description: "Create an app in a project. Its URL comes from the name. Then set a Dockerfile with update_build_settings and deploy the code with the rever CLI (`rever deploy`).",
    input: { project, name: z.string().min(2).max(40) },
    annotations: WRITE,
    run: ({ project, name }, api) => api.call("POST", "/apps", { project, json: { name } }),
  }),
  tool({
    name: "rename_app",
    title: "Rename app",
    description: "Change the display name of an app. The URL does not change.",
    input: { project, app, name: z.string().min(2).max(40) },
    annotations: WRITE,
    run: ({ project, app, name }, api) => api.call("PUT", `/apps/${segment(app)}`, { project, json: { name } }),
  }),
  tool({
    name: "delete_app",
    title: "Delete app",
    description: "Permanently delete an app, its container, images and domains. Cannot be undone.",
    input: { project, app },
    annotations: DESTRUCTIVE,
    run: ({ project, app }, api) => api.call("DELETE", `/apps/${segment(app)}`, { project }),
  }),
  tool({
    name: "start_app",
    title: "Start app",
    description: "Start a stopped or sleeping app.",
    input: { project, app },
    annotations: WRITE,
    run: ({ project, app }, api) => api.call("POST", `/apps/${segment(app)}/start`, { project }),
  }),
  tool({
    name: "stop_app",
    title: "Stop app",
    description: "Stop a running app. Data and settings are kept.",
    input: { project, app },
    annotations: WRITE,
    run: ({ project, app }, api) => api.call("POST", `/apps/${segment(app)}/stop`, { project }),
  }),
  tool({
    name: "get_app_logs",
    title: "Get runtime logs",
    description: "The latest runtime log lines of the app container.",
    input: { project, app, tail: z.number().int().min(1).max(2000).default(200).describe("Number of lines") },
    annotations: READ,
    run: ({ project, app, tail }, api) => api.call("GET", `/apps/${segment(app)}/logs`, { project, query: { tail } }),
  }),
  tool({
    name: "set_env_vars",
    title: "Set environment variables",
    description: "Add or update environment variables of an app. Other variables are kept. Redeploy to apply.",
    input: { project, app, vars: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string()).describe("KEY: value pairs") },
    annotations: WRITE,
    run: async ({ project, app, vars }, api) => {
      const current = await appEnv(api, project, app);
      return api.call("PUT", `/apps/${segment(current.id)}/env`, { project, json: { env: { ...current.env, ...vars } } });
    },
  }),
  tool({
    name: "unset_env_vars",
    title: "Remove environment variables",
    description: "Remove environment variables from an app. Redeploy to apply.",
    input: { project, app, keys: z.array(z.string()).min(1) },
    annotations: DESTRUCTIVE,
    run: async ({ project, app, keys }, api) => {
      const current = await appEnv(api, project, app);
      const env = Object.fromEntries(Object.entries(current.env).filter(([key]) => !keys.includes(key)));
      return api.call("PUT", `/apps/${segment(current.id)}/env`, { project, json: { env } });
    },
  }),
  tool({
    name: "list_dockerfile_templates",
    title: "List Dockerfile templates",
    description: "Starter Dockerfiles for common stacks (Node, Next.js, Python, Go, static sites and more).",
    input: {},
    annotations: READ,
    run: (_args, api) => api.call("GET", "/apps/dockerfile-templates"),
  }),
  tool({
    name: "update_build_settings",
    title: "Update build settings",
    description: "Set the app's Dockerfile and/or root directory (the folder of the source used as build context). The container must listen on PORT 3000. Redeploy to apply.",
    input: {
      project,
      app,
      dockerfile: z.string().optional().describe("Full Dockerfile text, max 20 KB"),
      rootDir: z.string().optional().describe("Relative folder like apps/web, empty string for the source root"),
    },
    annotations: WRITE,
    run: ({ project, app, dockerfile, rootDir }, api) => api.call("PUT", `/apps/${segment(app)}/build`, { project, json: { dockerfile, rootDir } }),
  }),
  tool({
    name: "redeploy_app",
    title: "Redeploy app",
    description: "Rebuild and restart the app from its latest source (a `rever deploy` upload or a GitHub commit), for example after changing env vars or the Dockerfile. To ship code changes, run `rever deploy` in the terminal instead.",
    input: { project, app },
    annotations: WRITE,
    run: ({ project, app }, api) => api.call("POST", `/apps/${segment(app)}/redeploy`, { project }),
  }),
  tool({
    name: "get_deployment",
    title: "Get deployment",
    description: "Deployment status (QUEUED, BUILDING, RUNNING, FAILED, SUPERSEDED, CANCELED), current step, queue position and the end of the build log.",
    input: {
      project,
      app,
      deployment: z.string().min(1).describe("Deployment id"),
      logChars: z.number().int().min(500).max(200_000).default(20_000).describe("How many characters from the end of the log to return"),
    },
    annotations: READ,
    run: async ({ project, app, deployment, logChars }, api) => {
      const data = await api.call("GET", `/apps/${segment(app)}/deployments/${segment(deployment)}`, { project });
      if (typeof data.deployment?.log === "string") {
        data.deployment.log = tail(data.deployment.log, logChars);
      }
      return data;
    },
  }),
  tool({
    name: "cancel_deployment",
    title: "Stop build",
    description: "Stop a queued or building deployment. The app keeps running its current version. Refused once the build is done and the app is starting.",
    input: {
      project,
      app,
      deployment: z.string().min(1).describe("Deployment id"),
    },
    annotations: WRITE,
    run: ({ project, app, deployment }, api) => api.call("POST", `/apps/${segment(app)}/deployments/${segment(deployment)}/cancel`, { project }),
  }),
  tool({
    name: "get_github",
    title: "Get GitHub connection",
    description: "GitHub accounts the user has linked (installationId, accountLogin) connectUrl (GitHub sign in, then the Reverhost GitHub App install page if it is not installed yet) and installUrl (add accounts or repositories). Give the user connectUrl when no account is linked; they open it in a browser.",
    input: {},
    annotations: READ,
    run: (_args, api) => api.call("GET", "/github", { query: { returnTo: "/apps" } }),
  }),
  tool({
    name: "list_github_repos",
    title: "List GitHub repositories",
    description: "Repositories the Reverhost GitHub App can access across the user's linked GitHub accounts, with default branch. Pass repo to list that repository's branches instead.",
    input: {
      repo: z.string().optional().describe("owner/name, to list its branches"),
    },
    annotations: READ,
    run: ({ repo }, api) => {
      if (repo) {
        return api.call("GET", "/github/branches", { query: { repo } });
      }
      return api.call("GET", "/github/repos");
    },
  }),
  tool({
    name: "connect_github_repo",
    title: "Connect GitHub repository",
    description: "Deploy an app from a GitHub repository branch (one repository per app). Connecting deploys the branch head right away; with autoDeploy every push to the branch deploys. The app still needs a Dockerfile (update_build_settings) and rootDir for monorepos.",
    input: {
      project,
      app,
      repo: z.string().min(3).describe("owner/name, from list_github_repos"),
      branch: z.string().min(1).describe("Usually the repository's default branch"),
      autoDeploy: z.boolean().default(true),
    },
    annotations: WRITE,
    run: ({ project, app, repo, branch, autoDeploy }, api) => {
      return api.call("PUT", `/apps/${segment(app)}/github`, { project, json: { repo, branch, autoDeploy } });
    },
  }),
  tool({
    name: "set_github_auto_deploy",
    title: "Set GitHub auto deploy",
    description: "Turn deploy on push on or off for an app connected to GitHub.",
    input: { project, app, autoDeploy: z.boolean() },
    annotations: WRITE,
    run: ({ project, app, autoDeploy }, api) => api.call("PATCH", `/apps/${segment(app)}/github`, { project, json: { autoDeploy } }),
  }),
  tool({
    name: "deploy_from_github",
    title: "Deploy from GitHub",
    description: "Build and deploy the latest commit of the connected branch.",
    input: { project, app },
    annotations: WRITE,
    run: ({ project, app }, api) => api.call("POST", `/apps/${segment(app)}/github/deploy`, { project }),
  }),
  tool({
    name: "disconnect_github_repo",
    title: "Disconnect GitHub repository",
    description: "Stop deploying the app from GitHub. Existing deployments stay.",
    input: { project, app },
    annotations: DESTRUCTIVE,
    run: ({ project, app }, api) => api.call("DELETE", `/apps/${segment(app)}/github`, { project }),
  }),

  tool({
    name: "add_domain",
    title: "Add custom domain",
    description: "Connect a custom domain to an app. Point a CNAME (or A record) to the dnsTarget from get_app, then call verify_domain.",
    input: { project, app, hostname: z.string().min(3).describe("Domain like www.example.com") },
    annotations: WRITE,
    run: ({ project, app, hostname }, api) => api.call("POST", `/apps/${segment(app)}/domains`, { project, json: { hostname } }),
  }),
  tool({
    name: "verify_domain",
    title: "Verify custom domain",
    description: "Check DNS for a custom domain and set up HTTPS once it points to Reverhost.",
    input: { project, app, domain: z.string().min(1).describe("Domain id, from get_app") },
    annotations: WRITE,
    run: ({ project, app, domain }, api) => api.call("POST", `/apps/${segment(app)}/domains/${segment(domain)}/verify`, { project }),
  }),
  tool({
    name: "remove_domain",
    title: "Remove custom domain",
    description: "Disconnect a custom domain from an app.",
    input: { project, app, domain: z.string().min(1).describe("Domain id, from get_app") },
    annotations: DESTRUCTIVE,
    run: ({ project, app, domain }, api) => api.call("DELETE", `/apps/${segment(app)}/domains/${segment(domain)}`, { project }),
  }),
  tool({
    name: "transfer_app",
    title: "Move app to another project",
    description: "Move an app to another project the user owns (owner only).",
    input: { project, app, targetProject: z.string().min(1).describe("Target project id or slug") },
    annotations: WRITE,
    run: async ({ project, app, targetProject }, api) => {
      const target = await api.projectId(targetProject);
      return api.call("POST", `/apps/${segment(app)}/transfer`, { project, json: { projectId: target } });
    },
  }),

  tool({
    name: "list_ai_apps",
    title: "List AI builder apps",
    description: "AI builder apps in a project. Their code is edited directly with the *_ai_* tools, no deploy needed.",
    input: { project },
    annotations: READ,
    run: ({ project }, api) => api.call("GET", "/ai-apps", { project }),
  }),
  tool({
    name: "get_ai_app",
    title: "Get AI builder app",
    description: "Call before editing an AI app. Returns its status, URL, preview URL, connected database and bucket ids, the file list with sizes, and the coding rules these apps must follow.",
    input: { project, app },
    annotations: READ,
    run: async ({ project, app }, api) => {
      const data = await api.call("GET", `/ai-apps/${segment(app)}`, { project });
      const { steps, aiSteps, ...summary } = data.app;
      return { app: summary, previewUrl: data.previewUrl, files: data.files, rules: AI_APP_GUIDE };
    },
  }),
  tool({
    name: "read_ai_file",
    title: "Read AI app file",
    description: "Read a text file of an AI app with line numbers (the numbers are not part of the file).",
    input: {
      project,
      app,
      path: z.string().min(1),
      offset: z.number().int().min(1).default(1).describe("First line to read"),
      limit: z.number().int().min(1).max(5000).default(2000).describe("Number of lines"),
    },
    annotations: READ,
    run: async ({ project, app, path, offset, limit }, api) => {
      const data = await api.call("GET", `/ai-apps/${segment(app)}/file`, { project, query: { path } });
      return numbered(data.content, offset, limit);
    },
  }),
  tool({
    name: "search_ai_files",
    title: "Search AI app files",
    description: "Search an AI app's files with a JavaScript regular expression. Returns path:line: text.",
    input: { project, app, pattern: z.string().min(1), include: z.string().optional().describe("Glob like *.js or public/**/*.html") },
    annotations: READ,
    run: async ({ project, app, pattern, include }, api) => {
      const data = await api.call("GET", `/ai-apps/${segment(app)}/grep`, { project, query: { pattern, include } });
      return data.matches || "No matches.";
    },
  }),
  tool({
    name: "edit_ai_file",
    title: "Edit AI app file",
    description: "Replace old_string with new_string in an AI app file. old_string must match exactly once (unless replace_all) without line number prefixes. Applied to the running app right away.",
    input: { project, app, path: z.string().min(1), old_string: z.string().min(1), new_string: z.string(), replace_all: z.boolean().default(false) },
    annotations: WRITE,
    run: ({ project, app, path, old_string, new_string, replace_all }, api) => {
      return api.call("POST", `/ai-apps/${segment(app)}/file/edit`, { project, json: { path, old_string, new_string, replace_all } });
    },
  }),
  tool({
    name: "write_ai_file",
    title: "Write AI app file",
    description: "Create a file or replace its whole content in an AI app. Prefer edit_ai_file for changes to existing files. Applied to the running app right away.",
    input: { project, app, path: z.string().min(1).max(300), content: z.string() },
    annotations: WRITE,
    run: ({ project, app, path, content }, api) => api.call("PUT", `/ai-apps/${segment(app)}/file`, { project, json: { path, content } }),
  }),
  tool({
    name: "delete_ai_file",
    title: "Delete AI app file",
    description: "Delete a file from an AI app.",
    input: { project, app, path: z.string().min(1) },
    annotations: DESTRUCTIVE,
    run: ({ project, app, path }, api) => api.call("DELETE", `/ai-apps/${segment(app)}/file`, { project, query: { path } }),
  }),
  tool({
    name: "install_ai_packages",
    title: "Install npm packages in AI app",
    description: "npm install packages into an AI app, record them in package.json and restart it. Never add dependencies to package.json by hand.",
    input: { project, app, packages: z.array(z.string().min(1)).min(1).max(20).describe("Like stripe or nanoid@5") },
    annotations: WRITE,
    run: ({ project, app, packages }, api) => api.call("POST", `/ai-apps/${segment(app)}/packages`, { project, json: { packages } }),
  }),
  tool({
    name: "connect_ai_service",
    title: "Connect database or bucket to AI app",
    description: "Connect one of the project's databases or buckets to an AI app by name, replacing the one connected before. The app restarts with DATABASE_URL or the S3_* variables set; code reads them from process.env.",
    input: { project, app, service: z.enum(["database", "storage"]), name: z.string().min(1).describe("Name from list_databases or list_buckets") },
    annotations: WRITE,
    run: ({ project, app, service, name }, api) => api.call("POST", `/ai-apps/${segment(app)}/connect`, { project, json: { service, name } }),
  }),

  tool({
    name: "list_databases",
    title: "List databases",
    description: "Postgres databases in a project with size, plus the account limit and size limit.",
    input: { project },
    annotations: READ,
    run: ({ project }, api) => api.call("GET", "/databases", { project }),
  }),
  tool({
    name: "create_database",
    title: "Create database",
    description: "Create a Postgres database in a project. Name: lowercase letters, numbers and dashes.",
    input: { project, name: z.string().min(3).max(40) },
    annotations: WRITE,
    run: ({ project, name }, api) => api.call("POST", "/databases", { project, json: { name } }),
  }),
  tool({
    name: "get_database",
    title: "Get database",
    description: "Database details: size, tables and connection strings (pooled, direct for migrations, shadow).",
    input: { project, database },
    annotations: READ,
    run: ({ project, database }, api) => api.call("GET", `/databases/${segment(database)}`, { project }),
  }),
  tool({
    name: "run_sql",
    title: "Run SQL",
    description: "Run SQL against a database and return the result rows. Can change data and schema.",
    input: { project, database, sql: z.string().min(1).max(100_000) },
    annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    run: ({ project, database, sql }, api) => api.call("POST", `/databases/${segment(database)}/query`, { project, json: { sql } }),
  }),
  tool({
    name: "read_table_rows",
    title: "Read table rows",
    description: "One page of rows from a table.",
    input: { project, database, table: z.string().min(1), page: z.number().int().min(1).default(1) },
    annotations: READ,
    run: ({ project, database, table, page }, api) => api.call("GET", `/databases/${segment(database)}/tables/${segment(table)}/rows`, { project, query: { page } }),
  }),
  tool({
    name: "update_table_cell",
    title: "Update table cell",
    description: "Set one cell. key identifies the row by its primary key columns (values as strings).",
    input: {
      project,
      database,
      table: z.string().min(1),
      key: z.record(z.string(), z.string().nullable()).describe("Primary key column: value"),
      column: z.string().min(1),
      value: z.string().nullable(),
    },
    annotations: WRITE,
    run: ({ project, database, table, key, column, value }, api) => {
      return api.call("PATCH", `/databases/${segment(database)}/tables/${segment(table)}/rows`, { project, json: { key, column, value } });
    },
  }),
  tool({
    name: "clear_table",
    title: "Clear or drop table",
    description: "truncate deletes every row, drop deletes the table. Cannot be undone.",
    input: { project, database, table: z.string().min(1), mode: z.enum(["truncate", "drop"]) },
    annotations: DESTRUCTIVE,
    run: ({ project, database, table, mode }, api) => api.call("POST", `/databases/${segment(database)}/tables/${segment(table)}/clear`, { project, json: { mode } }),
  }),
  tool({
    name: "reset_database_password",
    title: "Reset database password",
    description: "Generate a new database password. Apps using the old connection string stop connecting until updated.",
    input: { project, database },
    annotations: DESTRUCTIVE,
    run: ({ project, database }, api) => api.call("POST", `/databases/${segment(database)}/reset-password`, { project }),
  }),
  tool({
    name: "delete_database",
    title: "Delete database",
    description: "Permanently delete a database and all its data. Cannot be undone.",
    input: { project, database },
    annotations: DESTRUCTIVE,
    run: ({ project, database }, api) => api.call("DELETE", `/databases/${segment(database)}`, { project }),
  }),

  tool({
    name: "list_buckets",
    title: "List storage buckets",
    description: "S3 buckets in a project with size, whether each is public and, for public ones, the base URL, plus the account limit.",
    input: { project },
    annotations: READ,
    run: ({ project }, api) => api.call("GET", "/storage/buckets", { project }),
  }),
  tool({
    name: "create_bucket",
    title: "Create storage bucket",
    description: "Create a private S3 bucket (files readable only with its keys; set_bucket_visibility makes it public). Returns its S3 endpoint and access keys. Name: lowercase letters, numbers and dashes.",
    input: { project, name: z.string().min(3).max(40) },
    annotations: WRITE,
    run: ({ project, name }, api) => api.call("POST", "/storage/buckets", { project, json: { name } }),
  }),
  tool({
    name: "list_files",
    title: "List bucket files",
    description: "Files in a bucket, optionally under a prefix, plus the bucket's S3 credentials. Each file has a url: permanent for public buckets, a link that expires in 1 hour for private ones.",
    input: { project, bucket, prefix: z.string().optional() },
    annotations: READ,
    run: ({ project, bucket, prefix }, api) => api.call("GET", `/storage/buckets/${segment(bucket)}/objects`, { project, query: { prefix } }),
  }),
  tool({
    name: "delete_file",
    title: "Delete file",
    description: "Delete one file from a bucket.",
    input: { project, bucket, key: z.string().min(1) },
    annotations: DESTRUCTIVE,
    run: ({ project, bucket, key }, api) => api.call("DELETE", `/storage/buckets/${segment(bucket)}/objects`, { project, query: { key } }),
  }),
  tool({
    name: "rotate_bucket_keys",
    title: "Rotate bucket keys",
    description: "Replace the bucket's S3 access keys. Apps using the old keys stop working until updated.",
    input: { project, bucket },
    annotations: DESTRUCTIVE,
    run: ({ project, bucket }, api) => api.call("POST", `/storage/buckets/${segment(bucket)}/rotate-keys`, { project }),
  }),
  tool({
    name: "set_bucket_visibility",
    title: "Set bucket visibility",
    description: "Make a bucket public (anyone with a file URL can read every file) or private (only its S3 keys can read). Only when the user asked for it. AI apps using it restart.",
    input: { project, bucket, public: z.boolean() },
    annotations: DESTRUCTIVE,
    run: (input, api) => api.call("PATCH", `/storage/buckets/${segment(input.bucket)}`, { project: input.project, json: { public: input.public } }),
  }),
  tool({
    name: "delete_bucket",
    title: "Delete bucket",
    description: "Permanently delete a bucket and every file in it. Cannot be undone.",
    input: { project, bucket },
    annotations: DESTRUCTIVE,
    run: ({ project, bucket }, api) => api.call("DELETE", `/storage/buckets/${segment(bucket)}`, { project }),
  }),

  tool({
    name: "list_members",
    title: "List members",
    description: "Owner, members and pending invites of a project.",
    input: { project },
    annotations: READ,
    run: ({ project }, api) => api.call("GET", "/members", { project }),
  }),
  tool({
    name: "invite_member",
    title: "Invite member",
    description: "Email an invite to join the project (owner only). Invites last 7 days.",
    input: { project, email: z.email() },
    annotations: EXTERNAL,
    run: ({ project, email }, api) => api.call("POST", "/members/invites", { project, json: { email } }),
  }),
  tool({
    name: "revoke_invite",
    title: "Revoke invite",
    description: "Cancel a pending invite (owner only).",
    input: { project, invite: z.string().min(1).describe("Invite id, from list_members") },
    annotations: DESTRUCTIVE,
    run: ({ project, invite }, api) => api.call("DELETE", `/members/invites/${segment(invite)}`, { project }),
  }),
  tool({
    name: "remove_member",
    title: "Remove member",
    description: "Remove a member from the project (owner only).",
    input: { project, user: z.string().min(1).describe("User id, from list_members") },
    annotations: DESTRUCTIVE,
    run: ({ project, user }, api) => api.call("DELETE", `/members/${segment(user)}`, { project }),
  }),
  tool({
    name: "leave_project",
    title: "Leave project",
    description: "Leave a project the user is a member of.",
    input: { project },
    annotations: DESTRUCTIVE,
    run: async ({ project }, api) => {
      const me = await api.call("GET", "/auth/me");
      return api.call("DELETE", `/members/${segment(me.user.id)}`, { project });
    },
  }),
  tool({
    name: "accept_invite",
    title: "Accept invite",
    description: "Join a project with the token from an invite link (https://app.../invite/<token>).",
    input: { token: z.string().min(1) },
    annotations: WRITE,
    run: ({ token }, api) => api.call("POST", `/invites/${segment(token)}/accept`),
  }),

  tool({
    name: "get_billing",
    title: "Get billing",
    description: "Current plan, all plans with their limits, subscription state and usage per project.",
    input: {},
    annotations: READ,
    run: (_args, api) => api.call("GET", "/billing"),
  }),
  tool({
    name: "subscribe",
    title: "Start subscription checkout",
    description: "Get a checkout link for a paid plan when the user has no active subscription. Give the link to the user to pay.",
    input: { plan },
    annotations: EXTERNAL,
    run: ({ plan }, api) => api.call("POST", "/billing/checkout", { json: { plan } }),
  }),
  tool({
    name: "change_plan",
    title: "Change plan",
    description: "Switch an active subscription to another paid plan. Charges or credits the prorated difference right away.",
    input: { plan },
    annotations: EXTERNAL,
    run: ({ plan }, api) => api.call("POST", "/billing/change", { json: { plan } }),
  }),
  tool({
    name: "cancel_subscription",
    title: "Cancel subscription",
    description: "Cancel the subscription at the end of the billing period. The account then falls back to the Free plan limits.",
    input: {},
    annotations: { ...EXTERNAL, destructiveHint: true },
    run: (_args, api) => api.call("POST", "/billing/cancel"),
  }),
  tool({
    name: "resume_subscription",
    title: "Resume subscription",
    description: "Undo a scheduled cancellation.",
    input: {},
    annotations: EXTERNAL,
    run: (_args, api) => api.call("POST", "/billing/resume"),
  }),
  tool({
    name: "billing_portal",
    title: "Billing portal link",
    description: "A link where the user can update the payment method and see invoices.",
    input: {},
    annotations: READ,
    run: (_args, api) => api.call("GET", "/billing/portal"),
  }),
  tool({
    name: "get_ai_tokens",
    title: "Get AI token balance",
    description: "AI builder token balance and the allowed purchase range.",
    input: {},
    annotations: READ,
    run: (_args, api) => api.call("GET", "/tokens"),
  }),
  tool({
    name: "buy_ai_tokens",
    title: "Buy AI tokens",
    description: "Get a checkout link to buy AI builder tokens. Give the link to the user to pay.",
    input: { tokens: z.number().int().min(1) },
    annotations: EXTERNAL,
    run: ({ tokens }, api) => api.call("POST", "/tokens/checkout", { json: { tokens } }),
  }),
];
