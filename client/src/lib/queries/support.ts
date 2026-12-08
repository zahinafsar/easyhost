import { queryOptions } from "@tanstack/react-query";
import { api, createKey, unwrap } from "@/lib/api";

export type SupportFilter = "open" | "waiting" | "closed" | "all";

export const supportQuery = () => {
  const query = {
    all: ["support"],

    chat: () =>
      queryOptions({
        queryKey: createKey(...query.all, "chat"),
        queryFn: () => unwrap(api.support.$get()),
      }),

    adminList: (filter: SupportFilter) =>
      queryOptions({
        queryKey: createKey(...query.all, "admin", "list", { filter }),
        queryFn: () => unwrap(api.admin.support.$get({ query: { filter } })),
        placeholderData: (previous) => previous,
      }),

    adminUnread: () =>
      queryOptions({
        queryKey: createKey(...query.all, "admin", "unread"),
        queryFn: () => unwrap(api.admin.support.unread.$get()),
      }),

    adminChat: (id: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "admin", "chat", id),
        queryFn: () => unwrap(api.admin.support[":id"].$get({ param: { id } })),
      }),
  };

  return query;
};
