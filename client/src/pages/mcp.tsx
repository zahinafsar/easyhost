import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  IconButton,
  Section,
  SegmentedControl,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@/components/ui";
import { CodeBlock } from "@/components/code-block";
import { ConfirmButton } from "@/components/confirm-button";
import { PageHeader } from "@/components/page-header";
import { api, unwrap } from "@/lib/api";
import { env } from "@/lib/env";
import { formatDate } from "@/lib/format";
import { oauthQuery } from "@/lib/queries";
import { useApiMutation } from "@/hooks/use-api-mutation";

type ClientKey = "claude-code" | "codex" | "cursor" | "vscode" | "chat";

const CLIENTS: { value: ClientKey; label: string }[] = [
  { value: "claude-code", label: "Claude Code" },
  { value: "codex", label: "Codex" },
  { value: "cursor", label: "Cursor" },
  { value: "vscode", label: "VS Code" },
  { value: "chat", label: "ChatGPT" },
];

const setupFor = (client: ClientKey, url: string) => {
  if (client === "claude-code") {
    return { hint: "Run in your terminal, then run /mcp in Claude Code to sign in.", code: `claude mcp add --transport http reverhost ${url}`, language: "bash" as const };
  }
  if (client === "codex") {
    return { hint: "Run in your terminal, then run codex mcp login reverhost to sign in.", code: `codex mcp add reverhost --url ${url}`, language: "bash" as const };
  }
  if (client === "cursor") {
    return { hint: "Add to ~/.cursor/mcp.json, then click Connect next to reverhost in Cursor settings.", code: JSON.stringify({ mcpServers: { reverhost: { url } } }, null, 2), language: "json" as const };
  }
  if (client === "vscode") {
    return { hint: "Add to .vscode/mcp.json, then start the server and sign in when asked.", code: JSON.stringify({ servers: { reverhost: { type: "http", url } } }, null, 2), language: "json" as const };
  }
  return { hint: "Open Settings, Connectors, add a custom connector with this URL, then sign in when asked.", code: url, language: undefined };
};

export const McpPage = () => {
  const url = `${env.publicApiUrl.replace(/\/+$/, "")}/mcp`;
  const [client, setClient] = useState<ClientKey>("claude-code");
  const { data, isLoading } = useQuery(oauthQuery().connections());
  const setup = setupFor(client, url);

  const revoke = useApiMutation({
    mutationFn: (id: string) => unwrap(api.oauth.connections[":id"].$delete({ param: { id } })),
    invalidate: [oauthQuery().all],
    success: "Access revoked",
  });

  return (
    <>
      <PageHeader title="MCP" />
      <Stack gap={6}>
        <Card>
          <CardHeader className="border-b">
            <CardTitle>Connect an AI tool</CardTitle>
          </CardHeader>
          <CardContent>
            <Stack gap={4}>
              <Text size="sm" tone="muted">
                The Reverhost MCP server lets AI assistants manage your account: projects, apps, deploys, logs, databases, storage, members and billing. You sign in once in the browser.
              </Text>
              <CodeBlock code={url} />
              <SegmentedControl value={client} onValueChange={setClient} options={CLIENTS} aria-label="AI tool" className="self-start" />
              <Text size="sm" tone="muted">
                {setup.hint}
              </Text>
              <CodeBlock code={setup.code} language={setup.language} />
            </Stack>
          </CardContent>
        </Card>

        <Section title="Connected apps" spacing="sm">
          {isLoading && <Skeleton className="h-32 w-full rounded-xl" />}
          {!isLoading && !data?.connections.length && (
            <Text size="sm" tone="muted">
              No apps are connected yet.
            </Text>
          )}
          {!!data?.connections.length && (
            <Table framed>
              <TableHeader>
                <TableRow>
                  <TableHead>App</TableHead>
                  <TableHead>Connected</TableHead>
                  <TableHead>Last used</TableHead>
                  <TableHead className="w-12" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.connections.map((connection) => (
                  <TableRow key={connection.id}>
                    <TableCell>
                      <Text as="span" weight="medium">
                        {connection.name}
                      </Text>
                    </TableCell>
                    <TableCell>
                      <Text as="span" size="sm" tone="muted">
                        {formatDate(connection.createdAt)}
                      </Text>
                    </TableCell>
                    <TableCell>
                      <Text as="span" size="sm" tone="muted">
                        {formatDate(connection.lastUsedAt)}
                      </Text>
                    </TableCell>
                    <TableCell>
                      <ConfirmButton
                        title={`Revoke access for ${connection.name}?`}
                        description="It loses access to your account right away. You can connect it again later."
                        confirmLabel="Revoke"
                        confirmVariant="destructive"
                        onConfirm={() => revoke.mutate(connection.id)}
                      >
                        <IconButton icon={Trash2} label="Revoke access" variant="ghost" size="sm" tooltip={false} />
                      </ConfirmButton>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </Section>
      </Stack>
    </>
  );
};
