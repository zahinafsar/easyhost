import { useEffect, useRef, useState } from "react";
import { useOutletContext, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, Bot, Headset, Inbox, Lock, SendHorizontal } from "lucide-react";
import { Avatar } from "@/components/ui/avatar";
import { Box } from "@/components/ui/box";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { IconButton } from "@/components/ui/icon-button";
import { Link } from "@/components/ui/link";
import { Pill } from "@/components/ui/pill";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Skeleton } from "@/components/ui/skeleton";
import { Stack } from "@/components/ui/stack";
import { Text } from "@/components/ui/text";
import { formatRelative, type AdminOutletContext } from "@/components/admin-layout";
import { MessageRow, TypingRow } from "@/components/support-chat";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { api, unwrap } from "@/lib/api";
import { supportQuery, type SupportFilter } from "@/lib/queries/support";
import { cn } from "@/lib/utils";
import { createTypingSignal } from "@/lib/typing-signal";

const FILTERS: { value: SupportFilter; label: string }[] = [
  { value: "open", label: "Open" },
  { value: "waiting", label: "Waiting" },
  { value: "closed", label: "Closed" },
  { value: "all", label: "All" },
];

const MODES = {
  AI: { label: "AI", tone: "muted" },
  WAITING: { label: "Waiting", tone: "warning" },
  HUMAN: { label: "With you", tone: "success" },
} as const;

const ModePill = ({ mode, closed }: { mode: keyof typeof MODES; closed: boolean }) => {
  if (closed) {
    return (
      <Pill size="sm" tone="muted">
        Closed
      </Pill>
    );
  }
  return (
    <Pill size="sm" tone={MODES[mode].tone}>
      {MODES[mode].label}
    </Pill>
  );
};

const Conversation = ({ id, customerTyping, onBack }: { id: string; customerTyping: boolean; onBack: () => void }) => {
  const [draft, setDraft] = useState("");
  const signalTyping = useRef(createTypingSignal(() => unwrap(api.admin.support[":id"].typing.$post({ param: { id } }))));
  const listRef = useRef<HTMLDivElement>(null);
  const detail = useQuery(supportQuery().adminChat(id));
  const chat = detail.data?.chat;
  const invalidate = [supportQuery().all];

  const reply = useApiMutation({
    mutationFn: (content: string) => unwrap(api.admin.support[":id"].messages.$post({ param: { id }, json: { content } })),
    invalidate,
    onSuccess: () => setDraft(""),
  });

  const setMode = useApiMutation({
    mutationFn: (mode: "AI" | "HUMAN") => unwrap(api.admin.support[":id"].mode.$post({ param: { id }, json: { mode } })),
    invalidate,
  });

  const close = useApiMutation({
    mutationFn: () => unwrap(api.admin.support[":id"].close.$post({ param: { id } })),
    invalidate,
    success: "Chat closed",
  });

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: "smooth" });
  }, [chat?.messages.length, chat?.thinking, customerTyping]);

  if (!detail.data || !chat) {
    return (
      <Stack gap={3} className="p-5">
        <Skeleton className="h-12" />
        <Skeleton className="h-24 w-2/3" />
        <Skeleton className="ml-auto h-16 w-1/2" />
      </Stack>
    );
  }

  const send = () => {
    const content = draft.trim();
    if (!content || reply.isPending) {
      return;
    }
    reply.mutate(content);
  };

  const closed = !!chat.closedAt;
  const { user } = detail.data;

  return (
    <Stack className="h-full min-h-0">
      <Stack direction="row" align="center" gap={3} className="border-b border-border px-4 py-3">
        <IconButton icon={ArrowLeft} label="Back to chats" className="md:hidden" tooltip={false} onClick={onBack} />
        <Avatar name={user.name} size="sm" className="rounded-lg" />
        <Stack gap={0} className="min-w-0 flex-1">
          <Link to={`/admin/users/${user.id}`} variant="plain" className="truncate text-sm font-medium hover:underline">
            {user.name}
          </Link>
          <Text as="span" size="xs" tone="muted" truncate>
            {user.email}
          </Text>
        </Stack>
        <ModePill mode={chat.mode} closed={closed} />
        {!closed && chat.mode !== "AI" && (
          <Button size="sm" variant="secondary" loading={setMode.isPending} onClick={() => setMode.mutate("AI")}>
            <Bot />
            Hand back to AI
          </Button>
        )}
        {!closed && chat.mode === "AI" && (
          <Button size="sm" variant="secondary" loading={setMode.isPending} onClick={() => setMode.mutate("HUMAN")}>
            <Headset />
            Take over
          </Button>
        )}
        {!closed && <IconButton icon={Lock} label="Close chat" disabled={close.isPending} onClick={() => close.mutate(undefined)} />}
      </Stack>

      <Stack ref={listRef} gap={1} className="min-h-0 flex-1 overflow-y-auto px-4 py-4 scrollbar-thin">
        {chat.messages.map((message, index) => (
          <MessageRow key={message.id} message={message} previous={chat.messages[index - 1]} viewer="admin" />
        ))}
        {chat.thinking && <TypingRow />}
        {customerTyping && !chat.thinking && <TypingRow name={detail.data.user.name} />}
      </Stack>

      {!closed && (
        <Box className="border-t border-border p-3">
          <Stack
            direction="row"
            align="end"
            gap={2}
            className="rounded-xl border border-input bg-surface p-1.5 pl-3.5 transition-[border-color,box-shadow] focus-within:border-accent-green/60 focus-within:ring-[3px] focus-within:ring-ring/40 dark:bg-surface-2"
          >
            <textarea
              value={draft}
              rows={1}
              maxLength={4000}
              placeholder="Write a reply"
              aria-label="Reply"
              className="field-sizing-content max-h-40 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm outline-none placeholder:text-muted-foreground/80"
              onChange={(event) => {
                setDraft(event.target.value);
                if (event.target.value.trim()) {
                  signalTyping.current();
                }
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !event.shiftKey) {
                  event.preventDefault();
                  send();
                }
              }}
            />
            <IconButton icon={SendHorizontal} label="Send" variant="default" size="sm" tooltip={false} disabled={!draft.trim() || reply.isPending} onClick={send} />
          </Stack>
        </Box>
      )}
    </Stack>
  );
};

export const AdminSupportPage = () => {
  const [params, setParams] = useSearchParams();
  const filter = (params.get("filter") as SupportFilter | null) ?? "open";
  const selected = params.get("chat");
  const list = useQuery(supportQuery().adminList(filter));
  const { typing } = useOutletContext<AdminOutletContext>();

  const update = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries(changes)) {
      if (value === null) {
        next.delete(key);
      } else {
        next.set(key, value);
      }
    }
    setParams(next, { replace: true });
  };

  return (
    <Box className="grid min-h-0 flex-1 grid-cols-1 overflow-hidden rounded-xl border border-border bg-card md:grid-cols-[320px_minmax(0,1fr)]">
      <Stack className={cn("min-h-0 border-border md:border-r", selected && "hidden md:flex")}>
        <Box className="border-b border-border p-3">
          <SegmentedControl size="sm" aria-label="Filter chats" value={filter} onValueChange={(value) => update({ filter: value, chat: null })} options={FILTERS} className="w-full [&>*]:flex-1" />
        </Box>
        <Box className="min-h-0 flex-1 overflow-y-auto scrollbar-thin">
          {list.isLoading && (
            <Stack gap={2} className="p-3">
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
              <Skeleton className="h-14" />
            </Stack>
          )}
          {list.data?.chats.length === 0 && <EmptyState size="sm" icon={Inbox} title="No chats" />}
          {list.data?.chats.map((chat) => (
            <button
              key={chat.id}
              type="button"
              className={cn("flex w-full cursor-pointer gap-3 border-b border-border px-3 py-3 text-left transition-colors hover:bg-surface-2", selected === chat.id && "bg-surface-2")}
              onClick={() => update({ chat: chat.id })}
            >
              <Avatar name={chat.user.name} size="sm" className="rounded-lg" />
              <Stack gap={1} className="min-w-0 flex-1">
                <Stack direction="row" align="center" justify="between" gap={2}>
                  <Text as="span" size="sm" weight="medium" truncate>
                    {chat.user.name}
                  </Text>
                  <Stack direction="row" align="center" gap={2} className="shrink-0">
                    {chat.unread && <span className="size-2 rounded-full bg-accent-green" aria-label="Unread" />}
                    <ModePill mode={chat.mode} closed={!!chat.closedAt} />
                  </Stack>
                </Stack>
                <Stack direction="row" align="center" justify="between" gap={2}>
                  {typing[chat.id] && (
                    <Text as="span" size="xs" className="text-accent-green">
                      Typing
                    </Text>
                  )}
                  {!typing[chat.id] && (
                    <Text as="span" size="xs" tone="muted" truncate>
                      {chat.lastMessage?.content ?? "No messages"}
                    </Text>
                  )}
                  <Text as="span" size="xs" tone="subtle" className="shrink-0">
                    {formatRelative(chat.lastMessageAt)}
                  </Text>
                </Stack>
              </Stack>
            </button>
          ))}
        </Box>
      </Stack>

      <Box className={cn("min-h-0", !selected && "hidden md:block")}>
        {selected && <Conversation key={selected} id={selected} customerTyping={!!typing[selected]} onBack={() => update({ chat: null })} />}
        {!selected && (
          <Stack align="center" justify="center" className="h-full">
            <EmptyState icon={Inbox} title="Pick a chat" />
          </Stack>
        )}
      </Box>
    </Box>
  );
};
