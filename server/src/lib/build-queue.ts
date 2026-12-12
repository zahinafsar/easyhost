import type { DeploymentSource } from "@prisma/client";
import { prisma } from "./prisma.js";
import { LIMITS } from "./limits.js";
import { runDeployment, settleCanceledApp } from "./deploy.js";
import { statusAfterFailedDeploy } from "./sleep.js";
import { cancelBuild } from "./cloud-build.js";

let active = 0;
let draining = false;

const claimNext = async () => {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    UPDATE deployments SET status = 'BUILDING', "startedAt" = NOW()
    WHERE id = (
      SELECT id FROM deployments
      WHERE status = 'QUEUED'
        AND "appId" NOT IN (SELECT "appId" FROM deployments WHERE status = 'BUILDING')
      ORDER BY "createdAt"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `;
  if (!rows.length) {
    return null;
  }
  return rows[0].id;
};

const processQueue = async () => {
  if (draining) {
    return;
  }
  draining = true;

  try {
    while (active < LIMITS.concurrentBuilds) {
      const id = await claimNext();
      if (!id) {
        break;
      }
      startDeployment(id);
    }
  } finally {
    draining = false;
  }
};

export type DeploymentOrigin = {
  source?: DeploymentSource;
  commitSha?: string | null;
  commitMessage?: string | null;
};

export const enqueueDeployment = async (appId: string, artifactKey: string, origin: DeploymentOrigin = {}) => {
  const deployment = await prisma.$transaction(async (tx) => {
    const current = await tx.app.findUnique({ where: { id: appId } });
    if (!current) {
      throw new Error("App not found");
    }
    const projectId = current.parentProjectId ?? current.id;
    await tx.$queryRaw`SELECT id FROM apps WHERE id = ${projectId} FOR UPDATE`;
    const [app, project] = await Promise.all([
      tx.app.findUnique({ where: { id: appId } }),
      tx.app.findUnique({ where: { id: projectId } }),
    ]);
    if (!app || !app.appEnabled || app.deleting || !project || project.deleting) {
      throw new Error("This app or project is being deleted");
    }
    await tx.deployment.updateMany({
      where: { appId, status: "QUEUED" },
      data: { status: "SUPERSEDED", finishedAt: new Date(), log: "Replaced by a newer deploy\n" },
    });
    return tx.deployment.create({
      data: { appId, artifactKey, ...origin },
      select: { id: true, status: true, step: true, imageTag: true, source: true, commitSha: true, commitMessage: true, createdAt: true, finishedAt: true },
    });
  });

  processQueue().catch((error) => console.error("Build queue failed", error));
  return deployment;
};

export const queuePosition = async (deployment: { status: string; createdAt: Date }) => {
  if (deployment.status !== "QUEUED") {
    return null;
  }
  const [queuedAhead, building] = await Promise.all([
    prisma.deployment.count({ where: { status: "QUEUED", createdAt: { lt: deployment.createdAt } } }),
    prisma.deployment.count({ where: { status: "BUILDING" } }),
  ]);
  return queuedAhead + building;
};

const STOPPED_LOG = "Build stopped\n";

type CancelResult = { error: string; status: 404 | 409 } | { error: null };

export const cancelDeployment = async (appId: string, deploymentId: string): Promise<CancelResult> => {
  const queued = await prisma.$executeRaw`
    UPDATE deployments SET status = 'CANCELED', "finishedAt" = NOW(), log = log || ${STOPPED_LOG}
    WHERE id = ${deploymentId} AND "appId" = ${appId} AND status = 'QUEUED'
  `;
  if (queued) {
    return { error: null };
  }

  const building = await prisma.$executeRaw`
    UPDATE deployments SET status = 'CANCELED', "finishedAt" = NOW(), log = log || ${STOPPED_LOG}
    WHERE id = ${deploymentId} AND "appId" = ${appId} AND status = 'BUILDING' AND step NOT IN ('STARTING', 'ROUTING', 'DONE')
  `;
  if (!building) {
    const deployment = await prisma.deployment.findFirst({ where: { id: deploymentId, appId }, select: { status: true } });
    if (!deployment) {
      return { error: "Deployment not found", status: 404 };
    }
    if (deployment.status === "BUILDING") {
      return { error: "The build is done and the app is starting, so it can no longer be stopped", status: 409 };
    }
    return { error: "This deployment is not queued or building", status: 409 };
  }

  const deployment = await prisma.deployment.findUniqueOrThrow({
    where: { id: deploymentId },
    select: { cloudBuildId: true, app: { select: { id: true, slug: true } } },
  });
  if (deployment.cloudBuildId) {
    await cancelBuild(deployment.cloudBuildId).catch((error) => console.error(`Could not cancel cloud build ${deployment.cloudBuildId}`, error));
  }
  await settleCanceledApp(deployment.app);
  processQueue().catch((error) => console.error("Build queue failed", error));
  return { error: null };
};

const startDeployment = (id: string) => {
  active += 1;
  runDeployment(id)
    .catch((error) => console.error("Deployment crashed", error))
    .finally(() => {
      active -= 1;
      processQueue().catch((error) => console.error("Build queue failed", error));
    });
};

const recoverInterruptedBuilds = async () => {
  const interrupted = await prisma.deployment.findMany({
    where: { status: "BUILDING" },
    select: { id: true, appId: true, cloudBuildId: true },
  });

  const lost = interrupted.filter((item) => !item.cloudBuildId);
  for (const item of lost) {
    await prisma.$executeRaw`UPDATE deployments SET status = 'FAILED', "finishedAt" = NOW(), log = log || ${"Deployment failed: interrupted by a server restart\n"} WHERE id = ${item.id}`;
  }

  const appIds = [...new Set(lost.map((item) => item.appId))];
  for (const appId of appIds) {
    const app = await prisma.app.findUniqueOrThrow({ where: { id: appId }, select: { id: true, slug: true } });
    await prisma.app.update({ where: { id: appId }, data: { status: await statusAfterFailedDeploy(app) } });
  }

  if (lost.length) {
    console.log(`Marked ${lost.length} interrupted build(s) as failed`);
  }

  const resumable = interrupted.filter((item) => item.cloudBuildId);
  for (const item of resumable) {
    startDeployment(item.id);
  }
  if (resumable.length) {
    console.log(`Resumed ${resumable.length} cloud build(s)`);
  }
};

export const startBuildQueue = async () => {
  await recoverInterruptedBuilds();
  await processQueue();
  setInterval(() => {
    processQueue().catch((error) => console.error("Build queue failed", error));
  }, 5000);
};
