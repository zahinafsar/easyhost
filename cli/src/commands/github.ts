import { select } from "@inquirer/prompts";
import { json, request, type App, type Deployment } from "../lib/api.js";
import { resolveApp, resolveAppDetail, type ProjectOption } from "../lib/project.js";
import { confirmed, fail, isInteractive, log, output } from "../lib/ui.js";

type Installation = { installationId: string; accountLogin: string; accountType: string };
type Repo = { id: string; fullName: string; private: boolean; defaultBranch: string };

const githubOf = (app: App) => {
  if (!app.githubRepo) {
    return null;
  }
  return { repo: app.githubRepo, branch: app.githubBranch, autoDeploy: app.githubAutoDeploy, installationId: app.githubInstallationId };
};

export const githubStatus = async (options: ProjectOption) => {
  const { app } = await resolveAppDetail(options);
  const github = githubOf(app);
  output({ github }, () => {
    if (!github) {
      log.info("Not connected to GitHub. Connect with `rever github connect --repo <owner/name>`.");
      return;
    }
    let auto = "off";
    if (github.autoDeploy) {
      auto = "on";
    }
    log.info(`Repository   ${github.repo}`);
    log.info(`Branch       ${github.branch}`);
    log.info(`Deploy on push ${auto}`);
  });
};

const pickRepo = async (repos: Repo[], repo?: string) => {
  if (repo) {
    const found = repos.find((item) => item.fullName.toLowerCase() === repo.toLowerCase());
    if (!found) {
      return fail(`${repo} is not available to the Reverhost GitHub App. Add it to the installation on GitHub, then try again.`);
    }
    return found;
  }
  if (!repos.length) {
    return fail("The Reverhost GitHub App has no repositories yet. Add some on GitHub, then try again.");
  }
  if (!isInteractive()) {
    return fail("Missing --repo <owner/name>.");
  }
  return select({ message: "Which repository?", choices: repos.map((item) => ({ name: item.fullName, value: item })) });
};

const pickBranch = async (repo: Repo, branch?: string) => {
  if (branch) {
    return branch;
  }
  if (!isInteractive()) {
    return repo.defaultBranch;
  }
  const { branches } = await request<{ branches: string[] }>(`/github/branches?${new URLSearchParams({ repo: repo.fullName })}`);
  if (!branches.length) {
    return repo.defaultBranch;
  }
  return select({ message: "Which branch?", choices: branches.map((name) => ({ name, value: name })), default: repo.defaultBranch });
};

export const githubConnect = async (options: ProjectOption & { repo?: string; branch?: string; autoDeploy?: boolean }) => {
  const app = await resolveApp(options);
  const returnTo = `/apps/${app.id}?tab=deployments`;
  const account = await request<{ installations: Installation[]; connectUrl: string; installUrl: string }>(
    `/github?${new URLSearchParams({ returnTo })}`,
  );
  if (!account.installations.length) {
    return fail(`No GitHub account is linked. Connect GitHub here: ${account.connectUrl}\nThen run this command again.`);
  }
  const { repos } = await request<{ repos: Repo[] }>("/github/repos");
  const repo = await pickRepo(repos, options.repo);
  const branch = await pickBranch(repo, options.branch);
  const data = await request<{ app: App; deployment: Deployment | null; message: string }>(
    `/apps/${app.id}/github`,
    json("PUT", { repo: repo.fullName, branch, autoDeploy: options.autoDeploy !== false }),
  );
  output({ github: githubOf(data.app), deployment: data.deployment, message: data.message }, () => {
    log.success(data.message);
    if (data.deployment) {
      log.dim("Follow the build with `rever deployments log`.");
    }
  });
};

export const githubAutoDeploy = async (state: string, options: ProjectOption) => {
  if (state !== "on" && state !== "off") {
    return fail("Use `on` or `off`.");
  }
  const app = await resolveApp(options);
  const data = await request<{ app: App }>(`/apps/${app.id}/github`, json("PATCH", { autoDeploy: state === "on" }));
  output({ github: githubOf(data.app) }, () => {
    if (state === "on") {
      log.success("Every push to the branch now deploys this app.");
    } else {
      log.success("Pushes no longer deploy this app. Deploy with `rever github deploy`.");
    }
  });
};

export const githubDisconnect = async (options: ProjectOption & { yes?: boolean }) => {
  const app = await resolveApp(options);
  confirmed(options.yes, "Pushes will stop deploying this app.");
  const data = await request<{ message: string }>(`/apps/${app.id}/github`, { method: "DELETE" });
  output({ github: null }, () => log.success(data.message));
};
