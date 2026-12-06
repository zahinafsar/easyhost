import { randomUUID } from "node:crypto";
import { prisma } from "./prisma.js";
import { publishLive, type AiToolStep } from "./ai-live.js";
import type { AuthUser } from "./auth.js";

const IDLE_MS = 90_000;
const MAX_DETAIL = 20_000;
const CHANGING_TOOLS = new Set(["write_file", "edit_file", "delete_file", "install_packages", "connect_database", "connect_storage"]);

type ExternalRun = { client: string; steps: AiToolStep[]; timer: NodeJS.Timeout | null };

const runs = new Map<string, ExternalRun>();

const clip = (value: string | null) => {
  if (value === null || value.length <= MAX_DETAIL) {
    return value;
  }
  return `${value.slice(0, MAX_DETAIL)}\n[... truncated]`;
};

const summary = (run: ExternalRun) => {
  const changes = run.steps.filter((step) => CHANGING_TOOLS.has(step.tool) && step.status === "done").map((step) => step.title);
  if (!changes.length) {
    return `${run.client} looked at the app over MCP without changing it.`;
  }
  return `${run.client} changed the app directly over MCP: ${changes.join("; ")}.`;
};

export const flushExternal = async (appId: string) => {
  const run = runs.get(appId);
  if (!run) {
    return;
  }
  runs.delete(appId);
  if (run.timer) {
    clearTimeout(run.timer);
  }
  await prisma.aiMessage
    .create({ data: { appId, role: "external", content: summary(run), steps: run.steps } })
    .catch((error) => console.error("Failed to save MCP activity", error));
  publishLive(appId, { type: "external-done" });
};

export const externalRun = (appId: string) => {
  const run = runs.get(appId);
  if (!run) {
    return null;
  }
  return { client: run.client, steps: run.steps };
};

const publish = (appId: string, step: AiToolStep) => {
  const run = runs.get(appId);
  if (!run) {
    return;
  }
  const index = run.steps.findIndex((item) => item.id === step.id);
  if (index === -1) {
    run.steps.push(step);
  } else {
    run.steps[index] = step;
  }
  if (run.timer) {
    clearTimeout(run.timer);
  }
  run.timer = setTimeout(() => {
    flushExternal(appId).catch((error) => console.error("Failed to flush MCP activity", error));
  }, IDLE_MS);
  publishLive(appId, { type: "external-step", client: run.client, step });
};

export const trackExternal = (appId: string, user: AuthUser, tool: string, title: string, detail: string | null = null) => {
  if (!user.viaOAuth) {
    return { done: (_title: string, _output: string | null = null) => undefined, fail: (_message: string) => undefined };
  }
  const client = user.oauthClient ?? "MCP client";
  if (!runs.has(appId)) {
    runs.set(appId, { client, steps: [], timer: null });
  }
  const base: AiToolStep = { id: randomUUID(), type: "tool", tool, status: "running", title, detail: clip(detail), output: null };
  publish(appId, base);
  return {
    done: (doneTitle: string, output: string | null = null) => {
      publish(appId, { ...base, status: "done", title: doneTitle, output: clip(output) });
    },
    fail: (message: string) => {
      publish(appId, { ...base, status: "error", output: message });
    },
  };
};
