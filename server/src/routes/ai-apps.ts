import { Hono } from "hono";
import { zipSync } from "fflate";
import { streamSSE } from "hono/streaming";
import { liveSession, subscribeLive, type AiLiveEvent, type AiStep } from "../lib/ai-live.js";
import { externalRun, flushExternal, trackExternal } from "../lib/ai-external.js";
import { prisma } from "../lib/prisma.js";
import { LIMITS } from "../lib/limits.js";
import { SUSPENDED_ERROR, appLimitMessage, ownedAppsWhere, projectEntitlement } from "../lib/billing.js";
import { validate } from "../lib/validator.js";
import { aiConnectSchema, aiEditFileSchema, aiFileQuerySchema, aiGrepQuerySchema, aiPackagesSchema, aiPromptSchema, aiWriteFileSchema, aiRespondSchema, createAiAppSchema, type AiElement } from "../lib/validations.js";
import { AI_THEMES, findTheme, themeCss } from "../lib/ai-themes.js";
import { projectAppsWhere, resourceSlug, withAppUrl } from "../lib/project-apps.js";
import { env } from "../lib/env.js";
import { AiFileError, aiPreviewUrl, connectBucket, connectDatabase, deleteAiFile, generateAuthSecret, installAiPackages, isAiAssetPath, listAiFiles, readAiAsset, readAiFile, readAllAiFileBytes, saveAiAsset, startAiApp, writeAiFile } from "../lib/ai-apps.js";
import { createWorkspace, replaceInContent } from "../lib/ai-workspace.js";
import { starterFiles } from "../lib/ai-template.js";
import { startGeneration } from "../lib/ai-agent.js";
import { wakeApp } from "../lib/sleep.js";
import { MIN_TOKENS_TO_BUILD, OUT_OF_TOKENS, billingForRun } from "../lib/tokens.js";
import { requireUser } from "../middleware/require-user.js";
import { requireProject } from "../middleware/require-project.js";
import type { UserEnv } from "../lib/types.js";

const aiAppSummary = {
  id: true,
  name: true,
  appName: true,
  slug: true,
  parentProjectId: true,
  status: true,
  aiStatus: true,
  aiProgress: true,
  aiError: true,
  aiSteps: true,
  aiDatabaseId: true,
  aiBucketId: true,
  createdAt: true,
  updatedAt: true,
} as const;

const findAiApp = (projectId: string, idOrSlug: string) => prisma.app.findFirst({
  where: { kind: "AI", AND: [projectAppsWhere(projectId), { OR: [{ id: idOrSlug }, { slug: idOrSlug }] }] },
});

const GENERATING_ERROR = "Wait for the AI to finish before editing files";

const isMissingFile = (error: unknown) => (error as { code?: string }).code === "NoSuchKey";

export const aiAppRoutes = new Hono<UserEnv>()
  .use(requireUser)
  .use(requireProject)
  .get("/", async (c) => {
    const apps = await prisma.app.findMany({
      where: { kind: "AI", ...projectAppsWhere(c.get("projectId")) },
      select: aiAppSummary,
      orderBy: { createdAt: "desc" },
    });
    return c.json({ apps: apps.map(withAppUrl), domain: env.appsDomain });
  })
  .post("/", validate("json", createAiAppSchema), async (c) => {
    const { name } = c.req.valid("json");

    const projectId = c.get("projectId");
    const userId = c.get("user").id;
    const entitlement = await projectEntitlement(projectId);
    const app = await prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM apps WHERE id = ${projectId} FOR UPDATE`;
      const project = await tx.app.findUnique({ where: { id: projectId } });
      if (!project || project.deleting) {
        return null;
      }
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${project.userId} FOR UPDATE`;
      const count = await tx.app.count({ where: ownedAppsWhere(project.userId) });
      if (count >= entitlement.limits.apps) {
        return null;
      }
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR UPDATE`;
      const account = await tx.user.findUniqueOrThrow({ where: { id: userId }, select: { freeAiAppUsed: true, tokenBalance: true } });
      if (!account.freeAiAppUsed) {
        await tx.user.update({ where: { id: userId }, data: { freeAiAppUsed: true } });
      } else if (account.tokenBalance < MIN_TOKENS_TO_BUILD) {
        return "tokens" as const;
      }
      return tx.app.create({
        data: {
          userId: project.userId,
          parentProjectId: projectId,
          name,
          appName: name,
          slug: resourceSlug(name),
          kind: "AI",
          aiAuthSecret: generateAuthSecret(),
        },
      });
    });
    if (app === "tokens") {
      return c.json({ error: "Your free AI app is used. Buy AI tokens on the AI Tokens page to create more AI apps." }, 402);
    }
    if (!app) {
      return c.json({ error: appLimitMessage(entitlement.plan) }, 400);
    }

    for (const file of starterFiles()) {
      await writeAiFile(app, file.path, file.content);
    }
    try {
      await startAiApp(app);
    } catch (error) {
      console.error("Failed to start AI app container", error);
      await prisma.app.update({ where: { id: app.id }, data: { status: "FAILED" } });
    }
    const created = await prisma.app.findUniqueOrThrow({ where: { id: app.id }, select: aiAppSummary });
    return c.json({ app: withAppUrl(created) }, 201);
  })
  .get("/:id", async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    await wakeApp(app).catch((error) => console.error("Failed to wake AI app", error));
    const [messages, files] = await Promise.all([
      prisma.aiMessage.findMany({
        where: { appId: app.id },
        select: { id: true, role: true, content: true, steps: true, elements: true, attachments: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
      listAiFiles(app.id),
    ]);
    const summary = await prisma.app.findUniqueOrThrow({ where: { id: app.id }, select: aiAppSummary });
    return c.json({
      app: { ...withAppUrl(summary), steps: summary.aiSteps as AiStep[] },
      previewUrl: await aiPreviewUrl(app),
      themes: AI_THEMES,
      messages: messages.map((message) => ({ ...message, steps: message.steps as AiStep[], elements: message.elements as AiElement[], attachments: message.attachments as string[] })),
      files,
    });
  })
  .get("/:id/file", validate("query", aiFileQuerySchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (isAiAssetPath(c.req.valid("query").path)) {
      return c.json({ error: "Uploaded images cannot be opened as text" }, 400);
    }
    const filePath = c.req.valid("query").path;
    const step = trackExternal(app.id, c.get("user"), "read_file", `Reading ${filePath}`);
    try {
      const content = await readAiFile(app.id, filePath);
      step.done(`Read ${filePath}`);
      return c.json({ path: filePath, content });
    } catch (error) {
      if (error instanceof AiFileError) {
        step.fail(error.message);
        return c.json({ error: error.message }, 400);
      }
      if (isMissingFile(error)) {
        step.fail("File not found");
        return c.json({ error: "File not found" }, 404);
      }
      step.fail("Something went wrong");
      throw error;
    }
  })
  .put("/:id/file", validate("json", aiWriteFileSchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (app.aiStatus === "GENERATING") {
      return c.json({ error: GENERATING_ERROR }, 409);
    }
    const { path, content } = c.req.valid("json");
    const step = trackExternal(app.id, c.get("user"), "write_file", `Writing ${path}`, content);
    try {
      const saved = await writeAiFile(app, path, content);
      step.done(`Wrote ${saved}`);
      return c.json({ path: saved });
    } catch (error) {
      if (error instanceof AiFileError) {
        step.fail(error.message);
        return c.json({ error: error.message }, 400);
      }
      step.fail("Something went wrong");
      throw error;
    }
  })
  .post("/:id/file/edit", validate("json", aiEditFileSchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (app.aiStatus === "GENERATING") {
      return c.json({ error: GENERATING_ERROR }, 409);
    }
    const { path, old_string, new_string, replace_all } = c.req.valid("json");
    const step = trackExternal(app.id, c.get("user"), "edit_file", `Editing ${path}`, new_string);
    try {
      const content = replaceInContent(await readAiFile(app.id, path), old_string, new_string, replace_all);
      const saved = await writeAiFile(app, path, content);
      step.done(`Edited ${saved}`);
      return c.json({ path: saved });
    } catch (error) {
      if (error instanceof AiFileError) {
        step.fail(error.message);
        return c.json({ error: error.message }, 400);
      }
      if (isMissingFile(error)) {
        step.fail("File not found");
        return c.json({ error: "File not found" }, 404);
      }
      step.fail("Something went wrong");
      throw error;
    }
  })
  .delete("/:id/file", validate("query", aiFileQuerySchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (app.aiStatus === "GENERATING") {
      return c.json({ error: GENERATING_ERROR }, 409);
    }
    const filePath = c.req.valid("query").path;
    const step = trackExternal(app.id, c.get("user"), "delete_file", `Deleting ${filePath}`);
    try {
      const removed = await deleteAiFile(app, filePath);
      step.done(`Deleted ${removed}`);
      return c.json({ path: removed });
    } catch (error) {
      if (error instanceof AiFileError) {
        step.fail(error.message);
        return c.json({ error: error.message }, 400);
      }
      step.fail("Something went wrong");
      throw error;
    }
  })
  .get("/:id/grep", validate("query", aiGrepQuerySchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    const { pattern, include } = c.req.valid("query");
    const step = trackExternal(app.id, c.get("user"), "grep", `Searching for ${pattern}`);
    try {
      const matches = await createWorkspace(app).grep(pattern, include);
      step.done(`Searched for ${pattern}`);
      return c.json({ matches });
    } catch (error) {
      if (error instanceof AiFileError) {
        step.fail(error.message);
        return c.json({ error: error.message }, 400);
      }
      step.fail("Something went wrong");
      throw error;
    }
  })
  .post("/:id/packages", validate("json", aiPackagesSchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (app.aiStatus === "GENERATING") {
      return c.json({ error: GENERATING_ERROR }, 409);
    }
    if (app.suspended) {
      return c.json({ error: SUSPENDED_ERROR }, 402);
    }
    const packages = c.req.valid("json").packages;
    const step = trackExternal(app.id, c.get("user"), "install_packages", `Installing ${packages.join(", ")}`);
    try {
      const result = await installAiPackages(app, packages);
      if (!result.ok) {
        step.fail(result.output);
        return c.json({ error: `npm install failed:\n${result.output}` }, 400);
      }
      step.done(`Installed ${packages.join(", ")}`, result.output);
      return c.json({ output: result.output });
    } catch (error) {
      if (error instanceof AiFileError) {
        step.fail(error.message);
        return c.json({ error: error.message }, 400);
      }
      step.fail("Something went wrong");
      throw error;
    }
  })
  .post("/:id/connect", validate("json", aiConnectSchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (app.aiStatus === "GENERATING") {
      return c.json({ error: GENERATING_ERROR }, 409);
    }
    if (app.suspended) {
      return c.json({ error: SUSPENDED_ERROR }, 402);
    }
    const { service, name } = c.req.valid("json");
    if (service === "database") {
      const step = trackExternal(app.id, c.get("user"), "connect_database", `Connecting the database ${name}`);
      const database = await connectDatabase(app, name).catch((error) => {
        step.fail("Something went wrong");
        throw error;
      });
      if (!database) {
        step.fail(`The project has no database named ${name}`);
        return c.json({ error: `The project has no database named ${name}` }, 404);
      }
      step.done(`Connected the database ${name}`);
      return c.json({ message: `Database ${name} connected. The app restarted with DATABASE_URL set.` });
    }
    const step = trackExternal(app.id, c.get("user"), "connect_storage", `Connecting the storage ${name}`);
    const bucket = await connectBucket(app, name).catch((error) => {
      step.fail("Something went wrong");
      throw error;
    });
    if (!bucket) {
      step.fail(`The project has no bucket named ${name}`);
      return c.json({ error: `The project has no bucket named ${name}` }, 404);
    }
    step.done(`Connected the storage ${name}`);
    return c.json({ message: `Bucket ${name} connected. The app restarted with the S3_* variables set.` });
  })
  .post("/:id/assets", async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      return c.json({ error: "File is required" }, 400);
    }
    try {
      const asset = await saveAiAsset(app, file);
      return c.json({ asset }, 201);
    } catch (error) {
      if (error instanceof AiFileError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  })
  .get("/:id/asset", validate("query", aiFileQuerySchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    try {
      const asset = await readAiAsset(app.id, c.req.valid("query").path);
      return c.body(new Uint8Array(asset.content), 200, {
        "Content-Type": asset.contentType,
        "Cache-Control": "private, max-age=300",
        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
        "X-Content-Type-Options": "nosniff",
      });
    } catch (error) {
      if (error instanceof AiFileError) {
        return c.json({ error: error.message }, 400);
      }
      if ((error as { code?: string }).code === "NoSuchKey") {
        return c.json({ error: "File not found" }, 404);
      }
      throw error;
    }
  })
  .get("/:id/export", async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    const files = await readAllAiFileBytes(app.id);
    const entries: Record<string, Uint8Array> = {};
    for (const file of files) {
      entries[`${app.slug}/${file.path}`] = new Uint8Array(file.content);
    }
    const zip = zipSync(entries, { level: 6 });
    return c.body(zip, 200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${app.slug}.zip"`,
      "Cache-Control": "no-store",
    });
  })
  .post("/:id/prompt", validate("json", aiPromptSchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (app.suspended) {
      return c.json({ error: SUSPENDED_ERROR }, 402);
    }

    await flushExternal(app.id);
    const projectId = c.get("projectId");
    const used = await prisma.aiMessage.count({
      where: {
        role: "user",
        createdAt: { gt: new Date(Date.now() - 24 * 60 * 60 * 1000) },
        app: { OR: [{ id: projectId }, { parentProjectId: projectId }] },
      },
    });
    if (used >= LIMITS.aiPromptsPerDay) {
      return c.json({ error: `Each project can send at most ${LIMITS.aiPromptsPerDay} AI prompts per day.` }, 429);
    }

    const billing = await billingForRun(c.get("user").id);
    if (!billing) {
      return c.json({ error: OUT_OF_TOKENS }, 402);
    }

    const { count } = await prisma.app.updateMany({
      where: { id: app.id, aiStatus: { not: "GENERATING" } },
      data: { aiStatus: "GENERATING", aiProgress: "Starting", aiError: null, aiSteps: [] },
    });
    if (!count) {
      return c.json({ error: "The AI is still working on the previous request" }, 409);
    }
    const message = await prisma.aiMessage.create({
      data: { appId: app.id, role: "user", content: c.req.valid("json").prompt, elements: c.req.valid("json").elements, attachments: c.req.valid("json").attachments },
      select: { id: true, role: true, content: true, steps: true, elements: true, attachments: true, createdAt: true },
    });
    startGeneration(app.id, billing);
    return c.json({ message }, 202);
  })
  .post("/:id/respond", validate("json", aiRespondSchema), async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    if (app.suspended) {
      return c.json({ error: SUSPENDED_ERROR }, 402);
    }
    const body = c.req.valid("json");
    const message = await prisma.aiMessage.findFirst({
      where: { appId: app.id, role: "assistant" },
      orderBy: { createdAt: "desc" },
    });
    const steps = (message?.steps ?? []) as AiStep[];
    const step = steps.find((item) => item.id === body.stepId);
    if (!message || !step || (step.type !== "questions" && step.type !== "plan" && step.type !== "theme")) {
      return c.json({ error: "This card can no longer be answered" }, 400);
    }

    let updated: AiStep = step;
    let reply = "";
    if (step.type === "questions") {
      if (step.answers || !body.answers) {
        return c.json({ error: "These questions were already answered" }, 400);
      }
      const answers: Record<string, string> = {};
      for (const question of step.questions) {
        answers[question.id] = body.answers[question.id]?.trim() || "No preference";
      }
      updated = { ...step, answers };
      reply = ["Answers:", ...step.questions.map((question) => `- ${question.text} ${answers[question.id]}`)].join("\n");
    } else if (step.type === "plan") {
      if (step.status !== "pending" || !body.approve) {
        return c.json({ error: "This plan was already handled" }, 400);
      }
      updated = { ...step, status: "approved" };
      reply = "Plan approved.";
      if (!step.frontend) {
        reply = "Plan approved. No frontend, so skip the theme and build it now.";
      }
    } else {
      const theme = findTheme(body.theme);
      if (step.chosen || !theme) {
        return c.json({ error: "Choose one of the listed themes" }, 400);
      }
      updated = { ...step, chosen: theme.id };
      reply = `Theme: ${theme.name}. Build it now.`;
    }

    const billing = await billingForRun(c.get("user").id);
    if (!billing) {
      return c.json({ error: OUT_OF_TOKENS }, 402);
    }

    const { count } = await prisma.app.updateMany({
      where: { id: app.id, aiStatus: { not: "GENERATING" } },
      data: { aiStatus: "GENERATING", aiProgress: "Starting", aiError: null, aiSteps: [] },
    });
    if (!count) {
      return c.json({ error: "The AI is still working on the previous request" }, 409);
    }
    if (updated.type === "theme" && updated.chosen) {
      const theme = findTheme(updated.chosen);
      if (theme) {
        await prisma.app.update({ where: { id: app.id }, data: { aiTheme: theme.id } });
        await writeAiFile(app, "public/theme.css", themeCss(theme));
      }
    }
    await prisma.aiMessage.update({
      where: { id: message.id },
      data: {
        steps: steps.map((item) => {
          if (item.id === updated.id) {
            return updated;
          }
          return item;
        }),
      },
    });
    await prisma.aiMessage.create({ data: { appId: app.id, role: "user", content: reply } });
    startGeneration(app.id, billing);
    return c.json({ ok: true });
  })
  .get("/:id/events", async (c) => {
    const app = await findAiApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "AI app not found" }, 404);
    }
    c.header("X-Accel-Buffering", "no");
    return streamSSE(c, async (stream) => {
      let finished = false;
      const queue: AiLiveEvent[] = [];
      let wake: (() => void) | null = null;
      const unsubscribe = subscribeLive(app.id, (event) => {
        queue.push(event);
        wake?.();
      });
      stream.onAbort(() => {
        finished = true;
        wake?.();
      });
      try {
        const session = liveSession(app.id);
        await stream.writeSSE({
          data: JSON.stringify({ type: "snapshot", steps: session?.steps ?? [], generating: !!session, external: externalRun(app.id) }),
        });
        while (!finished) {
          if (!queue.length) {
            await new Promise<void>((resolve) => {
              wake = resolve;
              setTimeout(resolve, 15_000);
            });
            wake = null;
            if (!queue.length && !finished) {
              await stream.writeSSE({ event: "ping", data: "" });
            }
            continue;
          }
          const event = queue.shift() as AiLiveEvent;
          await stream.writeSSE({ data: JSON.stringify(event) });
        }
      } finally {
        unsubscribe();
      }
    });
  });
