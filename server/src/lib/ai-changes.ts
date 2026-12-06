import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { prisma } from "./prisma.js";
import type { AiToolStep } from "./ai-steps.js";
import type { AuthUser } from "./auth.js";

const MAX_DETAIL = 20_000;
const CHANGING_TOOLS = new Set(["write_file", "edit_file", "delete_file", "install_packages", "connect_database", "connect_storage"]);

const changes = new EventEmitter();
changes.setMaxListeners(0);

const clip = (value: string | null) => {
  if (value === null || value.length <= MAX_DETAIL) {
    return value;
  }
  return `${value.slice(0, MAX_DETAIL)}\n[... truncated]`;
};

const summary = (client: string, steps: AiToolStep[]) => {
  const changed = steps.filter((step) => CHANGING_TOOLS.has(step.tool)).map((step) => step.title);
  if (!changed.length) {
    return `${client} looked at the app over MCP without changing it.`;
  }
  return `${client} changed the app directly over MCP: ${changed.join("; ")}.`;
};

export const recordMcpStep = async (appId: string, user: AuthUser, tool: string, title: string, detail: string | null = null) => {
  if (!user.viaOAuth) {
    return;
  }
  const client = user.oauthClient ?? "MCP client";
  const step: AiToolStep = { id: randomUUID(), type: "tool", tool, status: "done", title, detail: clip(detail), output: null };
  await prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM apps WHERE id = ${appId} FOR UPDATE`;
    const last = await tx.aiMessage.findFirst({ where: { appId }, orderBy: { createdAt: "desc" } });
    if (last?.role === "external") {
      const steps = [...(last.steps as AiToolStep[]), step];
      await tx.aiMessage.update({ where: { id: last.id }, data: { steps, content: summary(client, steps) } });
      return;
    }
    await tx.aiMessage.create({ data: { appId, role: "external", content: summary(client, [step]), steps: [step] } });
  });
  changes.emit(appId, step);
};

export const subscribeChanges = (appId: string, listener: (step: AiToolStep) => void) => {
  changes.on(appId, listener);
  return () => {
    changes.off(appId, listener);
  };
};
