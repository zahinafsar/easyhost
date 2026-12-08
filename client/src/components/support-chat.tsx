import { useEffect, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, Headset, MessageCircle, RotateCcw, SendHorizontal, X } from "lucide-react";
import { toast } from "sonner";
import { Avatar } from "@/components/ui/avatar";
import { Box } from "@/components/ui/box";
import { IconButton } from "@/components/ui/icon-button";
import { Logo } from "@/components/ui/image";
import { Markdown } from "@/components/ui/markdown";
import { Stack } from "@/components/ui/stack";
import { StatusDot } from "@/components/ui/status-dot";
import { Text } from "@/components/ui/text";
import { useAuth } from "@/providers/auth-provider";
import { api, unwrap } from "@/lib/api";
import { supportQuery } from "@/lib/queries/support";
import { cn } from "@/lib/utils";
import { TYPING_TIMEOUT_MS, createTypingSignal } from "@/lib/typing-signal";

type SupportState = Awaited<ReturnType<NonNullable<ReturnType<ReturnType<typeof supportQuery>["chat"]>["queryFn"]>>>;
type Message = NonNullable<SupportState["chat"]>["messages"][number];

const SUGGESTIONS = ["How do I deploy my app?", "Why is my build failing?", "How do I add a custom domain?", "What do the paid plans include?"];

const timeOf = (value: string) => new Date(value).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });

const AGENT_AVATAR = "/support-agent.jpg";

const authorKey = (message: Message) => `${message.role}:${message.authorName ?? ""}`;

const BrandTile = ({ size = "sm" }: { size?: "sm" | "lg" }) => {
  return (
    <span
      className={cn(
        "flex shrink-0 items-center justify-center border border-border bg-surface-2",
        size === "sm" && "size-7 rounded-lg [&_img]:h-3.5",
        size === "lg" && "size-12 rounded-xl [&_img]:h-6",
      )}
    >
      <Logo wordmark={false} size="sm" />
    </span>
  );
};

export const MessageRow = ({ message, previous, viewer = "user" }: { message: Message; previous?: Message; viewer?: "user" | "admin" }) => {
  if (message.role === "system") {
    return (
      <Stack direction="row" align="center" gap={3} className="py-1">
        <span className="h-px flex-1 bg-border" />
        <Text as="span" size="xs" tone="muted" align="center" className="max-w-[75%]">
          {message.content}
        </Text>
        <span className="h-px flex-1 bg-border" />
      </Stack>
    );
  }

  const grouped = !!previous && previous.role !== "system" && authorKey(previous) === authorKey(message);
  let mine = message.role === "user";
  if (viewer === "admin") {
    mine = message.role === "agent" || message.role === "assistant";
  }

  let author = "Reverhost AI";
  if (message.role === "agent") {
    author = message.authorName ?? "Reverhost team";
  }
  if (message.role === "user") {
    author = "Customer";
  }

  let avatar = <BrandTile />;
  if (message.role === "agent") {
    avatar = <Avatar name={author} src={AGENT_AVATAR} size="xs" className="size-7 rounded-lg" />;
  }
  if (message.role === "user") {
    avatar = <Avatar name="Customer" size="xs" className="size-7 rounded-lg" />;
  }

  const bubble = cn(
    "max-w-full rounded-2xl px-3.5 py-2.5 text-sm",
    mine && message.role !== "assistant" && "bg-primary text-primary-foreground [&_[data-slot=markdown]]:text-primary-foreground",
    (!mine || message.role === "assistant") && "border border-border bg-surface-2",
    mine && !grouped && "rounded-tr-md",
    !mine && !grouped && "rounded-tl-md",
  );

  let content = <Markdown>{message.content}</Markdown>;
  if (message.role === "user") {
    content = <span className="whitespace-pre-wrap">{message.content}</span>;
  }
  const body = <Box className={bubble}>{content}</Box>;
  let direction: "row" | "row-reverse" = "row";
  let align: "start" | "end" = "start";
  if (mine) {
    direction = "row-reverse";
    align = "end";
  }

  if (mine && viewer === "user") {
    return (
      <Stack gap={1} align="end" className={cn("ml-12", !grouped && "mt-2")}>
        {body}
        {!grouped && (
          <Text as="span" size="xs" tone="subtle" className="px-1">
            {timeOf(message.createdAt)}
          </Text>
        )}
      </Stack>
    );
  }

  return (
    <Stack direction={direction} gap={2} align="start" className={cn(mine && "ml-12", !mine && "mr-8", !grouped && "mt-2")}>
      <Box className="w-7 shrink-0">{!grouped && avatar}</Box>
      <Stack gap={1} align={align} className="min-w-0">
        {!grouped && (
          <Stack direction="row" align="center" gap={2} className="px-1">
            <Text as="span" size="xs" weight="medium">
              {author}
            </Text>
            <Text as="span" size="xs" tone="subtle">
              {timeOf(message.createdAt)}
            </Text>
          </Stack>
        )}
        {body}
      </Stack>
    </Stack>
  );
};

export const TypingRow = ({ name, src }: { name?: string; src?: string }) => {
  let avatar = <BrandTile />;
  let label = "Assistant is typing";
  if (name) {
    avatar = <Avatar name={name} src={src} size="xs" className="size-7 rounded-lg" />;
    label = `${name} is typing`;
  }
  return (
    <Stack direction="row" gap={2} align="start" className="mt-2">
      {avatar}
      <Box className="flex h-10 items-center gap-1 rounded-2xl rounded-tl-md border border-border bg-surface-2 px-4" aria-label={label}>
        {[0, 150, 300].map((delay) => (
          <span key={delay} className="size-1.5 animate-bounce rounded-full bg-muted-foreground/70" style={{ animationDelay: `${delay}ms` }} />
        ))}
      </Box>
    </Stack>
  );
};

export const SupportChat = () => {
  const queryClient = useQueryClient();
  const { user } = useAuth();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [seenId, setSeenId] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const chatQuery = useQuery(supportQuery().chat());
  const chatKey = supportQuery().chat().queryKey;
  const chat = chatQuery.data?.chat ?? null;
  const messages = chat?.messages ?? [];
  const lastMessage = messages.at(-1);
  const thinking = busy || !!chat?.thinking;
  const aiMode = !chat || chat.mode === "AI";
  const firstName = user?.name.split(" ")[0] ?? "";
  const [agentTyping, setAgentTyping] = useState<string | null>(null);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const signalTyping = useRef(createTypingSignal(() => unwrap(api.support.typing.$post())));
  const live = open || !!chat;

  useEffect(() => {
    if (!live) {
      return;
    }
    const clearTyping = () => {
      if (typingTimer.current) {
        clearTimeout(typingTimer.current);
      }
      setAgentTyping(null);
    };
    const source = new EventSource("/api/support/events", { withCredentials: true });
    let connected = false;
    source.onopen = () => {
      if (connected) {
        queryClient.invalidateQueries({ queryKey: supportQuery().chat().queryKey });
      }
      connected = true;
    };
    source.onmessage = () => {
      clearTyping();
      queryClient.invalidateQueries({ queryKey: supportQuery().chat().queryKey });
    };
    source.addEventListener("typing", (event) => {
      const data = JSON.parse((event as MessageEvent<string>).data) as { typing: { name: string } };
      if (typingTimer.current) {
        clearTimeout(typingTimer.current);
      }
      setAgentTyping(data.typing.name);
      typingTimer.current = setTimeout(() => setAgentTyping(null), TYPING_TIMEOUT_MS);
    });
    return () => {
      source.close();
      clearTyping();
    };
  }, [queryClient, live]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [messages.length, thinking, open, agentTyping]);

  useEffect(() => {
    if (open) {
      inputRef.current?.focus();
    }
  }, [open]);

  const run = async (request: () => Promise<SupportState>) => {
    setBusy(true);
    try {
      queryClient.setQueryData(chatKey, await request());
    } catch (error) {
      toast.error((error as Error).message);
      queryClient.invalidateQueries({ queryKey: chatKey });
    } finally {
      setBusy(false);
    }
  };

  const send = (text: string) => {
    const content = text.trim();
    if (!content || thinking) {
      return;
    }
    setDraft("");
    const now = new Date().toISOString();
    const pending: Message = { id: `pending-${now}`, role: "user", content, authorName: null, createdAt: now };
    queryClient.setQueryData(chatKey, (previous: SupportState | undefined) => {
      if (previous?.chat) {
        return { chat: { ...previous.chat, messages: [...previous.chat.messages, pending] } };
      }
      return { chat: { id: "pending", mode: "AI" as const, closedAt: null, createdAt: now, thinking: true, messages: [pending] } };
    });
    run(() => unwrap(api.support.messages.$post({ json: { content } })));
  };

  const askHuman = () => run(() => unwrap(api.support.human.$post()));

  let status = "AI assistant, replies instantly";
  let tone: "success" | "warning" = "success";
  let agentName: string | null = null;
  if (chat?.mode === "WAITING") {
    status = "Waiting for the Reverhost team";
    tone = "warning";
  }
  if (chat?.mode === "HUMAN") {
    agentName = [...messages].reverse().find((message) => message.role === "agent")?.authorName ?? "Reverhost team";
    status = `${agentName} is in the chat`;
  }
  let toggleLabel = "Open support chat";
  if (open) {
    toggleLabel = "Close support chat";
  }
  const unread = !open && !!lastMessage && lastMessage.id !== seenId && lastMessage.role === "agent";

  return (
    <Box className="fixed right-4 bottom-4 z-50 flex flex-col items-end gap-3">
      {open && (
        <Stack className="h-[min(640px,calc(100dvh-6rem))] w-[min(400px,calc(100vw-2rem))] overflow-hidden rounded-2xl border border-border bg-surface duration-200 animate-in fade-in-0 slide-in-from-bottom-2">
          <Stack direction="row" align="center" gap={3} className="border-b border-border px-4 py-3">
            {agentName && <Avatar name={agentName} src={AGENT_AVATAR} size="sm" className="rounded-xl" />}
            {!agentName && (
              <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-surface-2 [&_img]:h-4.5">
                <Logo wordmark={false} size="sm" />
              </span>
            )}
            <Stack gap={0} className="min-w-0 flex-1">
              <Text as="span" size="sm" weight="medium" truncate>
                Reverhost Support
              </Text>
              <Stack direction="row" align="center" gap={1} className="gap-1.5">
                <StatusDot tone={tone} pulse={chat?.mode === "WAITING"} />
                <Text as="span" size="xs" tone="muted" truncate>
                  {status}
                </Text>
              </Stack>
            </Stack>
            <Stack direction="row" align="center" gap={0}>
              {aiMode && messages.length > 0 && <IconButton icon={Headset} label="Talk to a person" disabled={thinking} onClick={askHuman} />}
              {messages.length > 0 && <IconButton icon={RotateCcw} label="New chat" disabled={thinking} onClick={() => run(() => unwrap(api.support.new.$post()))} />}
              <IconButton icon={X} label="Close" onClick={() => setOpen(false)} />
            </Stack>
          </Stack>

          <Stack ref={listRef} gap={1} className="flex-1 overflow-y-auto px-4 pt-3 pb-4 scrollbar-thin">
            {messages.length === 0 && (
              <Stack gap={5} className="pt-6">
                <Stack gap={3} align="start">
                  <BrandTile size="lg" />
                  <Stack gap={1}>
                    <Text size="lg" weight="medium">
                      Hi {firstName}, how can we help?
                    </Text>
                    <Text size="sm" tone="muted">
                      Ask about deploys, databases, storage, billing or anything else on Reverhost.
                    </Text>
                  </Stack>
                </Stack>
                <Stack gap={2}>
                  {SUGGESTIONS.map((suggestion) => (
                    <button
                      key={suggestion}
                      type="button"
                      className="group flex cursor-pointer items-center justify-between gap-3 rounded-xl border border-border bg-surface px-3.5 py-2.5 text-left text-sm transition-colors hover:border-border-strong hover:bg-surface-2"
                      onClick={() => send(suggestion)}
                    >
                      {suggestion}
                      <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
                    </button>
                  ))}
                  <button
                    type="button"
                    className="group flex cursor-pointer items-center gap-3 rounded-xl border border-dashed border-border px-3.5 py-2.5 text-left text-sm text-muted-foreground transition-colors hover:border-border-strong hover:text-foreground"
                    onClick={askHuman}
                  >
                    <Headset className="size-4 shrink-0" />
                    Talk to a person from the team
                  </button>
                </Stack>
              </Stack>
            )}
            {messages.map((message, index) => (
              <MessageRow key={message.id} message={message} previous={messages[index - 1]} />
            ))}
            {thinking && aiMode && <TypingRow />}
            {agentTyping && !thinking && <TypingRow name={agentTyping} src={AGENT_AVATAR} />}
          </Stack>

          <Box className="border-t border-border p-3">
            <Stack
              direction="row"
              align="end"
              gap={2}
              className="rounded-xl border border-input bg-surface p-1.5 pl-3.5 transition-[border-color,box-shadow] focus-within:border-accent-green/60 focus-within:ring-[3px] focus-within:ring-ring/40 dark:bg-surface-2"
            >
              <textarea
                ref={inputRef}
                value={draft}
                rows={1}
                maxLength={4000}
                placeholder="Write a message"
                aria-label="Message"
                className="field-sizing-content max-h-32 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-muted-foreground/80"
                onChange={(event) => {
                  setDraft(event.target.value);
                  if (chat && chat.id !== "pending" && event.target.value.trim()) {
                    signalTyping.current();
                  }
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    send(draft);
                  }
                }}
              />
              <IconButton icon={SendHorizontal} label="Send" variant="default" size="sm" tooltip={false} disabled={!draft.trim() || thinking} onClick={() => send(draft)} />
            </Stack>
          </Box>
        </Stack>
      )}
      <button
        type="button"
        aria-label={toggleLabel}
        className="relative flex size-12 cursor-pointer items-center justify-center rounded-2xl border border-transparent bg-primary text-primary-foreground transition-colors hover:bg-primary/88"
        onClick={() => {
          setSeenId(lastMessage?.id ?? null);
          setOpen(!open);
        }}
      >
        <MessageCircle className={cn("absolute size-5 transition-all duration-200", open && "scale-50 rotate-90 opacity-0")} />
        <X className={cn("absolute size-5 transition-all duration-200", !open && "scale-50 -rotate-90 opacity-0")} />
        {unread && <span className="absolute -top-1 -right-1 size-3 rounded-full border-2 border-background bg-accent-green" />}
      </button>
    </Box>
  );
};
