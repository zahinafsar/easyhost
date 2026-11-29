import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Boxes, Plus } from "lucide-react";
import {
  Alert,
  Badge,
  Button,
  Card,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  Form,
  HStack,
  Input,
  Link,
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
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { TemplateGrid } from "@/components/dockerfile-templates";
import { api, unwrap } from "@/lib/api";
import { appsQuery, projectsQuery } from "@/lib/queries";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { formatDate } from "@/lib/format";

const lastDeploy = (deployment: { status: string; createdAt: string } | undefined) => {
  if (!deployment) {
    return "Never";
  }
  return `${deployment.status.charAt(0)}${deployment.status.slice(1).toLowerCase()}, ${formatDate(deployment.createdAt)}`;
};

export const AppsPage = () => {
  const { data, isLoading, error } = useQuery(appsQuery().list());
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [createdId, setCreatedId] = useState<string | null>(null);
  const create = useApiMutation({
    mutationFn: () => unwrap(api.apps.$post({ json: { name: name.trim() } })),
    invalidate: [appsQuery().all, projectsQuery().all],
    success: "App created",
    onSuccess: (result) => {
      setCreatedId(result.app.id);
      setName("");
    },
  });
  const applyTemplate = useApiMutation({
    mutationFn: (dockerfile: string) => {
      if (!createdId) {
        throw new Error("App not found");
      }
      return unwrap(api.apps[":id"].build.$put({ param: { id: createdId }, json: { dockerfile } }));
    },
    invalidate: [appsQuery().all],
    success: "Dockerfile added",
    onSuccess: () => closeDialog(false),
  });

  const closeDialog = (next: boolean) => {
    setOpen(next);
    if (!next) {
      setCreatedId(null);
    }
  };

  if (isLoading) {
    return (
      <Stack gap={6}>
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </Stack>
    );
  }
  if (error) {
    return <Alert variant="danger">{error.message}</Alert>;
  }
  if (!data) {
    return null;
  }

  const atLimit = data.apps.length >= data.limit;

  return (
    <>
      <PageHeader
        title="Apps"
        action={
          <>
            <Text as="span" size="sm" tone="muted" tabular>
              {data.apps.length} / {data.limit} apps
            </Text>
            <Button disabled={atLimit} onClick={() => setOpen(true)}>
              <Plus />
              Create app
            </Button>
          </>
        }
      />
      <Stack gap={6}>
        {!data.apps.length && (
          <Card className="py-0">
            <EmptyState
              icon={Boxes}
              title="No apps yet"
              action={
                <Button disabled={atLimit} onClick={() => setOpen(true)}>
                  <Plus />
                  Create app
                </Button>
              }
            />
          </Card>
        )}
        {!!data.apps.length && (
          <Table framed>
            <TableHeader>
              <TableRow>
                <TableHead>Name</TableHead>
                <TableHead>Domain</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Last deploy</TableHead>
                <TableHead className="text-right">Updated</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.apps.map((app) => (
                <TableRow key={app.id} className="relative cursor-pointer">
                  <TableCell>
                    <HStack gap={2}>
                      <Link to={`/apps/${app.id}`} variant="plain" className="font-medium after:absolute after:inset-0">
                        {app.name}
                      </Link>
                      {app.kind === "AI" && <Badge variant="secondary">AI</Badge>}
                    </HStack>
                  </TableCell>
                  <TableCell>
                    <Text as="span" size="xs" tone="muted" mono>
                      {app.url.replace(/^https?:\/\//, "")}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <HStack gap={2}>
                      <StatusBadge status={app.status} />
                      {app.suspended && <Badge variant="destructive">Paused</Badge>}
                    </HStack>
                  </TableCell>
                  <TableCell>
                    <Text as="span" size="sm" tone="muted">
                      {lastDeploy(app.deployments[0])}
                    </Text>
                  </TableCell>
                  <TableCell className="text-right">
                    <Text as="span" size="sm" tone="muted">
                      {formatDate(app.updatedAt)}
                    </Text>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Stack>
      <Dialog open={open} onOpenChange={closeDialog}>
        {createdId ? (
          <DialogContent size="xl">
            <DialogHeader>
              <DialogTitle>Choose a Dockerfile template</DialogTitle>
            </DialogHeader>
            <TemplateGrid disabled={applyTemplate.isPending} onSelect={(template) => applyTemplate.mutate(template.content)} />
            <DialogFooter>
              <Button variant="outline" disabled={applyTemplate.isPending} onClick={() => closeDialog(false)}>
                Skip
              </Button>
            </DialogFooter>
          </DialogContent>
        ) : (
          <DialogContent>
            <Form onSubmit={() => create.mutate(undefined)}>
              <DialogHeader>
                <DialogTitle>New app</DialogTitle>
              </DialogHeader>
              <Field label="App name" htmlFor="app-name">
                <Input id="app-name" value={name} onChange={(event) => setName(event.target.value)} placeholder="My API" minLength={2} maxLength={40} required autoFocus />
              </Field>
              <DialogFooter>
                <Button type="submit" loading={create.isPending} disabled={name.trim().length < 2}>
                  {create.isPending ? "Creating..." : "Create app"}
                </Button>
              </DialogFooter>
            </Form>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
};
