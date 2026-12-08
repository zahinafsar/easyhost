import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { Context } from "hono";
import { prisma } from "../lib/prisma.js";
import { validate } from "../lib/validator.js";
import { adminSupportModeSchema, adminSupportQuerySchema, supportMessageSchema } from "../lib/validations.js";
import {
  SUPPORT_AGENT_NAME,
  SUPPORT_BUSY,
  addMessage,
  adminChatWhere,
  aiLimitReached,
  chatState,
  closeChat,
  handOff,
  isThinking,
  openChat,
  recentUserMessages,
  replyLimitReached,
  runSupportAi,
  serializeMessage,
  notifyAdmins,
  notifyTyping,
  unreadForAdmins,
  setMode,
  subscribeSupport,
} from "../lib/support.js";
import { audit } from "../lib/audit.js";
import { requireUser } from "../middleware/require-user.js";
import { requireAdmin } from "../middleware/require-admin.js";
import type { UserEnv } from "../lib/types.js";

const stream = (c: Context, key: "admin" | `user:${string}`) => {
  c.header("X-Accel-Buffering", "no");
  return streamSSE(c, async (output) => {
    const unsubscribe = subscribeSupport(key, (event) => {
      if (event.typing) {
        output.writeSSE({ event: "typing", data: JSON.stringify(event) }).catch(() => undefined);
        return;
      }
      output.writeSSE({ data: event.chatId }).catch(() => undefined);
    });
    output.onAbort(unsubscribe);
    while (!output.aborted) {
      await output.sleep(25_000);
      await output.writeSSE({ event: "ping", data: "" });
    }
    unsubscribe();
  });
};

const ensureChat = async (userId: string) => {
  const chat = await openChat(userId);
  if (chat) {
    return chat;
  }
  return prisma.supportChat.create({ data: { userId } });
};

export const supportRoutes = new Hono<UserEnv>()
  .use(requireUser)
  .get("/", async (c) => {
    const chat = await openChat(c.get("user").id);
    if (!chat) {
      return c.json({ chat: null });
    }
    return c.json({ chat: await chatState(chat.id) });
  })
  .get("/events", (c) => stream(c, `user:${c.get("user").id}`))
  .post("/messages", validate("json", supportMessageSchema), async (c) => {
    const user = c.get("user");
    const chat = await ensureChat(user.id);
    if (isThinking(chat.id)) {
      return c.json({ error: SUPPORT_BUSY }, 409);
    }
    await addMessage(chat, { role: "user", content: c.req.valid("json").content });
    if (chat.mode === "AI") {
      if (await aiLimitReached(user.id)) {
        await replyLimitReached(chat);
      } else {
        await runSupportAi(chat.id, user);
      }
    }
    return c.json({ chat: await chatState(chat.id) });
  })
  .post("/human", async (c) => {
    const user = c.get("user");
    const chat = await ensureChat(user.id);
    if (chat.mode !== "AI") {
      return c.json({ chat: await chatState(chat.id) });
    }
    if (isThinking(chat.id)) {
      return c.json({ error: SUPPORT_BUSY }, 409);
    }
    await addMessage(chat, { role: "system", content: "You asked to talk to a human agent." });
    if (await aiLimitReached(user.id)) {
      await handOff(chat, user, await recentUserMessages(chat.id));
    } else {
      await runSupportAi(chat.id, user);
    }
    return c.json({ chat: await chatState(chat.id) });
  })
  .post("/typing", async (c) => {
    const user = c.get("user");
    const chat = await openChat(user.id);
    if (chat) {
      notifyTyping(chat, "user");
    }
    return c.json({ ok: true });
  })
  .post("/new", async (c) => {
    const chat = await openChat(c.get("user").id);
    if (chat) {
      await closeChat(chat, "You started a new chat.");
    }
    return c.json({ chat: null });
  });

const findChat = (id: string) => prisma.supportChat.findUnique({ where: { id }, include: { user: { select: { id: true, name: true, email: true } } } });

const isUnread = (chat: { mode: string; closedAt: Date | null; adminReadAt: Date | null; lastMessageAt: Date }, last: { role: string; createdAt: Date } | null) => {
  if (chat.closedAt || !last) {
    return false;
  }
  if (chat.adminReadAt && chat.adminReadAt >= last.createdAt) {
    return false;
  }
  return last.role === "user" || chat.mode === "WAITING";
};

export const adminSupportRoutes = new Hono<UserEnv>()
  .use(requireAdmin)
  .get("/events", (c) => stream(c, "admin"))
  .get("/unread", async (c) => c.json(await unreadForAdmins()))
  .get("/", validate("query", adminSupportQuerySchema), async (c) => {
    const { filter } = c.req.valid("query");
    const chats = await prisma.supportChat.findMany({
      where: adminChatWhere(filter),
      orderBy: { lastMessageAt: "desc" },
      take: 100,
      include: {
        user: { select: { id: true, name: true, email: true } },
        messages: { orderBy: { createdAt: "desc" }, take: 1 },
      },
    });
    return c.json({
      chats: chats.map((chat) => {
        const last = chat.messages[0] ?? null;
        return {
          id: chat.id,
          mode: chat.mode,
          closedAt: chat.closedAt,
          lastMessageAt: chat.lastMessageAt,
          user: chat.user,
          lastMessage: last && serializeMessage(last),
          unread: isUnread(chat, last),
        };
      }),
    });
  })
  .get("/:id", async (c) => {
    const chat = await findChat(c.req.param("id"));
    if (!chat) {
      return c.json({ error: "Chat not found" }, 404);
    }
    if (!chat.adminReadAt || chat.adminReadAt < chat.lastMessageAt) {
      await prisma.supportChat.update({ where: { id: chat.id }, data: { adminReadAt: new Date() } });
      notifyAdmins(chat.id);
    }
    return c.json({
      user: chat.user,
      chat: await chatState(chat.id),
    });
  })
  .post("/:id/typing", async (c) => {
    const chat = await prisma.supportChat.findUnique({ where: { id: c.req.param("id") }, select: { id: true, userId: true, closedAt: true } });
    if (!chat) {
      return c.json({ error: "Chat not found" }, 404);
    }
    if (!chat.closedAt) {
      notifyTyping(chat, "agent");
    }
    return c.json({ ok: true });
  })
  .post("/:id/messages", validate("json", supportMessageSchema), async (c) => {
    const chat = await findChat(c.req.param("id"));
    if (!chat) {
      return c.json({ error: "Chat not found" }, 404);
    }
    if (chat.closedAt) {
      return c.json({ error: "This chat is closed" }, 409);
    }
    if (chat.mode !== "HUMAN") {
      await prisma.supportChat.update({ where: { id: chat.id }, data: { mode: "HUMAN" } });
    }
    await addMessage(chat, { role: "agent", content: c.req.valid("json").content });
    await prisma.supportChat.update({ where: { id: chat.id }, data: { adminReadAt: new Date() } });
    return c.json({ user: chat.user, chat: await chatState(chat.id) });
  })
  .post("/:id/mode", validate("json", adminSupportModeSchema), async (c) => {
    const admin = c.get("user");
    const { mode } = c.req.valid("json");
    const chat = await findChat(c.req.param("id"));
    if (!chat) {
      return c.json({ error: "Chat not found" }, 404);
    }
    if (chat.closedAt) {
      return c.json({ error: "This chat is closed" }, 409);
    }
    if (chat.mode === mode) {
      return c.json({ user: chat.user, chat: await chatState(chat.id) });
    }
    if (mode === "AI") {
      await setMode(chat, "AI", "The Reverhost team handed this chat back to the AI assistant.");
      await audit(admin, "support.return_to_ai", { type: "support", id: chat.id, label: chat.user.email });
    } else {
      await setMode(chat, "HUMAN", `${SUPPORT_AGENT_NAME} from the Reverhost team joined the chat.`);
      await audit(admin, "support.take_over", { type: "support", id: chat.id, label: chat.user.email });
    }
    return c.json({ user: chat.user, chat: await chatState(chat.id) });
  })
  .post("/:id/close", async (c) => {
    const admin = c.get("user");
    const chat = await findChat(c.req.param("id"));
    if (!chat) {
      return c.json({ error: "Chat not found" }, 404);
    }
    if (chat.closedAt) {
      return c.json({ user: chat.user, chat: await chatState(chat.id) });
    }
    await closeChat(chat, "The Reverhost team closed this chat. Send a message to start a new one.");
    await audit(admin, "support.close", { type: "support", id: chat.id, label: chat.user.email });
    return c.json({ user: chat.user, chat: await chatState(chat.id) });
  });
