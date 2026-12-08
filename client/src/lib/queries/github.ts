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

    repos: (installationId: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "repos", installationId),
        queryFn: () => unwrap(api.github.installations[":installationId"].repos.$get({ param: { installationId } })),
        enabled: Boolean(installationId),
      }),

    branches: (installationId: string, repo: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "branches", installationId, repo),
        queryFn: () => unwrap(api.github.installations[":installationId"].branches.$get({ param: { installationId }, query: { repo } })),
        enabled: Boolean(installationId && repo),
      }),
  };

  return query;
};
