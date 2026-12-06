import { useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { CircleCheck, Plug, PlugZap } from "lucide-react";
import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, Heading, IconBadge, Skeleton, Text } from "@/components/ui";
import { api, unwrap } from "@/lib/api";
import { oauthQuery } from "@/lib/queries";
import { useAuth } from "@/providers/auth-provider";
import { useApiMutation } from "@/hooks/use-api-mutation";

const param = (params: URLSearchParams, name: string) => params.get(name) ?? undefined;

export const OAuthAuthorizePage = () => {
  const { user } = useAuth();
  const [params] = useSearchParams();
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  const [finished, setFinished] = useState<"approved" | "denied" | null>(null);
  const { data, isLoading, error } = useQuery({ ...oauthQuery().client(clientId, redirectUri), enabled: !!clientId && !!redirectUri });

  const decide = useApiMutation({
    mutationFn: (approve: boolean) =>
      unwrap(
        api.oauth.authorize.$post({
          json: {
            client_id: clientId,
            redirect_uri: redirectUri,
            response_type: param(params, "response_type"),
            code_challenge: param(params, "code_challenge"),
            code_challenge_method: param(params, "code_challenge_method"),
            state: param(params, "state"),
            approve,
          },
        }),
      ),
    onSuccess: ({ redirectUrl }) => {
      if (new URL(redirectUrl).searchParams.has("code")) {
        setFinished("approved");
      } else {
        setFinished("denied");
      }
      window.location.assign(redirectUrl);
    },
  });

  if (isLoading) {
    return <Skeleton className="h-64 w-full max-w-md rounded-xl" />;
  }

  if (!clientId || !redirectUri || error || !data) {
    return (
      <Card className="w-full max-w-md">
        <CardHeader className="gap-3">
          <IconBadge icon={Plug} tone="danger" size="lg" />
          <Heading level={1} size="lg">
            Can't connect this app
          </Heading>
          <CardDescription>{error?.message ?? "The connection link is incomplete. Start the connection again from your app."}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  if (finished) {
    let title = "Connected";
    let description = `You can close this tab and return to ${data.client.name}.`;
    if (finished === "denied") {
      title = "Connection cancelled";
      description = `${data.client.name} did not get access. You can close this tab.`;
    }
    return (
      <Card className="w-full max-w-md">
        <CardHeader className="gap-3">
          <IconBadge icon={CircleCheck} tone="success" size="lg" />
          <Heading level={1} size="lg">
            {title}
          </Heading>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card className="w-full max-w-md">
      <CardHeader className="gap-3">
        <IconBadge icon={PlugZap} tone="success" size="lg" />
        <Heading level={1} size="lg">
          Connect {data.client.name}
        </Heading>
        <CardDescription>
          {data.client.name} wants access to your Reverhost account {user?.email}.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Text size="sm" tone="muted">
          It can manage your projects, apps, databases, storage, members and billing. Revoke access any time on the MCP page. You will return to {data.redirectHost}.
        </Text>
      </CardContent>
      <CardFooter className="grid grid-cols-2 gap-2">
        <Button variant="outline" block disabled={decide.isPending} onClick={() => decide.mutate(false)}>
          Cancel
        </Button>
        <Button block loading={decide.isPending} onClick={() => decide.mutate(true)}>
          Allow access
        </Button>
      </CardFooter>
    </Card>
  );
};
