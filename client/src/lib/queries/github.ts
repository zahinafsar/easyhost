import { queryOptions } from "@tanstack/react-query";
import { api, createKey, unwrap } from "@/lib/api";

export const githubQuery = () => {
  const query = {
    all: ["github"],

    account: (returnTo: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "account", returnTo),
        queryFn: () => unwrap(api.github.$get({ query: { returnTo } })),
      }),

    repos: () =>
      queryOptions({
        queryKey: createKey(...query.all, "repos"),
        queryFn: () => unwrap(api.github.repos.$get()),
      }),

    branches: (repo: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "branches", repo),
        queryFn: () => unwrap(api.github.branches.$get({ query: { repo } })),
        enabled: Boolean(repo),
      }),
  };

  return query;
};
