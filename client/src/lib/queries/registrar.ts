import { queryOptions } from "@tanstack/react-query";
import { api, createKey, unwrap } from "@/lib/api";

export const registrarQuery = () => {
  const query = {
    all: ["registrar"],

    overview: () =>
      queryOptions({
        queryKey: createKey(...query.all, "overview"),
        queryFn: () => unwrap(api.registrar.$get()),
      }),

    search: (q: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "search", q),
        queryFn: () => unwrap(api.registrar.search.$get({ query: { q } })),
        enabled: !!q,
        staleTime: 60_000,
      }),

    order: (id: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "order", id),
        queryFn: () => unwrap(api.registrar.orders[":id"].$get({ param: { id } })),
        enabled: !!id,
      }),

    records: (id: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "records", id),
        queryFn: () => unwrap(api.registrar.domains[":id"].records.$get({ param: { id } })),
        enabled: !!id,
      }),
  };

  return query;
};
