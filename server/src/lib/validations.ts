import { z } from "zod";
import { env } from "./env.js";
import { LIMITS } from "./limits.js";
import { ARTIFACT_HOST } from "./gcp.js";

const resourceName = z
  .string()
  .min(3, "Name must be at least 3 characters")
  .max(40, "Name must be at most 40 characters")
  .regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, "Use lowercase letters, numbers and single dashes");

export const registerSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
  email: z.email("Invalid email address"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

export const loginSchema = z.object({
  email: z.email("Invalid email address"),
  password: z.string().min(1, "Password is required"),
});

export const verifyEmailSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from your email"),
});

export const forgotPasswordSchema = z.object({
  email: z.email("Invalid email address"),
});

export const resetPasswordSchema = z.object({
  token: z.string().min(1, "Token is required"),
  password: z.string().min(6, "Password must be at least 6 characters"),
});

export const updateProfileSchema = z.object({
  name: z.string().min(2, "Name must be at least 2 characters"),
});

export const planChoiceSchema = z.object({
  plan: z.enum(["PRO", "ENTERPRISE"]),
});

export const createBucketSchema = z.object({
  name: resourceName,
});

export const bucketVisibilitySchema = z.object({
  public: z.boolean(),
});

export const listObjectsSchema = z.object({
  prefix: z.string().optional(),
});

export const objectKeySchema = z.object({
  key: z.string().min(1, "Object key is required"),
});

export const createDatabaseSchema = z.object({
  name: resourceName,
});

export const runQuerySchema = z.object({
  sql: z.string().min(1, "SQL is required").max(100_000, "SQL too long"),
});

const RESERVED_APP_NAMES = [
  "api", "app", "www", "storage", "admin", "dashboard", "mail", "email", "smtp", "docs", "blog", "status",
  "help", "support", "cdn", "static", "assets", "auth", "login", "console", "caddy", "minio", "db", "root", "registry",
];

const adminPage = z.coerce.number().int().min(1).default(1);
const adminSearch = z.string().trim().max(100).default("");

export const adminBulkBlockSchema = z.object({
  emails: z.array(z.string().trim().toLowerCase().email("Invalid email address")).min(1, "Add at least one email").max(500, "At most 500 emails at once"),
});

export const adminUsersQuerySchema = z.object({
  page: adminPage,
  search: adminSearch,
  plan: z.enum(["all", "free", "pro", "enterprise"]).default("all"),
  state: z.enum(["all", "verified", "unverified", "blocked", "admin"]).default("all"),
  sort: z.enum(["newest", "oldest", "active", "projects"]).default("newest"),
});

export const adminProjectsQuerySchema = z.object({
  page: adminPage,
  search: adminSearch,
  state: z.enum(["all", "running", "stopped", "suspended"]).default("all"),
  sort: z.enum(["newest", "oldest", "updated", "name"]).default("newest"),
});

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a YYYY-MM-DD date");

const customRange = {
  from: isoDate.optional(),
  to: isoDate.optional(),
};

const checkCustomRange = (value: { from?: string; to?: string }, context: z.RefinementCtx) => {
  if (!value.from && !value.to) {
    return;
  }
  if (!value.from || !value.to) {
    context.addIssue({ code: "custom", message: "Pick both a start and an end date" });
    return;
  }
  if (value.from > value.to) {
    context.addIssue({ code: "custom", message: "The start date must be before the end date" });
    return;
  }
  const span = (Date.parse(value.to) - Date.parse(value.from)) / 86_400_000;
  if (span > 366) {
    context.addIssue({ code: "custom", message: "Pick a range of at most one year" });
  }
};

const rangeFields = z.object({
  days: z.coerce.number().int().min(1).max(365).default(30),
  ...customRange,
});

export const adminRangeQuerySchema = rangeFields.superRefine(checkCustomRange);

export const adminPagedRangeQuerySchema = rangeFields.extend({ page: adminPage }).superRefine(checkCustomRange);

export const adminResourcesQuerySchema = z
  .object({
    range: z.enum(["24h", "7d", "30d"]).default("24h"),
    ...customRange,
  })
  .superRefine(checkCustomRange);

export const adminAuditQuerySchema = z.object({
  page: adminPage,
  search: adminSearch,
  action: z.string().trim().max(40).default(""),
});

export const tableRowsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
});

export const updateCellSchema = z.object({
  key: z.record(z.string(), z.string().nullable()),
  column: z.string().min(1, "Column is required"),
  value: z.string().nullable(),
});

export const addDomainSchema = z.object({
  hostname: z
    .string()
    .trim()
    .toLowerCase()
    .max(253, "Domain is too long")
    .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, "Enter a domain like www.example.com"),
});

export const createAppSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters").max(40, "Name must be at most 40 characters"),
});

export const updateProjectSchema = createAppSchema;

export const transferAppSchema = z.object({
  projectId: z.string().trim().min(1, "Choose a project"),
});

export const isReservedAppName = (name: string) => RESERVED_APP_NAMES.includes(name);

export const updateEnvSchema = z.object({
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, "Invalid env var name"), z.string()),
});

const DOCKERFILE_MAX_BYTES = 20 * 1024;

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const dockerfileSchema = z
  .string()
  .refine((value) => Buffer.byteLength(value) <= DOCKERFILE_MAX_BYTES, "Dockerfile must be at most 20 KB")
  .transform((value) => value.replace(/\r\n/g, "\n").trim())
  .refine((value) => !value || /^\s*FROM\s+\S+/im.test(value), "Dockerfile needs a FROM instruction")
  .refine((value) => !/^\s*#\s*syntax\s*=/im.test(value), "Custom BuildKit frontends (# syntax=) are not allowed")
  .refine((value) => !new RegExp(escapeRegExp(`${ARTIFACT_HOST}/${env.gcp.projectId}`), "i").test(value), "Dockerfile cannot reference the platform registry")
  .transform((value) => value || null);

export const updateBuildSchema = z.object({
  rootDir: z
    .string()
    .trim()
    .transform((value) => value.replace(/^(\.\/|\/)+/, "").replace(/\/+$/, ""))
    .refine(
      (value) => !value || (/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*$/.test(value) && !value.split("/").some((part) => part === "." || part === "..")),
      "Use a relative path like apps/web",
    )
    .transform((value) => value || null),
  dockerfile: dockerfileSchema,
}).partial();

const githubRepoName = z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, "Use owner/name, like acme/web");

export const connectGithubSchema = z.object({
  repo: githubRepoName,
  branch: z.string().trim().min(1, "Choose a branch").max(255).refine((value) => !/[\s~^:?*\[\\]|\.\.|^\/|\/$/.test(value), "Branch name is not valid"),
  autoDeploy: z.boolean().default(true),
});

export const githubAutoDeploySchema = z.object({
  autoDeploy: z.boolean(),
});

export const githubBranchesSchema = z.object({
  repo: githubRepoName,
});

export const githubReturnSchema = z.object({
  returnTo: z.string().regex(/^\/(?!\/)[^\s]*$/, "returnTo must be a dashboard path").max(500).default("/apps"),
});

export const paginationSchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const logsQuerySchema = z.object({
  tail: z.coerce.number().int().min(1).max(2000).default(200),
});

export const inviteMemberSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("Invalid email address")),
});

export const createAiAppSchema = createAppSchema;

export const aiElementSchema = z.object({
  tag: z.string().max(40),
  selector: z.string().max(400),
  text: z.string().max(400),
  html: z.string().max(1000),
  page: z.string().max(300),
});

export type AiElement = z.infer<typeof aiElementSchema>;

export const aiPromptSchema = z.object({
  prompt: z.string().trim().min(1, "Describe what to build").max(8000, "Prompt is too long"),
  elements: z.array(aiElementSchema).max(5, "Select at most 5 elements").default([]),
  attachments: z
    .array(z.string().regex(/^public\/uploads\/[a-z0-9._-]+$/, "Invalid attachment"))
    .max(LIMITS.aiAttachments, `Attach at most ${LIMITS.aiAttachments} images`)
    .default([]),
});

export const aiFileQuerySchema = z.object({ path: z.string().min(1) });

export const aiWriteFileSchema = z.object({
  path: z.string().trim().min(1, "File path is required").max(300),
  content: z.string(),
});

export const aiEditFileSchema = z.object({
  path: z.string().trim().min(1, "File path is required").max(300),
  old_string: z.string(),
  new_string: z.string(),
  replace_all: z.boolean().default(false),
});

export const aiGrepQuerySchema = z.object({
  pattern: z.string().min(1, "Pattern is required").max(500),
  include: z.string().max(200).optional(),
});

export const aiPackagesSchema = z.object({
  packages: z.array(z.string().trim().min(1)).min(1, "Name at least one package").max(20, "Install at most 20 packages at once"),
});

export const aiConnectSchema = z.object({
  service: z.enum(["database", "storage"]),
  name: z.string().trim().min(1, "Name is required"),
});

export const aiRespondSchema = z.object({
  stepId: z.string().min(1),
  answers: z.record(z.string(), z.string().trim().max(500)).optional(),
  approve: z.literal(true).optional(),
  theme: z.string().optional(),
});

export const clearTableSchema = z.object({
  mode: z.enum(["truncate", "drop"], "Choose truncate or drop"),
});

export const supportMessageSchema = z.object({
  content: z.string().trim().min(1, "Write a message").max(4000, "Keep messages under 4000 characters"),
});

export const adminSupportQuerySchema = z.object({
  filter: z.enum(["open", "waiting", "closed", "all"]).default("open"),
});

export const adminSupportModeSchema = z.object({
  mode: z.enum(["AI", "HUMAN"]),
});
