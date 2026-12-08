import { EventEmitter } from "node:events";
import { generateText, isStepCount, tool, type ModelMessage } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { z } from "zod";
import type { Prisma, SupportChat, SupportMessage } from "@prisma/client";
import { prisma } from "./prisma.js";
import { env } from "./env.js";
import { LIMITS } from "./limits.js";
import { sendSupportWaitingEmail } from "./email.js";
import { supportKnowledge } from "./support-knowledge.js";

const MODEL_ID = "gemini-3.5-flash-lite";
const MAX_STEPS = 3;
const HISTORY_SIZE = 30;

const google = createGoogleGenerativeAI({ apiKey: env.googleAiApiKey });

type SupportUser = { id: string; name: string; email: string };
type ChatRef = Pick<SupportChat, "id" | "userId">;

export const SUPPORT_AGENT_NAME = "Zahin Afsar";

export const SUPPORT_BUSY = "Wait for the assistant to reply";

const LIMIT_REACHED = "You have reached today's limit for the AI assistant. Come back tomorrow, or tap **Ask human agent** to talk to the Reverhost team.";

const events = new EventEmitter();
events.setMaxListeners(0);

const running = new Set<string>();

type SupportEvent = { chatId: string; typing?: { from: "user" } | { from: "agent"; name: string } };

const notify = (chat: ChatRef) => {
  events.emit(`user:${chat.userId}`, { chatId: chat.id });
  events.emit("admin", { chatId: chat.id });
};

export const notifyAdmins = (chatId: string) => {
  events.emit("admin", { chatId });
};

export const unreadForAdmins = async () => {
  const rows = await prisma.$queryRaw<{ count: bigint; latest: Date | null }[]>`
    SELECT count(*) AS count, max(c."lastMessageAt") AS latest FROM support_chats c
    WHERE c."closedAt" IS NULL
      AND c.mode IN ('WAITING', 'HUMAN')
      AND (
        (c.mode = 'WAITING' AND (c."adminReadAt" IS NULL OR c."lastMessageAt" > c."adminReadAt"))
        OR EXISTS (
          SELECT 1 FROM support_messages m
          WHERE m."chatId" = c.id AND m.role = 'user' AND (c."adminReadAt" IS NULL OR m."createdAt" > c."adminReadAt")
        )
      )`;
  return { count: Number(rows[0]?.count ?? 0), latest: rows[0]?.latest ?? null };
};

export const notifyTyping = (chat: ChatRef, from: "user" | "agent") => {
  if (from === "agent") {
    events.emit(`user:${chat.userId}`, { chatId: chat.id, typing: { from, name: SUPPORT_AGENT_NAME } });
    return;
  }
  events.emit("admin", { chatId: chat.id, typing: { from } });
};

export const subscribeSupport = (key: "admin" | `user:${string}`, listener: (event: SupportEvent) => void) => {
  events.on(key, listener);
  return () => {
    events.off(key, listener);
  };
};

export const serializeMessage = (message: SupportMessage) => {
  let authorName: string | null = null;
  if (message.role === "agent") {
    authorName = SUPPORT_AGENT_NAME;
  }
  return {
    id: message.id,
    role: message.role,
    content: message.content,
    authorName,
    createdAt: message.createdAt,
  };
};

export const chatState = async (chatId: string) => {
  const chat = await prisma.supportChat.findUniqueOrThrow({
    where: { id: chatId },
    include: { messages: { orderBy: { createdAt: "asc" } } },
  });
  return {
    id: chat.id,
    mode: chat.mode,
    closedAt: chat.closedAt,
    createdAt: chat.createdAt,
    thinking: running.has(chat.id),
    messages: chat.messages.map(serializeMessage),
  };
};

export const isThinking = (chatId: string) => running.has(chatId);

export const openChat = (userId: string) => prisma.supportChat.findFirst({ where: { userId, closedAt: null }, orderBy: { createdAt: "desc" } });

export const addMessage = async (chat: ChatRef, data: { role: string; content: string }) => {
  const message = await prisma.supportMessage.create({ data: { chatId: chat.id, ...data } });
  await prisma.supportChat.update({ where: { id: chat.id }, data: { lastMessageAt: message.createdAt } });
  notify(chat);
  return message;
};

export const setMode = async (chat: ChatRef, mode: SupportChat["mode"], note: string) => {
  await prisma.supportChat.update({ where: { id: chat.id }, data: { mode } });
  await addMessage(chat, { role: "system", content: note });
};

export const closeChat = async (chat: ChatRef, note: string) => {
  await addMessage(chat, { role: "system", content: note });
  await prisma.supportChat.update({ where: { id: chat.id }, data: { closedAt: new Date(), mode: "AI" } });
  notify(chat);
};

const startOfDay = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

export const aiLimitReached = async (userId: string) => {
  const used = await prisma.supportMessage.count({
    where: { role: "assistant", createdAt: { gte: startOfDay() }, content: { not: LIMIT_REACHED }, chat: { userId } },
  });
  return used >= LIMITS.supportAiRepliesPerDay;
};

export const replyLimitReached = (chat: ChatRef) => addMessage(chat, { role: "assistant", content: LIMIT_REACHED });

export const handOff = async (chat: ChatRef, user: SupportUser, summary: string) => {
  await setMode(chat, "WAITING", "A member of the Reverhost team has been notified and will reply here.");
  const admins = await prisma.user.findMany({ where: { role: "ADMIN", blocked: false }, select: { email: true } });
  await Promise.all(
    admins.map((admin) =>
      sendSupportWaitingEmail(admin.email, user, summary, chat.id).catch((error) => {
        console.error("Failed to send support waiting email", error);
      }),
    ),
  );
};

export const recentUserMessages = async (chatId: string) => {
  const messages = await prisma.supportMessage.findMany({ where: { chatId, role: "user" }, orderBy: { createdAt: "desc" }, take: 5 });
  if (!messages.length) {
    return "The user has not described the issue yet.";
  }
  return messages
    .reverse()
    .map((message) => `- ${message.content}`)
    .join("\n");
};

const INSTRUCTIONS = `You are the Reverhost support assistant in the Reverhost dashboard chat. You answer basic questions about Reverhost: plans, apps, deploys, Dockerfiles, databases, storage, domains, GitHub, the CLI, the AI builder and billing. You can also answer general developer questions when they relate to hosting an app on Reverhost. Politely decline unrelated topics.

Style: short, friendly, concrete. Plain sentences, markdown only for code, commands and short lists. Never use em dashes. Never invent features, prices or limits: use only the product knowledge below. If you do not know, say so and offer a human agent. You are an AI; never pretend to be a person. You cannot see or change the user's account; tell them where in the dashboard to look.

Human agent:
- When a note says the user asked for a human agent and the user has not described the problem yet, ask them to describe it first. Do not hand off yet.
- If you can answer it, answer it.
- Call handoff_to_human only when the issue needs the Reverhost team: refunds or billing disputes, blocked or suspended accounts, platform bugs or outages, lost data, anything about their specific account you cannot answer, or when the user still wants a person after you tried once. Write a clear summary for the team.

${supportKnowledge()}`;

const toModelMessages = (messages: SupportMessage[]): ModelMessage[] => {
  return messages.map((message): ModelMessage => {
    if (message.role === "user") {
      return { role: "user", content: message.content };
    }
    if (message.role === "assistant") {
      return { role: "assistant", content: message.content };
    }
    if (message.role === "agent") {
      return { role: "assistant", content: `(Reply written by ${SUPPORT_AGENT_NAME}) ${message.content}` };
    }
    return { role: "user", content: `(System note: ${message.content})` };
  });
};

export const runSupportAi = async (chatId: string, user: SupportUser) => {
  if (running.has(chatId)) {
    return;
  }
  running.add(chatId);
  const chat = await prisma.supportChat.findUniqueOrThrow({ where: { id: chatId } });
  notify(chat);
  try {
    const history = await prisma.supportMessage.findMany({ where: { chatId }, orderBy: { createdAt: "desc" }, take: HISTORY_SIZE });
    const outcome: { handoff: string | null; message: string } = { handoff: null, message: "" };

    const result = await generateText({
      model: google(MODEL_ID),
      instructions: `${INSTRUCTIONS}\n\nThe user is ${user.name}. Today is ${new Date().toISOString().slice(0, 10)}.`,
      messages: toModelMessages(history.reverse()),
      stopWhen: [isStepCount(MAX_STEPS), () => outcome.handoff !== null],
      tools: {
        handoff_to_human: tool({
          description: "Hand the chat to the Reverhost team and email them. Only when the issue needs a person.",
          inputSchema: z.object({
            summary: z.string().describe("What the user needs and what was tried, for the team"),
            message: z.string().describe("One short sentence telling the user a person will reply here"),
          }),
          execute: async ({ summary, message }) => {
            outcome.handoff = summary;
            outcome.message = message;
            return { ok: true };
          },
        }),
      },
    });

    let content = result.steps
      .map((step) => step.text.trim())
      .filter(Boolean)
      .join("\n\n");
    if (!content) {
      content = outcome.message;
    }
    if (!content) {
      content = "Sorry, I could not come up with an answer. Try asking in a different way, or ask for a human agent.";
    }
    await addMessage(chat, { role: "assistant", content });
    if (outcome.handoff) {
      await handOff(chat, user, outcome.handoff);
    }
  } catch (error) {
    console.error("Support AI failed", error);
    await addMessage(chat, { role: "assistant", content: "Sorry, something went wrong on my side. Try again in a moment, or ask for a human agent." });
  } finally {
    running.delete(chatId);
    notify(chat);
  }
};

export const adminChatWhere = (filter: "open" | "waiting" | "closed" | "all"): Prisma.SupportChatWhereInput => {
  if (filter === "open") {
    return { closedAt: null, OR: [{ mode: { not: "AI" } }, { messages: { some: { role: "user" } } }] };
  }
  if (filter === "waiting") {
    return { closedAt: null, mode: { in: ["WAITING", "HUMAN"] } };
  }
  if (filter === "closed") {
    return { closedAt: { not: null } };
  }
  return {};
};
