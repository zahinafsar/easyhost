import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, CircleStop, ExternalLink, FileText, Globe, LayoutGrid, List as ListIcon, Play, Plus, RefreshCw, Rocket, Sparkles, Square, Trash2, Upload, X } from "lucide-react";
import { toast } from "sonner";
import {
  Alert,
  Badge,
  Button,
  buttonVariants,
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Field,
  Form,
  FormActions,
  HStack,
  Icon,
  IconButton,
  Input,
  Label,
  Link,
  Pre,
  SegmentedControl,
  Select,
  SelectContent,
  Separator,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Skeleton,
  Stack,
  Switch,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
  Text,
} from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { StatusBadge } from "@/components/status-badge";
import { ConfirmButton } from "@/components/confirm-button";
import { Box } from "@/components/ui/box";
import { CodeEditor } from "@/components/code-editor";
import { TemplateGrid, type DockerfileTemplate } from "@/components/dockerfile-templates";
import { CopyButton } from "@/components/ui/copy-button";
import { SearchSelect } from "@/components/search-select";
import { selectedProjectId } from "@/lib/project";
import { api, unwrap } from "@/lib/api";
import { appsQuery, githubQuery, projectsQuery, userQuery } from "@/lib/queries";
import { formatDate } from "@/lib/format";
import { mergeEnv, parseEnv, stringifyEnv, type EnvRow } from "@/lib/dotenv";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { cn } from "@/lib/utils";

const STEP_LABELS: Record<string, string> = {
  QUEUED: "Queued",
  PREPARING: "Preparing",
  INSTALLING: "Installing",
  BUILDING: "Building",
  STARTING: "Starting",
  ROUTING: "Routing",
  DONE: "Done",
};

const formatDuration = (start: string | null, end: string | null) => {
  if (!start) {
    return "Not started";
  }
  let finish = Date.now();
  if (end) {
    finish = new Date(end).getTime();
  }
  const seconds = Math.max(0, Math.round((finish - new Date(start).getTime()) / 1000));
  if (seconds < 60) {
    return `${seconds}s`;
  }
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
};

const shortId = (id: string) => id.slice(-8);

const LATE_STEPS = ["STARTING", "ROUTING", "DONE"];

const canStop = (deployment: { status: string; step: string }) => {
  if (deployment.status === "QUEUED") {
    return true;
  }
  return deployment.status === "BUILDING" && !LATE_STEPS.includes(deployment.step);
};

const useStopBuild = (appId: string) => {
  return useApiMutation({
    mutationFn: (deploymentId: string) => unwrap(api.apps[":id"].deployments[":deploymentId"].cancel.$post({ param: { id: appId, deploymentId } })),
    invalidate: [appsQuery().all, projectsQuery().all],
    success: "Build stopped",
  });
};

const DeploymentDetail = ({ appId, deploymentId, onBack }: { appId: string; deploymentId: string; onBack: () => void }) => {
  const { data } = useQuery(appsQuery().deployment(appId, deploymentId));
  const stopBuild = useStopBuild(appId);
  return (
    <Stack gap={4}>
      <HStack justify="between">
        <Button variant="secondary" size="sm" onClick={onBack}>
          <ArrowLeft />
          All deployments
        </Button>
        {data && canStop(data.deployment) && (
          <Button variant="secondary" size="sm" onClick={() => stopBuild.mutate(deploymentId)} loading={stopBuild.isPending}>
            <CircleStop />
            Stop build
          </Button>
        )}
      </HStack>
      <Pre tone="terminal" className="h-[32rem] overflow-auto">
        {data?.deployment.log || "Waiting for logs..."}
      </Pre>
    </Stack>
  );
};

const EnvEditor = ({ appId, initial }: { appId: string; initial: Record<string, string> }) => {
  const [rows, setRows] = useState<EnvRow[]>(() => Object.entries(initial).map(([key, value]) => ({ key, value })));
  const [mode, setMode] = useState<"table" | "text">("table");
  const [text, setText] = useState("");

  const currentRows = () => {
    if (mode === "text") {
      return parseEnv(text);
    }
    return rows.filter((row) => row.key.trim());
  };

  const save = useApiMutation({
    mutationFn: () => {
      const env = Object.fromEntries(currentRows().map((row) => [row.key.trim(), row.value]));
      return unwrap(api.apps[":id"].env.$put({ param: { id: appId }, json: { env } }));
    },
    invalidate: [appsQuery().all],
    onSuccess: (result) => {
      toast.success(result.message);
      if (mode === "text") {
        setRows(parseEnv(text));
        setMode("table");
      }
    },
  });

  const switchMode = () => {
    if (mode === "table") {
      setText(stringifyEnv(rows));
      setMode("text");
      return;
    }
    setRows(parseEnv(text));
    setMode("table");
  };

  const update = (index: number, field: keyof EnvRow, value: string) => {
    setRows(rows.map((row, current) => {
      if (current === index) {
        return { ...row, [field]: value };
      }
      return row;
    }));
  };

  const pasteIntoKey = (index: number, event: React.ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    if (!pasted.includes("=")) {
      return;
    }
    const parsed = parseEnv(pasted);
    if (!parsed.length) {
      return;
    }
    event.preventDefault();
    const remaining = rows.filter((row, current) => current !== index || row.key.trim() || row.value);
    setRows(mergeEnv(remaining, parsed));
    let label = "variables";
    if (parsed.length === 1) {
      label = "variable";
    }
    toast.success(`Added ${parsed.length} ${label}`);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Environment variables</CardTitle>
        <CardAction>
          <SegmentedControl
            size="sm"
            aria-label="Editor mode"
            value={mode}
            onValueChange={(next) => {
              if (next !== mode) {
                switchMode();
              }
            }}
            options={[
              { value: "table", label: "Table", icon: ListIcon },
              { value: "text", label: ".env", icon: FileText },
            ]}
          />
        </CardAction>
      </CardHeader>
      <CardContent>
        <Stack gap={4}>
          {mode === "text" && (
            <CodeEditor
              language="dotenv"
              label="Environment variables"
              value={text}
              onChange={setText}
              onSave={() => save.mutate(undefined)}
              placeholder="KEY=value"
              className="h-72 rounded-md border border-input"
              autoFocus
            />
          )}
          {mode === "table" && (
            <Stack gap={2}>
              {!rows.length && (
                <EmptyState size="sm" bordered title="No variables" />
              )}
              {rows.map((row, index) => (
                <HStack key={index} gap={2}>
                  <Input
                    className="font-mono"
                    placeholder="KEY"
                    value={row.key}
                    onChange={(event) => update(index, "key", event.target.value)}
                    onPaste={(event) => pasteIntoKey(index, event)}
                  />
                  <Input className="font-mono" placeholder="value" value={row.value} onChange={(event) => update(index, "value", event.target.value)} />
                  <IconButton icon={X} label="Remove variable" size="default" onClick={() => setRows(rows.filter((_, current) => current !== index))} />
                </HStack>
              ))}
            </Stack>
          )}
          <FormActions align="between">
            {mode === "table" && (
              <Button variant="secondary" size="sm" onClick={() => setRows([...rows, { key: "", value: "" }])}>
                <Plus />
                Add variable
              </Button>
            )}
            <Button size="sm" className="ml-auto" onClick={() => save.mutate(undefined)} loading={save.isPending}>
              Save
            </Button>
          </FormActions>
        </Stack>
      </CardContent>
    </Card>
  );
};

const BuildSettings = ({ appId, initial }: { appId: string; initial: { rootDir: string | null; dockerfile: string | null } }) => {
  const [rootDir, setRootDir] = useState(initial.rootDir ?? "");
  const [dockerfile, setDockerfile] = useState(initial.dockerfile ?? "");
  const [picking, setPicking] = useState(false);

  const save = useApiMutation({
    mutationFn: () => {
      return unwrap(api.apps[":id"].build.$put({ param: { id: appId }, json: { rootDir, dockerfile } }));
    },
    invalidate: [appsQuery().all],
    success: "Build settings saved. Redeploy to apply.",
  });

  const applyTemplate = (template: DockerfileTemplate) => {
    setDockerfile(template.content);
    setPicking(false);
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Build</CardTitle>
        <CardAction>
          <HStack gap={2}>
            <Button size="sm" variant="secondary" onClick={() => setPicking(true)}>
              <LayoutGrid />
              Templates
            </Button>
            <Button size="sm" loading={save.isPending} onClick={() => save.mutate(undefined)}>
              Save
            </Button>
          </HStack>
        </CardAction>
      </CardHeader>
      <CardContent>
        <Form onSubmit={() => save.mutate(undefined)}>
          <Field label="Root directory" htmlFor="rootDir">
            <Input id="rootDir" className="font-mono" placeholder="/" value={rootDir} onChange={(event) => setRootDir(event.target.value)} spellCheck={false} />
          </Field>
          <Field label="Dockerfile">
            <Box className="h-[560px] overflow-hidden rounded-lg border border-input">
              <CodeEditor language="dockerfile" label="Dockerfile" className="h-full" value={dockerfile} onChange={setDockerfile} onSave={() => save.mutate(undefined)} />
            </Box>
          </Field>
        </Form>
      </CardContent>
      <Dialog open={picking} onOpenChange={setPicking}>
        <DialogContent size="xl">
          <DialogHeader>
            <DialogTitle>Choose a Dockerfile template</DialogTitle>
          </DialogHeader>
          <TemplateGrid onSelect={applyTemplate} />
        </DialogContent>
      </Dialog>
    </Card>
  );
};

const GithubIcon = ({ className, ...props }: { className?: string; "aria-hidden"?: boolean; "aria-label"?: string }) => {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={cn("size-4", className)} {...props}>
      <path d="M12 .3a12 12 0 0 0-3.8 23.38c.6.12.83-.26.83-.57L9 21.07c-3.34.72-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.08-.74.09-.73.09-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.83 2.81 1.3 3.5 1 .1-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.14-.3-.54-1.52.1-3.18 0 0 1-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.28-1.55 3.29-1.23 3.29-1.23.64 1.66.24 2.88.12 3.18a4.65 4.65 0 0 1 1.23 3.22c0 4.61-2.8 5.63-5.48 5.92.42.36.81 1.1.81 2.22l-.01 3.29c0 .32.21.69.82.57A12 12 0 0 0 12 .3" />
    </svg>
  );
};

type GithubApp = {
  id: string;
  githubRepo: string | null;
  githubBranch: string | null;
  githubAutoDeploy: boolean;
};

const useGithubAccount = (app: GithubApp) => {
  return useQuery({ ...githubQuery().account(`/apps/${app.id}?tab=settings`), enabled: !app.githubRepo });
};

const GithubConnectForm = ({ app, installUrl, onConnected }: { app: GithubApp; installUrl: string; onConnected?: () => void }) => {
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [autoDeploy, setAutoDeploy] = useState(true);
  const repos = useQuery(githubQuery().repos());
  const branches = useQuery({ ...githubQuery().branches(repo), enabled: Boolean(repo) });

  const connect = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].github.$put({ param: { id: app.id }, json: { repo, branch, autoDeploy } })),
    invalidate: [appsQuery().all],
    onSuccess: (result) => {
      toast.success(result.message);
      onConnected?.();
    },
  });

  const pickRepo = (value: string) => {
    setRepo(value);
    const found = repos.data?.repos.find((item) => item.fullName === value);
    setBranch(found?.defaultBranch ?? "");
  };

  return (
    <Form onSubmit={() => connect.mutate(undefined)}>
      <Field label="Repository" htmlFor="github-repo">
        <SearchSelect
          id="github-repo"
          value={repo}
          options={repos.data?.repos.map((item) => item.fullName) ?? []}
          onChange={pickRepo}
          placeholder="Select a repository"
          searchPlaceholder="Search repositories"
          emptyText="No repositories found"
          disabled={!repos.data?.repos.length}
          loading={repos.isLoading}
        />
      </Field>
      <Field label="Branch" htmlFor="github-branch">
        <SearchSelect
          id="github-branch"
          value={branch}
          options={branches.data?.branches ?? []}
          onChange={setBranch}
          placeholder="Select a branch"
          searchPlaceholder="Search branches"
          emptyText="No branches found"
          disabled={!branches.data?.branches.length}
          loading={branches.isLoading}
        />
      </Field>
      <FormActions align="between">
        <HStack gap={3}>
          <Switch id="github-auto-deploy" checked={autoDeploy} onCheckedChange={setAutoDeploy} />
          <Label htmlFor="github-auto-deploy">Deploy on every push</Label>
        </HStack>
        <HStack gap={2}>
          <Link href={installUrl} variant="plain" inline={false} data-slot="button" className={buttonVariants({ variant: "secondary" })}>
            <Plus />
            Add repositories
          </Link>
          <Button type="submit" disabled={!repo || !branch} loading={connect.isPending}>
            <GithubIcon />
            Connect repository
          </Button>
        </HStack>
      </FormActions>
    </Form>
  );
};

const GithubSettings = ({ app }: { app: GithubApp }) => {
  const account = useGithubAccount(app);
  const disconnect = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].github.$delete({ param: { id: app.id } })),
    invalidate: [appsQuery().all],
    success: "GitHub disconnected",
  });
  const autoDeploy = useApiMutation({
    mutationFn: (value: boolean) => unwrap(api.apps[":id"].github.$patch({ param: { id: app.id }, json: { autoDeploy: value } })),
    invalidate: [appsQuery().all],
    onSuccess: (result) => {
      if (result.app.githubAutoDeploy) {
        toast.success("Pushes will deploy this app");
      } else {
        toast.success("Pushes will no longer deploy this app");
      }
    },
  });

  if (app.githubRepo) {
    return (
      <Stack direction="responsive" gap={4} justify="between" className="md:items-center">
        <Stack gap={3} className="min-w-0">
          <Text weight="medium">
            Connected to{" "}
            <Link href={`https://github.com/${app.githubRepo}`} className="font-mono text-[13px]">
              {app.githubRepo}
            </Link>{" "}
            on {app.githubBranch}
          </Text>
          <HStack gap={3}>
            <Switch id="github-auto-deploy-saved" checked={app.githubAutoDeploy} onCheckedChange={(value) => autoDeploy.mutate(value)} disabled={autoDeploy.isPending} />
            <Label htmlFor="github-auto-deploy-saved">Deploy on every push</Label>
          </HStack>
        </Stack>
        <ConfirmButton
          title={`Disconnect ${app.githubRepo}?`}
          description="Pushes will no longer deploy this app. Existing deployments stay as they are."
          onConfirm={() => disconnect.mutate(undefined)}
        >
          <Button variant="secondary" loading={disconnect.isPending}>
            <GithubIcon />
            Disconnect GitHub
          </Button>
        </ConfirmButton>
      </Stack>
    );
  }

  if (account.data?.installations.length) {
    return <GithubConnectForm app={app} installUrl={account.data.installUrl} />;
  }

  return (
    <Stack direction="responsive" gap={4} justify="between" className="md:items-center">
      <Text weight="medium">Deploy from a GitHub repository on every push</Text>
      {!account.data && (
        <Button variant="secondary" disabled>
          <GithubIcon />
          Connect GitHub
        </Button>
      )}
      {account.data && (
        <Link href={account.data.connectUrl} variant="plain" inline={false} data-slot="button" className={buttonVariants({ variant: "secondary" })}>
          <GithubIcon />
          Connect GitHub
        </Link>
      )}
    </Stack>
  );
};

const GithubStart = ({ app }: { app: GithubApp }) => {
  const account = useGithubAccount(app);
  const [open, setOpen] = useState(false);

  if (!account.data) {
    return (
      <Button disabled>
        <GithubIcon />
        Connect GitHub
      </Button>
    );
  }

  if (!account.data.installations.length) {
    return (
      <Link href={account.data.connectUrl} variant="plain" inline={false} data-slot="button" className={buttonVariants()}>
        <GithubIcon />
        Connect GitHub
      </Link>
    );
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <GithubIcon />
        Connect repository
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Connect repository</DialogTitle>
          </DialogHeader>
          <GithubConnectForm app={app} installUrl={account.data.installUrl} onConnected={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
};

type Domain = { id: string; hostname: string; status: string; error: string | null; root: boolean };

const DnsRecords = ({ domain, dnsTarget }: { domain: Domain; dnsTarget: { cname: string; ip: string } }) => {
  let type = "CNAME";
  let value = dnsTarget.cname;
  if (domain.root) {
    type = "A";
    value = dnsTarget.ip;
  }
  return (
    <Table framed>
      <TableHeader>
        <TableRow>
          <TableHead>Type</TableHead>
          <TableHead>Name</TableHead>
          <TableHead>Value</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        <TableRow>
          <TableCell className="font-mono text-xs">{type}</TableCell>
          <TableCell className="font-mono text-xs">{domain.hostname}</TableCell>
          <TableCell className="font-mono text-xs">{value}</TableCell>
        </TableRow>
      </TableBody>
    </Table>
  );
};

const DomainsPanel = ({
  appId,
  domains,
  dnsTarget,
}: {
  appId: string;
  domains: Domain[];
  dnsTarget: { cname: string; ip: string };
}) => {
  const [hostname, setHostname] = useState("");
  const invalidate = [appsQuery().all];

  const add = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].domains.$post({ param: { id: appId }, json: { hostname: hostname.trim() } })),
    invalidate,
    success: "Domain added. Create the DNS record, then click Verify.",
    onSuccess: () => setHostname(""),
  });

  const verify = useApiMutation({
    mutationFn: (domainId: string) => unwrap(api.apps[":id"].domains[":domainId"].verify.$post({ param: { id: appId, domainId } })),
    invalidate,
    success: "Domain is live",
  });

  const remove = useApiMutation({
    mutationFn: (domainId: string) => unwrap(api.apps[":id"].domains[":domainId"].$delete({ param: { id: appId, domainId } })),
    invalidate,
    success: "Domain removed",
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Custom domains</CardTitle>
      </CardHeader>
      <CardContent>
        <Stack gap={4}>
          <Form gap="sm" onSubmit={() => add.mutate(undefined)}>
            <HStack gap={2}>
              <Input
                aria-label="Hostname"
                value={hostname}
                onChange={(event) => setHostname(event.target.value.toLowerCase())}
                placeholder="Hostname"
                className="font-mono"
              />
              <Button type="submit" loading={add.isPending} disabled={!hostname.trim()}>
                <Plus />
                Add domain
              </Button>
            </HStack>
          </Form>
          {!domains.length && <EmptyState size="sm" bordered icon={Globe} title="No custom domains" />}
          {domains.map((domain) => (
            <Card key={domain.id} variant="inset" className="gap-4 py-4">
              <CardContent className="px-4">
                <Stack gap={3}>
                  <Stack direction="row" align="center" justify="between" wrap gap={2}>
                    <HStack gap={3}>
                      {domain.status === "ACTIVE" && <Icon icon={CheckCircle2} tone="success" />}
                      <Link href={`https://${domain.hostname}`} className="font-mono text-sm">
                        {domain.hostname}
                      </Link>
                      <StatusBadge status={domain.status} />
                    </HStack>
                    <HStack gap={2}>
                      {domain.status !== "ACTIVE" && (
                        <Button variant="secondary" size="sm" onClick={() => verify.mutate(domain.id)} loading={verify.isPending && verify.variables === domain.id}>
                          <RefreshCw />
                          Verify
                        </Button>
                      )}
                      <ConfirmButton
                        title={`Remove ${domain.hostname}?`}
                        description="The domain stops serving this app and its HTTPS certificate is deleted."
                        confirmLabel="Remove"
                        onConfirm={() => remove.mutate(domain.id)}
                      >
                        <IconButton icon={Trash2} label="Remove domain" tooltip={false} />
                      </ConfirmButton>
                    </HStack>
                  </Stack>
                  {domain.error && <Alert variant="danger">{domain.error}</Alert>}
                  {domain.status !== "ACTIVE" && <DnsRecords domain={domain} dnsTarget={dnsTarget} />}
                </Stack>
              </CardContent>
            </Card>
          ))}
        </Stack>
      </CardContent>
    </Card>
  );
};

type ProjectOption = { id: string; name: string; role: string };

const AppSettings = ({ app, projects, currentProjectId }: { app: { id: string; name: string; kind: string; parentProjectId: string | null; githubRepo: string | null; githubBranch: string | null; githubAutoDeploy: boolean }; projects: ProjectOption[]; currentProjectId: string | null }) => {
  const navigate = useNavigate();
  const [name, setName] = useState(app.name);
  const [target, setTarget] = useState("");
  const current = projects.find((item) => item.id === currentProjectId);
  const targets = projects.filter((item) => item.role === "owner" && item.id !== currentProjectId);
  const targetProject = targets.find((item) => item.id === target);

  const rename = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].$put({ param: { id: app.id }, json: { name: name.trim() } })),
    invalidate: [appsQuery().all],
    success: "App renamed",
  });
  const remove = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].$delete({ param: { id: app.id } })),
    invalidate: [appsQuery().all, projectsQuery().all, userQuery().all],
    success: "App deleted",
    onSuccess: () => navigate("/apps"),
  });
  const transfer = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].transfer.$post({ param: { id: app.id }, json: { projectId: target } })),
    invalidate: [appsQuery().all, projectsQuery().all, userQuery().all],
    onSuccess: (result) => {
      toast.success(result.message);
      navigate("/apps");
    },
  });

  let saveLabel = "Save changes";
  if (rename.isPending) {
    saveLabel = "Saving...";
  }
  let transferLabel = "Transfer";
  if (transfer.isPending) {
    transferLabel = "Transferring...";
  }
  let deleteLabel = "Delete app";
  if (remove.isPending) {
    deleteLabel = "Deleting...";
  }

  return (
    <Stack gap={6}>
      <Card>
        <CardHeader className="border-b">
          <CardTitle>General</CardTitle>
        </CardHeader>
        <CardContent>
          <Form onSubmit={() => rename.mutate(undefined)}>
            <Field label="App name" htmlFor="app-name">
              <HStack gap={2}>
                <Input id="app-name" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={40} className="flex-1" required />
                <Button type="submit" loading={rename.isPending} disabled={name.trim().length < 2 || name.trim() === app.name} className="shrink-0">
                  {saveLabel}
                </Button>
              </HStack>
            </Field>
          </Form>
        </CardContent>
      </Card>
      {app.kind !== "AI" && (
        <Card>
          <CardHeader className="border-b">
            <CardTitle>GitHub</CardTitle>
          </CardHeader>
          <CardContent>
            <GithubSettings app={app} />
          </CardContent>
        </Card>
      )}
      {current?.role === "owner" && app.parentProjectId && (
        <Card>
          <CardHeader className="border-b">
            <CardTitle>Transfer app</CardTitle>
          </CardHeader>
          <CardContent>
            <Field label="Move to project" htmlFor="transfer-project">
              <HStack gap={2}>
                <Select value={target} onValueChange={setTarget} disabled={!targets.length}>
                  <SelectTrigger id="transfer-project" className="flex-1">
                    <SelectValue placeholder={targets.length ? "Select a project" : "No other projects you own"} />
                  </SelectTrigger>
                  <SelectContent>
                    {targets.map((item) => (
                      <SelectItem key={item.id} value={item.id}>
                        {item.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <ConfirmButton
                  title={`Transfer ${app.name}?`}
                  description={`${app.name} moves to ${targetProject?.name ?? "the selected project"} with its deployments, environment variables and domains. Its database and storage connections stay as they are.`}
                  confirmLabel="Transfer app"
                  onConfirm={() => transfer.mutate(undefined)}
                >
                  <Button disabled={!targetProject || transfer.isPending} className="shrink-0">
                    {transferLabel}
                  </Button>
                </ConfirmButton>
              </HStack>
            </Field>
          </CardContent>
        </Card>
      )}
      <Card className="border-destructive/40 shadow-none">
        <CardHeader className="border-b border-destructive/25">
          <CardTitle>Danger zone</CardTitle>
        </CardHeader>
        <CardContent>
          <Stack direction="responsive" gap={4} justify="between" className="md:items-center">
            <Text weight="medium">Delete this app</Text>
            <ConfirmButton
              title={`Delete app ${app.name}?`}
              description="This removes this app, its deployments and custom domains. Databases and storage buckets are retained."
              confirmLabel="Delete app"
              confirmVariant="destructive"
              onConfirm={() => remove.mutate(undefined)}
            >
              <Button variant="destructive" disabled={remove.isPending} className="shrink-0">
                <Trash2 />
                {deleteLabel}
              </Button>
            </ConfirmButton>
          </Stack>
        </CardContent>
      </Card>
    </Stack>
  );
};

export const AppDetailPage = () => {
  const { id = "" } = useParams();
  const { data, isLoading, error } = useQuery(appsQuery().detail(id));
  const [selected, setSelected] = useState<string | null>(null);
  const logs = useQuery({ ...appsQuery().logs(id), enabled: false });
  const projects = useQuery(projectsQuery().list());
  const [searchParams, setSearchParams] = useSearchParams();
  const [tab, setTab] = useState<string | null>(searchParams.get("tab"));

  useEffect(() => {
    const result = searchParams.get("github");
    if (!result) {
      return;
    }
    if (result === "connected") {
      toast.success("GitHub connected");
    } else {
      toast.error("Could not connect GitHub. Try again.");
    }
    setSearchParams({}, { replace: true });
  }, [searchParams, setSearchParams]);

  const invalidate = [appsQuery().all, projectsQuery().all, userQuery().all];

  const redeploy = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].redeploy.$post({ param: { id } })),
    invalidate,
    success: "Redeploy queued",
    onSuccess: (result) => setSelected(result.deployment.id),
  });
  const stop = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].stop.$post({ param: { id } })),
    invalidate,
    success: "App stopped",
  });
  const stopBuild = useStopBuild(id);
  const start = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].start.$post({ param: { id } })),
    invalidate,
    success: "App started",
  });
  if (error) {
    return <Alert variant="danger">{error.message}</Alert>;
  }

  if (isLoading || !data) {
    return (
      <Stack gap={6}>
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </Stack>
    );
  }

  const { app, deployments } = data;
  const project = projects.data?.projects.find((item) => item.id === selectedProjectId());
  const deployCommand = `rever deploy${project ? ` --project ${project.slug}` : ""} --app ${app.slug}`;
  const isAi = app.kind === "AI";
  let defaultTab = "deployments";
  if (isAi) {
    defaultTab = "logs";
  }

  return (
    <>
      <PageHeader
        title={
          <HStack gap={3}>
            {app.name}
            <StatusBadge status={app.status} />
          </HStack>
        }
        description={
          <Link href={app.url} className="font-mono text-[13px]">
            {app.url.replace(/^https?:\/\//, "")}
          </Link>
        }
        action={
          <>
            {isAi && (
              <Link to={`/builder/${app.id}`} variant="plain" inline={false} data-slot="button" className={buttonVariants({ variant: "secondary" })}>
                <Sparkles />
                Open builder
              </Link>
            )}
            {!isAi && (
              <Button variant="secondary" onClick={() => redeploy.mutate(undefined)} loading={redeploy.isPending}>
                <RefreshCw />
                Redeploy
              </Button>
            )}
            {app.status === "STOPPED" && (
              <Button variant="secondary" onClick={() => start.mutate(undefined)} loading={start.isPending}>
                <Play />
                Start
              </Button>
            )}
            {app.status === "SLEEPING" && (
              <Button variant="secondary" onClick={() => start.mutate(undefined)} loading={start.isPending}>
                <Play />
                Wake now
              </Button>
            )}
            {app.status === "RUNNING" && (
              <Button variant="secondary" onClick={() => stop.mutate(undefined)} loading={stop.isPending}>
                <Square />
                Stop
              </Button>
            )}
          </>
        }
      />
      <Tabs value={tab ?? defaultTab} onValueChange={setTab}>
        <TabsList variant="line" className="mb-2 w-full justify-start">
          {!isAi && <TabsTrigger value="deployments">Deployments</TabsTrigger>}
          <TabsTrigger value="logs" onClick={() => logs.refetch()}>
            Runtime logs
          </TabsTrigger>
          <TabsTrigger value="env">Environment</TabsTrigger>
          {!isAi && <TabsTrigger value="build">Build</TabsTrigger>}
          <TabsTrigger value="domains">Domains</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
        </TabsList>
        <TabsContent value="deployments">
          <Stack gap={4}>
            {!selected && !deployments.length && (
              <Card className="py-0">
                <EmptyState icon={Rocket} title="No deployments" description="Run this in your app folder to deploy it with the CLI, or connect a GitHub repository to deploy on every push." action={
                    <Stack gap={4} className="w-full items-center">
                      <HStack gap={2} className="h-10 w-full max-w-lg rounded-md border border-input bg-surface pr-1.5 pl-3.5 dark:bg-surface-2">
                        <Text as="span" size="sm" mono className="min-w-0 flex-1 truncate text-left">
                          {deployCommand}
                        </Text>
                        <CopyButton value={deployCommand} />
                      </HStack>
                      {!app.githubRepo && (
                        <>
                          <HStack gap={3} className="w-full max-w-lg">
                            <Separator className="flex-1" />
                            <Text as="span" size="xs" tone="muted">
                              or
                            </Text>
                            <Separator className="flex-1" />
                          </HStack>
                          <GithubStart app={app} />
                        </>
                      )}
                    </Stack>
                  } />
              </Card>
            )}
            {selected && <DeploymentDetail appId={app.id} deploymentId={selected} onBack={() => setSelected(null)} />}
            {!selected && !!deployments.length && (
              <Table framed>
                <TableHeader>
                  <TableRow>
                    <TableHead>Deployment</TableHead>
                    <TableHead>Source</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Step</TableHead>
                    <TableHead>Created</TableHead>
                    <TableHead>Duration</TableHead>
                    <TableHead>Image</TableHead>
                    <TableHead className="text-right">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {deployments.map((deployment, index) => (
                    <TableRow key={deployment.id} className="cursor-pointer" onClick={() => setSelected(deployment.id)}>
                      <TableCell>
                        <HStack gap={2}>
                          <Text as="span" size="sm" mono className="font-medium">
                            {shortId(deployment.id)}
                          </Text>
                          {index === 0 && <Badge variant="secondary">Latest</Badge>}
                        </HStack>
                      </TableCell>
                      <TableCell className="max-w-64">
                        {deployment.source === "GITHUB" && (
                          <HStack gap={2} className="min-w-0">
                            <Icon icon={GithubIcon} tone="muted" className="shrink-0" />
                            <Text as="span" size="xs" mono className="shrink-0">
                              {deployment.commitSha?.slice(0, 7)}
                            </Text>
                            <Text as="span" size="sm" tone="muted" className="truncate">
                              {deployment.commitMessage}
                            </Text>
                          </HStack>
                        )}
                        {deployment.source === "UPLOAD" && (
                          <HStack gap={2}>
                            <Icon icon={Upload} tone="muted" />
                            <Text as="span" size="sm" tone="muted">
                              CLI upload
                            </Text>
                          </HStack>
                        )}
                      </TableCell>
                      <TableCell>
                        <StatusBadge status={deployment.status} />
                      </TableCell>
                      <TableCell>
                        <Text as="span" size="sm" tone="muted">
                          {STEP_LABELS[deployment.step]}
                        </Text>
                      </TableCell>
                      <TableCell>
                        <Text as="span" size="sm" tone="muted">
                          {formatDate(deployment.createdAt)}
                        </Text>
                      </TableCell>
                      <TableCell>
                        <Text as="span" size="sm" tone="muted">
                          {formatDuration(deployment.startedAt, deployment.finishedAt)}
                        </Text>
                      </TableCell>
                      <TableCell>
                        <Text as="span" size="xs" tone="muted" mono>
                          {deployment.imageTag?.split(":").pop()?.slice(-8) ?? "Not built"}
                        </Text>
                      </TableCell>
                      <TableCell className="text-right" onClick={(event) => event.stopPropagation()}>
                        <HStack gap={1} justify="end">
                          <IconButton icon={FileText} label="View log" onClick={() => setSelected(deployment.id)} />
                          <CopyButton value={deployment.id} label="Copy deployment ID" size="icon-sm" />
                          {canStop(deployment) && (
                            <IconButton icon={CircleStop} label="Stop build" onClick={() => stopBuild.mutate(deployment.id)} loading={stopBuild.isPending && stopBuild.variables === deployment.id} />
                          )}
                          {deployment.status === "RUNNING" && (
                            <Link href={app.url} variant="plain" inline={false} aria-label="Visit" className={buttonVariants({ variant: "ghost", size: "icon-sm" })}>
                              <ExternalLink />
                            </Link>
                          )}
                          {index === 0 && (
                            <IconButton icon={RefreshCw} label="Redeploy" onClick={() => redeploy.mutate(undefined)} loading={redeploy.isPending} />
                          )}
                        </HStack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Stack>
        </TabsContent>
        <TabsContent value="logs">
          <Stack gap={3}>
            <HStack justify="end" gap={3}>
              <Button variant="secondary" size="sm" onClick={() => logs.refetch()} loading={logs.isFetching}>
                <RefreshCw />
                Refresh
              </Button>
            </HStack>
            <Pre tone="terminal" className="h-[36rem] overflow-auto">
              {logs.data?.logs || "No logs"}
            </Pre>
          </Stack>
        </TabsContent>
        <TabsContent value="env">
          <EnvEditor key={app.id} appId={app.id} initial={app.env as Record<string, string>} />
        </TabsContent>
        <TabsContent value="build">
          <BuildSettings key={app.id} appId={app.id} initial={app} />
        </TabsContent>
        <TabsContent value="domains">
          <DomainsPanel appId={app.id} domains={data.domains} dnsTarget={data.dnsTarget} />
        </TabsContent>
        <TabsContent value="settings">
          <AppSettings key={app.id} app={app} projects={projects.data?.projects ?? []} currentProjectId={selectedProjectId()} />
        </TabsContent>
      </Tabs>
    </>
  );
};
