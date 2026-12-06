import { json, request, type App, type Project } from "../lib/api.js";
import { readLinkedProject, writeLinkedProject } from "../lib/config.js";
import { resolveApp, resolveProject, type ProjectOption } from "../lib/project.js";
import { confirmed, fail, log, output } from "../lib/ui.js";

export const listApps = async (options: ProjectOption) => {
  await resolveProject(options);
  const result = await request<{ apps: App[]; limit: number; used: number }>("/apps");
  output(result, () => {
    log.info(`${result.used} / ${result.limit} apps on your plan`);
    for (const app of result.apps) {
      log.info(`${app.slug.padEnd(40)} ${app.status.padEnd(10)} ${app.url}`);
    }
  });
};

export const createApp = async (name: string, options: ProjectOption) => {
  await resolveProject(options);
  const { app } = await request<{ app: App }>("/apps", json("POST", { name }));
  output({ app }, () => log.success(`Created ${app.name}: ${app.slug} (${app.url})`));
};

export const deleteApp = async (options: ProjectOption & { yes?: boolean }) => {
  const app = await resolveApp(options);
  confirmed(options.yes, `Deleting ${app.slug} removes this app, its deployments and domains.`);
  const result = await request<{ message: string }>(`/apps/${app.id}`, { method: "DELETE" });
  output(result, () => log.success(`Deleted ${app.slug}`));
};

export const renameApp = async (name: string, options: ProjectOption) => {
  const current = await resolveApp(options);
  const { app } = await request<{ app: App }>(`/apps/${current.id}`, json("PUT", { name }));
  output({ app }, () => log.success(`Renamed to ${app.name}`));
};

export const transferApp = async (options: ProjectOption & { to: string; yes?: boolean }) => {
  const app = await resolveApp(options);
  const { projects } = await request<{ projects: Project[] }>("/projects");
  const target = projects.find((project) => project.slug === options.to || project.id === options.to);
  if (!target) {
    return fail(`Project ${options.to} not found. List projects with \`ezhst projects list\`.`);
  }
  confirmed(options.yes, `Transferring ${app.slug} moves it, its deployments, environment variables and domains to ${target.slug}.`);
  const result = await request<{ app: App; message: string }>(`/apps/${app.id}/transfer`, json("POST", { projectId: target.id }));
  const linked = readLinkedProject();
  if (linked?.appId === app.id) {
    writeLinkedProject({ projectId: target.id, slug: target.slug, appId: app.id });
  }
  output(result, () => log.success(result.message));
};
