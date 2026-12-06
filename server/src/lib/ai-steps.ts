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

export type AiStreamEvent =
  | { type: "started" }
  | { type: "step"; step: AiStep }
  | { type: "done"; status: "IDLE" | "FAILED"; error: string | null };

export type AiRun = { steps: AiStep[]; emit: (event: AiStreamEvent) => void };

export const upsertStep = (run: AiRun, step: AiStep) => {
  const index = run.steps.findIndex((item) => item.id === step.id);
  if (index === -1) {
    run.steps.push(step);
  } else {
    run.steps[index] = step;
  }
  run.emit({ type: "step", step });
};
