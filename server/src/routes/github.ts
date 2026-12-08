import { Hono } from "hono";
import type { App } from "@prisma/client";
import { prisma } from "../lib/prisma.js";
import { env } from "../lib/env.js";
import { validate } from "../lib/validator.js";
import { githubBranchesSchema, githubReturnSchema } from "../lib/validations.js";
import { requireUser } from "../middleware/require-user.js";
import type { UserEnv } from "../lib/types.js";
import { authorizeUrl, createState, GithubError, installUrl, installationRepos, readState, repoBranches, userInstallations, verifyWebhook, type GithubCommit } from "../lib/github.js";
import { deployBlocker, deployFromGithub, recordFailedPush } from "../lib/github-deploy.js";

const dashboardUrl = (path: string) => new URL(path, env.appUrl).toString();

const withQuery = (path: string, key: string, value: string) => {
  const url = new URL(path, env.appUrl);
  url.searchParams.set(key, value);
  return url.toString();
};

const ownInstallation = (userId: string, installationId: string) => {
  return prisma.githubInstallation.findUnique({ where: { userId_installationId: { userId, installationId } } });
};

export const githubRoutes = new Hono<UserEnv>()
  .get("/callback", async (c) => {
    const state = await readState(c.req.query("state") ?? "");
    if (!state) {
      return c.redirect(dashboardUrl("/apps"));
    }
    const code = c.req.query("code");
    if (!code) {
      return c.redirect(withQuery(state.returnTo, "github", "error"));
    }
    try {
      const installations = await userInstallations(code);
      await prisma.$transaction([
        prisma.githubInstallation.deleteMany({
          where: { userId: state.userId, installationId: { notIn: installations.map((item) => item.installationId) } },
        }),
        ...installations.map((item) =>
          prisma.githubInstallation.upsert({
            where: { userId_installationId: { userId: state.userId, installationId: item.installationId } },
            create: { userId: state.userId, ...item },
            update: { accountLogin: item.accountLogin, accountType: item.accountType },
          }),
        ),
      ]);
    } catch (error) {
      console.error("[github] callback failed", error);
      return c.redirect(withQuery(state.returnTo, "github", "error"));
    }
    return c.redirect(withQuery(state.returnTo, "github", "connected"));
  })
  .use(requireUser)
  .get("/", validate("query", githubReturnSchema), async (c) => {
    const userId = c.get("user").id;
    const state = await createState(userId, c.req.valid("query").returnTo);
    const installations = await prisma.githubInstallation.findMany({
      where: { userId },
      orderBy: { createdAt: "asc" },
      select: { installationId: true, accountLogin: true, accountType: true },
    });
    return c.json({ installations, installUrl: installUrl(state), authorizeUrl: authorizeUrl(state) });
  })
  .get("/installations/:installationId/repos", async (c) => {
    const installationId = c.req.param("installationId");
    if (!(await ownInstallation(c.get("user").id, installationId))) {
      return c.json({ error: "GitHub account not found" }, 404);
    }
    try {
      return c.json({ repos: await installationRepos(installationId) });
    } catch (error) {
      if (error instanceof GithubError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  })
  .get("/installations/:installationId/branches", validate("query", githubBranchesSchema), async (c) => {
    const installationId = c.req.param("installationId");
    if (!(await ownInstallation(c.get("user").id, installationId))) {
      return c.json({ error: "GitHub account not found" }, 404);
    }
    try {
      return c.json({ branches: await repoBranches(installationId, c.req.valid("query").repo) });
    } catch (error) {
      if (error instanceof GithubError) {
        return c.json({ error: error.message }, 400);
      }
      throw error;
    }
  });

type PushEvent = {
  ref: string;
  after: string;
  deleted: boolean;
  head_commit: { id: string; message: string } | null;
  repository: { id: number; full_name: string };
  installation?: { id: number };
};

type InstallationEvent = {
  action: string;
  installation: { id: number };
  repositories_removed?: { id: number }[];
};

const deployPush = async (app: App, commit: GithubCommit) => {
  const blocker = await deployBlocker(app);
  if (blocker) {
    await recordFailedPush(app, commit, blocker.error);
    return;
  }
  try {
    await deployFromGithub(app, commit);
  } catch (error) {
    let reason = "Could not fetch the source from GitHub";
    if (error instanceof Error) {
      reason = error.message;
    }
    await recordFailedPush(app, commit, reason);
  }
};

const handlePush = async (event: PushEvent) => {
  if (event.deleted || !event.ref.startsWith("refs/heads/") || !event.head_commit || !event.installation) {
    return;
  }
  const branch = event.ref.slice("refs/heads/".length);
  const repoId = String(event.repository.id);
  const installationId = String(event.installation.id);
  await prisma.app.updateMany({
    where: { githubRepoId: repoId, githubInstallationId: installationId, NOT: { githubRepo: event.repository.full_name } },
    data: { githubRepo: event.repository.full_name },
  });
  const apps = await prisma.app.findMany({
    where: { githubRepoId: repoId, githubInstallationId: installationId, githubBranch: branch, githubAutoDeploy: true, appEnabled: true, deleting: false, kind: "NODE" },
  });
  const commit = { sha: event.after, message: event.head_commit.message };
  for (const app of apps) {
    await deployPush(app, commit);
  }
};

const clearApps = (where: { githubInstallationId: string; githubRepoId?: { in: string[] } }) => {
  return prisma.app.updateMany({
    where,
    data: { githubInstallationId: null, githubRepo: null, githubRepoId: null, githubBranch: null, githubAutoDeploy: true },
  });
};

const handleInstallation = async (name: string, event: InstallationEvent) => {
  const installationId = String(event.installation.id);
  if (name === "installation" && event.action === "deleted") {
    await clearApps({ githubInstallationId: installationId });
    await prisma.githubInstallation.deleteMany({ where: { installationId } });
    return;
  }
  if (name === "installation_repositories" && event.action === "removed" && event.repositories_removed?.length) {
    await clearApps({ githubInstallationId: installationId, githubRepoId: { in: event.repositories_removed.map((repo) => String(repo.id)) } });
  }
};

export const githubWebhookRoutes = new Hono().post("/", async (c) => {
  const raw = await c.req.text();
  if (!verifyWebhook(raw, c.req.header("x-hub-signature-256"))) {
    return c.json({ error: "Invalid signature" }, 400);
  }
  const name = c.req.header("x-github-event") ?? "";
  const event = JSON.parse(raw);
  let work: Promise<void> | null = null;
  if (name === "push") {
    work = handlePush(event as PushEvent);
  }
  if (name === "installation" || name === "installation_repositories") {
    work = handleInstallation(name, event as InstallationEvent);
  }
  if (work) {
    work.catch((error) => console.error(`[github webhook] ${name} failed`, error));
  }
  return c.json({ received: true }, 202);
});
