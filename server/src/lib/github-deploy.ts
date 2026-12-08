import type { App } from "@prisma/client";
import { prisma } from "./prisma.js";
import { DEPLOY_BUCKET, minio } from "./minio.js";
import { enqueueDeployment, type DeploymentOrigin } from "./build-queue.js";
import { SUSPENDED_ERROR, buildLimitError } from "./billing.js";
import { AI_APP_ERROR, MISSING_DOCKERFILE_ERROR } from "./deploy.js";
import { branchHead, downloadSource, GithubError, installationRepos, type GithubCommit } from "./github.js";

export type DeployBlocker = { error: string; status: 400 | 402 | 429 };

export const deployBlocker = async (app: App): Promise<DeployBlocker | null> => {
  if (app.kind === "AI") {
    return { error: AI_APP_ERROR, status: 400 };
  }
  if (app.suspended) {
    return { error: SUSPENDED_ERROR, status: 402 };
  }
  if (!app.dockerfile) {
    return { error: MISSING_DOCKERFILE_ERROR, status: 400 };
  }
  const limitError = await buildLimitError(app.parentProjectId ?? app.id);
  if (limitError) {
    return { error: limitError, status: 429 };
  }
  return null;
};

export const storeArtifact = async (appId: string, source: Buffer) => {
  const artifactKey = `${appId}/${Date.now()}.tgz`;
  await minio.putObject(DEPLOY_BUCKET, artifactKey, source, source.length, { "Content-Type": "application/gzip" });
  return artifactKey;
};

export const userRepos = async (userId: string) => {
  const installations = await prisma.githubInstallation.findMany({ where: { userId }, orderBy: { createdAt: "asc" } });
  const results = await Promise.allSettled(installations.map((item) => installationRepos(item.installationId)));
  return results.flatMap((result, index) => {
    if (result.status === "rejected") {
      console.error(`[github] listing repos of installation ${installations[index].installationId} failed`, result.reason);
      return [];
    }
    return result.value.map((repo) => ({ ...repo, installationId: installations[index].installationId }));
  });
};

export const findUserRepo = async (userId: string, fullName: string) => {
  const repos = await userRepos(userId);
  return repos.find((repo) => repo.fullName.toLowerCase() === fullName.toLowerCase()) ?? null;
};

export const githubOrigin = (commit: GithubCommit): DeploymentOrigin => {
  return { source: "GITHUB", commitSha: commit.sha, commitMessage: commit.message.split("\n")[0].slice(0, 300) };
};

export const recordFailedPush = async (app: App, commit: GithubCommit, reason: string) => {
  await prisma.deployment.create({
    data: {
      appId: app.id,
      ...githubOrigin(commit),
      status: "FAILED",
      step: "QUEUED",
      log: `Commit ${commit.sha.slice(0, 7)} was not deployed: ${reason}\n`,
      finishedAt: new Date(),
    },
  });
};

export const deployFromGithub = async (app: App, pushed?: GithubCommit) => {
  if (!app.githubInstallationId || !app.githubRepo || !app.githubBranch) {
    throw new GithubError("This app is not connected to a GitHub repository", 400);
  }
  let commit = pushed;
  if (!commit) {
    commit = await branchHead(app.githubInstallationId, app.githubRepo, app.githubBranch);
  }
  const source = await downloadSource(app.githubInstallationId, app.githubRepo, commit.sha);
  const artifactKey = await storeArtifact(app.id, source);
  return enqueueDeployment(app.id, artifactKey, githubOrigin(commit));
};
