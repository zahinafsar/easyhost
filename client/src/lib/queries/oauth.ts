import { queryOptions } from "@tanstack/react-query";
import { api, createKey, unwrap } from "@/lib/api";

export const oauthQuery = () => {
  const query = {
    all: ["oauth"],

    connections: () =>
      queryOptions({
        queryKey: createKey(...query.all, "connections"),
        queryFn: () => unwrap(api.oauth.connections.$get()),
      }),

    client: (clientId: string, redirectUri: string) =>
      queryOptions({
        queryKey: createKey(...query.all, "client", clientId, redirectUri),
        queryFn: () => unwrap(api.oauth.authorize.$get({ query: { client_id: clientId, redirect_uri: redirectUri } })),
        retry: false,
      }),
  };

  return query;
};
