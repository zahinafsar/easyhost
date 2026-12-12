import { Hono } from "hono";
import { prisma } from "../lib/prisma.js";
import { containerLogs, containerName, startContainer, stopContainer } from "../lib/docker.js";
import {
  appHost,
  appUrl,
  forgetCustomDomain,
  isPlatformHostname,
  isRootDomain,
  markDomainFailed,
  releaseDomain,
  resolvesToServer,
  startVerifying,
  stopVerifying,
} from "../lib/domains.js";
import { env } from "../lib/env.js";
import { cancelDeployment, enqueueDeployment, queuePosition } from "../lib/build-queue.js";
import { deleteApp } from "../lib/delete-project.js";
import { findProjectApp, projectAppsWhere, resourceSlug, withAppUrl } from "../lib/project-apps.js";
import { requireProject } from "../middleware/require-project.js";
import { validate } from "../lib/validator.js";
import { addDomainSchema, connectGithubSchema, createAppSchema, githubAutoDeploySchema, logsQuerySchema, transferAppSchema, updateBuildSchema, updateEnvSchema, updateProjectSchema } from "../lib/validations.js";
import { requireUser } from "../middleware/require-user.js";
import type { UserEnv } from "../lib/types.js";
import { SUSPENDED_ERROR, appLimitMessage, enforceUser, ownedAppsWhere, projectEntitlement } from "../lib/billing.js";
import { AI_APP_ERROR } from "../lib/deploy.js";
import { deployBlocker, deployFromGithub, findUserRepo, storeArtifact } from "../lib/github-deploy.js";
import { branchHead, GithubError } from "../lib/github.js";
import { DOCKERFILE_TEMPLATES } from "../lib/dockerfile-templates.js";
import { startAiApp } from "../lib/ai-apps.js";

const MAX_ARTIFACT_BYTES = 500 * 1024 * 1024;

const deploymentSummary = {
  id: true,
  status: true,
  step: true,
  imageTag: true,
  source: true,
  commitSha: true,
  commitMessage: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
};

export const appRoutes = new Hono<UserEnv>()
  .use(requireUser)
  .get("/dockerfile-templates", (c) => {
    return c.json({ templates: DOCKERFILE_TEMPLATES });
  })
  .use(requireProject)
  .get("/", async (c) => {
    const apps = await prisma.app.findMany({
      where: projectAppsWhere(c.get("projectId")),
      orderBy: { createdAt: "desc" },
      include: { deployments: { select: deploymentSummary, orderBy: { createdAt: "desc" }, take: 1 } },
    });
    const entitlement = await projectEntitlement(c.get("projectId"));
    const used = await prisma.app.count({ where: ownedAppsWhere(entitlement.ownerId) });
    return c.json({ apps: apps.map(withAppUrl), limit: entitlement.limits.apps, used });
  })
  .post("/", validate("json", createAppSchema), async (c) => {
    const { name } = c.req.valid("json");

    const projectId = c.get("projectId");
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
      return tx.app.create({ data: { userId: project.userId, parentProjectId: projectId, name, slug: resourceSlug(name) } });
    });
    if (!app) {
      return c.json({ error: appLimitMessage(entitlement.plan) }, 400);
    }
    return c.json({ app: withAppUrl(app) }, 201);
  })
  .put("/:id", validate("json", updateProjectSchema), async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const updated = await prisma.app.update({ where: { id: app.id }, data: { appName: c.req.valid("json").name } });
    return c.json({ app: withAppUrl(updated) });
  })
  .get("/:id", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const deployments = await prisma.deployment.findMany({
      where: { appId: app.id },
      select: deploymentSummary,
      orderBy: { createdAt: "desc" },
      take: 20,
    });
    const domains = await prisma.appDomain.findMany({ where: { appId: app.id }, orderBy: { createdAt: "asc" } });
    return c.json({
      app: withAppUrl(app),
      deployments,
      domains: domains.map((domain) => ({ ...domain, root: isRootDomain(domain.hostname) })),
      dnsTarget: { cname: appHost(app.slug), ip: env.publicIp },
    });
  })
  .post("/:id/domains", validate("json", addDomainSchema), async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const { hostname } = c.req.valid("json");
    if (isPlatformHostname(hostname)) {
      return c.json({ error: `${hostname} is a Reverhost domain and can't be added` }, 400);
    }
    const existing = await prisma.appDomain.findUnique({ where: { hostname } });
    if (existing) {
      return c.json({ error: `${hostname} is already connected to an app` }, 400);
    }

    const domain = await prisma.appDomain.create({ data: { appId: app.id, hostname } });
    return c.json({ domain }, 201);
  })
  .post("/:id/domains/:domainId/verify", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    const domainId = c.req.param("domainId");
    if (!startVerifying(domainId)) {
      return c.json({ error: "This domain is already being verified. Wait for it to finish." }, 409);
    }
    try {
      const domain = await prisma.appDomain.findFirst({ where: { id: domainId, appId: app.id } });
      if (!domain) {
        return c.json({ error: "Domain not found" }, 404);
      }
      if (domain.status === "ACTIVE") {
        return c.json({ domain });
      }

      const dns = await resolvesToServer(domain.hostname);
      if (!dns.ok) {
        let found = "no address";
        if (dns.ips.length) {
          found = dns.ips.join(", ");
        }
        const error = `${domain.hostname} resolves to ${found}, expected ${env.publicIp}. DNS changes can take a few minutes.`;
        await markDomainFailed(domain.id, error);
        return c.json({ error }, 400);
      }

      const updated = await prisma.appDomain.update({
        where: { id: domain.id },
        data: { status: "ACTIVE", error: null },
      });
      forgetCustomDomain(domain.hostname);
      return c.json({ domain: updated });
    } finally {
      stopVerifying(domainId);
    }
  })
  .delete("/:id/domains/:domainId", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    const domain = await prisma.appDomain.findFirst({ where: { id: c.req.param("domainId"), appId: app.id } });
    if (!domain) {
      return c.json({ error: "Domain not found" }, 404);
    }

    await prisma.appDomain.delete({ where: { id: domain.id } });
    releaseDomain(domain);
    return c.json({ message: "Domain removed" });
  })
  .put("/:id/env", validate("json", updateEnvSchema), async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const updated = await prisma.app.update({ where: { id: app.id }, data: { env: c.req.valid("json").env } });
    if (updated.kind === "AI") {
      const restarted = await startAiApp(updated);
      return c.json({ app: withAppUrl(restarted), message: "Environment saved and applied." });
    }
    return c.json({ app: withAppUrl(updated), message: "Environment saved. Redeploy to apply changes." });
  })
  .put("/:id/build", validate("json", updateBuildSchema), async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    if (app.kind === "AI") {
      return c.json({ error: AI_APP_ERROR }, 400);
    }

    const updated = await prisma.app.update({ where: { id: app.id }, data: c.req.valid("json") });
    return c.json({ app: withAppUrl(updated), message: "Build settings saved. Redeploy to apply changes." });
  })
  .post("/:id/deploy", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    const blocker = await deployBlocker(app);
    if (blocker) {
      return c.json({ error: blocker.error }, blocker.status);
    }

    const body = await c.req.parseBody();
    const file = body.file;
    if (!(file instanceof File)) {
      return c.json({ error: "Build artifact is required" }, 400);
    }
    if (file.size > MAX_ARTIFACT_BYTES) {
      return c.json({ error: "Build artifact is larger than 500 MB" }, 400);
    }

    const artifactKey = await storeArtifact(app.id, Buffer.from(await file.arrayBuffer()));
    const deployment = await enqueueDeployment(app.id, artifactKey);
    return c.json({ deployment, url: appUrl(app.slug) }, 201);
  })
  .post("/:id/redeploy", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    const blocker = await deployBlocker(app);
    if (blocker) {
      return c.json({ error: blocker.error }, blocker.status);
    }

    const latest = await prisma.deployment.findFirst({
      where: { appId: app.id, artifactKey: { not: null } },
      orderBy: { createdAt: "desc" },
    });
    if (!latest?.artifactKey) {
      return c.json({ error: "Nothing to redeploy yet. Upload the source with rever deploy or connect a GitHub repository first." }, 400);
    }

    const deployment = await enqueueDeployment(app.id, latest.artifactKey, {
      source: latest.source,
      commitSha: latest.commitSha,
      commitMessage: latest.commitMessage,
    });
    return c.json({ deployment, url: appUrl(app.slug) }, 201);
  })
  .put("/:id/github", validate("json", connectGithubSchema), async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    if (app.kind === "AI") {
      return c.json({ error: AI_APP_ERROR }, 400);
    }

    const { branch, autoDeploy } = c.req.valid("json");
    const repo = await findUserRepo(c.get("user").id, c.req.valid("json").repo);
    if (!repo) {
      return c.json({ error: "Repository not found. Add it to the Reverhost GitHub App on GitHub, then try again." }, 404);
    }
    try {
      await branchHead(repo.installationId, repo.fullName, branch);
    } catch (error) {
      if (error instanceof GithubError && error.status === 404) {
        return c.json({ error: `Branch ${branch} was not found in ${repo.fullName}` }, 404);
      }
      throw error;
    }

    const updated = await prisma.app.update({
      where: { id: app.id },
      data: { githubInstallationId: repo.installationId, githubRepo: repo.fullName, githubRepoId: repo.id, githubBranch: branch, githubAutoDeploy: autoDeploy },
    });
    const blocker = await deployBlocker(updated);
    if (blocker) {
      return c.json({ app: withAppUrl(updated), deployment: null, message: `Connected to ${repo.fullName}. Not deployed yet: ${blocker.error}` });
    }
    try {
      const deployment = await deployFromGithub(updated);
      return c.json({ app: withAppUrl(updated), deployment, message: `Connected to ${repo.fullName}. Deploying ${branch}.` });
    } catch (error) {
      if (error instanceof GithubError) {
        return c.json({ app: withAppUrl(updated), deployment: null, message: `Connected to ${repo.fullName}. Not deployed yet: ${error.message}` });
      }
      throw error;
    }
  })
  .patch("/:id/github", validate("json", githubAutoDeploySchema), async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    if (!app.githubRepo) {
      return c.json({ error: "This app is not connected to GitHub" }, 400);
    }

    const updated = await prisma.app.update({ where: { id: app.id }, data: { githubAutoDeploy: c.req.valid("json").autoDeploy } });
    return c.json({ app: withAppUrl(updated) });
  })
  .delete("/:id/github", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const updated = await prisma.app.update({
      where: { id: app.id },
      data: { githubInstallationId: null, githubRepo: null, githubRepoId: null, githubBranch: null, githubAutoDeploy: true },
    });
    return c.json({ app: withAppUrl(updated), message: "GitHub disconnected" });
  })
  .post("/:id/github/deploy", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    if (!app.githubRepo) {
      return c.json({ error: "This app is not connected to GitHub" }, 400);
    }
    const blocker = await deployBlocker(app);
    if (blocker) {
      return c.json({ error: blocker.error }, blocker.status);
    }

    try {
      const deployment = await deployFromGithub(app);
      return c.json({ deployment, url: appUrl(app.slug) }, 201);
    } catch (error) {
      if (error instanceof GithubError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  })
  .get("/:id/deployments/:deploymentId", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const deployment = await prisma.deployment.findFirst({
      where: { id: c.req.param("deploymentId"), appId: app.id },
    });
    if (!deployment) {
      return c.json({ error: "Deployment not found" }, 404);
    }
    return c.json({ deployment: { ...deployment, queuePosition: await queuePosition(deployment) } });
  })
  .post("/:id/deployments/:deploymentId/cancel", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const result = await cancelDeployment(app.id, c.req.param("deploymentId"));
    if (result.error !== null) {
      return c.json({ error: result.error }, result.status);
    }
    const deployment = await prisma.deployment.findUniqueOrThrow({ where: { id: c.req.param("deploymentId") } });
    return c.json({ deployment: { ...deployment, queuePosition: null }, message: "Build stopped" });
  })
  .get("/:id/logs", validate("query", logsQuerySchema), async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const logs = await containerLogs(containerName(app.slug), c.req.valid("query").tail);
    return c.json({ logs });
  })
  .post("/:id/stop", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    await stopContainer(containerName(app.slug));
    const updated = await prisma.app.update({ where: { id: app.id }, data: { status: "STOPPED" } });
    return c.json({ app: withAppUrl(updated) });
  })
  .post("/:id/start", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    if (app.suspended) {
      return c.json({ error: SUSPENDED_ERROR }, 402);
    }
    if (app.kind === "AI") {
      const started = await startAiApp(app);
      return c.json({ app: withAppUrl(started) });
    }
    if (!app.containerId) {
      return c.json({ error: "Deploy the app first" }, 400);
    }

    await startContainer(containerName(app.slug));
    const updated = await prisma.app.update({ where: { id: app.id }, data: { status: "RUNNING", lastTrafficAt: new Date() } });
    return c.json({ app: withAppUrl(updated) });
  })
  .post("/:id/transfer", validate("json", transferAppSchema), async (c) => {
    const userId = c.get("user").id;
    const sourceId = c.get("projectId");
    if (c.get("projectOwnerId") !== userId) {
      return c.json({ error: "Only the project owner can transfer apps" }, 403);
    }
    const app = await findProjectApp(sourceId, c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }
    if (!app.parentProjectId) {
      return c.json({ error: "The project's main app can't be transferred" }, 400);
    }
    if (app.aiDatabaseId || app.aiBucketId) {
      return c.json({ error: "This AI app uses a database or storage of this project, so it can't be transferred" }, 400);
    }

    const { projectId: targetId } = c.req.valid("json");
    if (targetId === sourceId) {
      return c.json({ error: "The app is already in this project" }, 400);
    }
    const target = await prisma.app.findFirst({ where: { id: targetId, userId, parentProjectId: null, deleting: false }, select: { id: true, name: true } });
    if (!target) {
      return c.json({ error: "Target project not found. You can only transfer to projects you own." }, 404);
    }

    const result = await prisma.$transaction(async (tx) => {
      for (const id of [sourceId, targetId].sort()) {
        await tx.$queryRaw`SELECT id FROM apps WHERE id = ${id} FOR UPDATE`;
      }
      const current = await tx.app.findUnique({ where: { id: app.id } });
      if (!current || current.deleting || current.parentProjectId !== sourceId) {
        return "missing" as const;
      }
      const pending = await tx.deployment.count({ where: { appId: app.id, status: { in: ["QUEUED", "BUILDING"] } } });
      if (pending) {
        return "pending" as const;
      }
      return tx.app.update({ where: { id: app.id }, data: { parentProjectId: targetId } });
    });
    if (result === "missing") {
      return c.json({ error: "App not found" }, 404);
    }
    if (result === "pending") {
      return c.json({ error: "Wait for pending deployments to finish before transferring this app" }, 409);
    }

    await enforceUser(userId, { quotas: false }).catch((error) => console.error("[apps] enforce after transfer failed", error));
    return c.json({ app: withAppUrl(result), project: target, message: `App moved to ${target.name}` });
  })
  .delete("/:id", async (c) => {
    const app = await findProjectApp(c.get("projectId"), c.req.param("id"));
    if (!app) {
      return c.json({ error: "App not found" }, 404);
    }

    const result = await deleteApp(app);
    if (!result.ok) {
      return c.json({ error: result.error }, 409);
    }
    return c.json({ message: "App deleted" });
  });
