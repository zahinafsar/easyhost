import { EventEmitter } from "node:events";

export type AiTextStep = { id: string; type: "text"; text: string };
export type AiToolStep = {
  id: string;
  type: "tool";
  tool: string;
  status: "running" | "done" | "error";
  title: string;
  detail: string | null;
  output: string | null;
};
export type AiQuestion = { id: string; text: string; options: string[] };
export type AiQuestionsStep = {
  id: string;
  type: "questions";
  questions: AiQuestion[];
  answers: Record<string, string> | null;
};
export type AiPlanStep = {
  id: string;
  type: "plan";
  summary: string;
  items: string[];
  frontend: boolean;
  database: boolean;
  storage: boolean;
  status: "pending" | "approved" | "changes";
};
export type AiThemeStep = { id: string; type: "theme"; chosen: string | null };
export type AiInteractiveStep = AiQuestionsStep | AiPlanStep | AiThemeStep;
export type AiStep = AiTextStep | AiToolStep | AiInteractiveStep;

export type AiLiveEvent =
  | { type: "step"; step: AiStep }
  | { type: "done"; status: "IDLE" | "FAILED"; error: string | null }
  | { type: "external-step"; client: string; step: AiToolStep }
  | { type: "external-done" };

type Session = { appId: string; steps: AiStep[] };

const channels = new Map<string, EventEmitter>();
const sessions = new Map<string, Session>();

const channel = (appId: string) => {
  let emitter = channels.get(appId);
  if (!emitter) {
    emitter = new EventEmitter();
    emitter.setMaxListeners(50);
    channels.set(appId, emitter);
  }
  return emitter;
};

export const publishLive = (appId: string, event: AiLiveEvent) => {
  channels.get(appId)?.emit("event", event);
};

export const startLiveSession = (appId: string) => {
  const session: Session = { appId, steps: [] };
  sessions.set(appId, session);
  return session;
};

export const liveSession = (appId: string) => sessions.get(appId) ?? null;

export const upsertStep = (session: Session, step: AiStep) => {
  const index = session.steps.findIndex((item) => item.id === step.id);
  if (index === -1) {
    session.steps.push(step);
  } else {
    session.steps[index] = step;
  }
  publishLive(session.appId, { type: "step", step });
};

export const endLiveSession = (appId: string, status: "IDLE" | "FAILED", error: string | null) => {
  if (!sessions.has(appId)) {
    return;
  }
  sessions.delete(appId);
  publishLive(appId, { type: "done", status, error });
};

export const subscribeLive = (appId: string, listener: (event: AiLiveEvent) => void) => {
  const emitter = channel(appId);
  emitter.on("event", listener);
  return () => {
    emitter.off("event", listener);
    if (!emitter.listenerCount("event")) {
      channels.delete(appId);
    }
  };
};
