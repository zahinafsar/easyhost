import { useEffect, useState } from "react";
import { useNavigate, useParams, useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, CheckCircle2, ExternalLink, FileText, GitBranch, GitCommitHorizontal, Globe, LayoutGrid, List as ListIcon, Play, Plus, RefreshCw, Rocket, Sparkles, Square, Trash2, Unlink, Upload, X } from "lucide-react";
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
import { Facts } from "@/components/facts";
import { Box } from "@/components/ui/box";
import { CodeEditor } from "@/components/code-editor";
import { TemplateGrid, type DockerfileTemplate } from "@/components/dockerfile-templates";
import { CopyButton } from "@/components/ui/copy-button";
import { selectedProjectId } from "@/lib/project";
import { api, unwrap } from "@/lib/api";
import { appsQuery, githubQuery, projectsQuery, userQuery } from "@/lib/queries";
import { formatDate } from "@/lib/format";
import { mergeEnv, parseEnv, stringifyEnv, type EnvRow } from "@/lib/dotenv";
import { useApiMutation } from "@/hooks/use-api-mutation";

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

const DeploymentDetail = ({ appId, deploymentId, onBack }: { appId: string; deploymentId: string; onBack: () => void }) => {
  const { data } = useQuery(appsQuery().deployment(appId, deploymentId));
  return (
    <Stack gap={4}>
      <HStack>
        <Button variant="secondary" size="sm" onClick={onBack}>
          <ArrowLeft />
          All deployments
        </Button>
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

type GithubApp = {
  id: string;
  githubInstallationId: string | null;
  githubRepo: string | null;
  githubBranch: string | null;
  githubAutoDeploy: boolean;
};

const GithubSource = ({ app }: { app: GithubApp }) => {
  const returnTo = `/apps/${app.id}?tab=build`;
  const account = useQuery(githubQuery().account(returnTo));
  const [installationId, setInstallationId] = useState("");
  const [repo, setRepo] = useState("");
  const [branch, setBranch] = useState("");
  const [autoDeploy, setAutoDeploy] = useState(true);
  const installations = account.data?.installations ?? [];
  let activeInstallation = installationId;
  if (!activeInstallation && installations.length) {
    activeInstallation = installations[0].installationId;
  }
  const repos = useQuery(githubQuery().repos(activeInstallation));
  const branches = useQuery(githubQuery().branches(activeInstallation, repo));
  const invalidate = [appsQuery().all];

  const connect = useApiMutation({
    mutationFn: () => {
      return unwrap(api.apps[":id"].github.$put({ param: { id: app.id }, json: { installationId: activeInstallation, repo, branch, autoDeploy } }));
    },
    invalidate,
    onSuccess: (result) => toast.success(result.message),
  });
  const toggle = useApiMutation({
    mutationFn: (value: boolean) => unwrap(api.apps[":id"].github.$patch({ param: { id: app.id }, json: { autoDeploy: value } })),
    invalidate,
  });
  const deploy = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].github.deploy.$post({ param: { id: app.id } })),
    invalidate,
    success: "Deploying the latest commit",
  });
  const disconnect = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].github.$delete({ param: { id: app.id } })),
    invalidate,
    success: "GitHub disconnected",
  });

  const pickRepo = (value: string) => {
    setRepo(value);
    const found = repos.data?.repos.find((item) => item.fullName === value);
    setBranch(found?.defaultBranch ?? "");
  };

  const pickInstallation = (value: string) => {
    setInstallationId(value);
    setRepo("");
    setBranch("");
  };

  if (app.githubRepo) {
    return (
      <Card>
        <CardHeader>
          <CardTitle>GitHub</CardTitle>
          <CardAction>
            <HStack gap={2}>
              <Button size="sm" variant="secondary" loading={deploy.isPending} onClick={() => deploy.mutate(undefined)}>
                <Rocket />
                Deploy latest
              </Button>
              <ConfirmButton
                title="Disconnect GitHub?"
                description="Pushes will no longer deploy this app. Existing deployments stay as they are."
                onConfirm={() => disconnect.mutate(undefined)}
              >
                <Button size="sm" variant="secondary">
                  <Unlink />
                  Disconnect
                </Button>
              </ConfirmButton>
            </HStack>
          </CardAction>
        </CardHeader>
        <CardContent>
          <Stack gap={4}>
            <Facts
              items={[
                {
                  label: "Repository",
                  value: (
                    <Link href={`https://github.com/${app.githubRepo}`} className="font-mono text-[13px]">
                      {app.githubRepo}
                    </Link>
                  ),
                },
                {
                  label: "Branch",
                  value: (
                    <Text as="span" size="sm" mono>
                      {app.githubBranch}
                    </Text>
                  ),
                },
              ]}
            />
            <HStack gap={3}>
              <Switch id="github-auto-deploy" checked={app.githubAutoDeploy} disabled={toggle.isPending} onCheckedChange={(value) => toggle.mutate(value)} />
              <Label htmlFor="github-auto-deploy">Deploy on every push to {app.githubBranch}</Label>
            </HStack>
          </Stack>
        </CardContent>
      </Card>
    );
  }

  if (account.isLoading || !account.data) {
    return <Skeleton className="h-40 w-full rounded-xl" />;
  }

  if (!installations.length) {
    return (
      <Card className="py-0">
        <EmptyState
          icon={GitBranch}
          title="Deploy from GitHub"
          description="Install the Reverhost GitHub App on your repositories, then every push to the branch you choose deploys this app."
          action={
            <HStack gap={2}>
              <Link href={account.data.installUrl} variant="plain" inline={false} data-slot="button" className={buttonVariants({})}>
                <GitBranch />
                Connect GitHub
              </Link>
              <Link href={account.data.authorizeUrl} variant="plain" inline={false} data-slot="button" className={buttonVariants({ variant: "secondary" })}>
                Already installed
              </Link>
            </HStack>
          }
        />
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>GitHub</CardTitle>
        <CardAction>
          <HStack gap={2}>
            <Link href={account.data.installUrl} variant="plain" inline={false} data-slot="button" className={buttonVariants({ variant: "secondary", size: "sm" })}>
              <Plus />
              Add repositories
            </Link>
            <Button size="sm" disabled={!repo || !branch} loading={connect.isPending} onClick={() => connect.mutate(undefined)}>
              Connect
            </Button>
          </HStack>
        </CardAction>
      </CardHeader>
      <CardContent>
        <Form onSubmit={() => connect.mutate(undefined)}>
          <Field label="Account" htmlFor="github-account">
            <Select value={activeInstallation} onValueChange={pickInstallation}>
              <SelectTrigger id="github-account">
                <SelectValue placeholder="Select an account" />
              </SelectTrigger>
              <SelectContent>
                {installations.map((item) => (
                  <SelectItem key={item.installationId} value={item.installationId}>
                    {item.accountLogin}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Repository" htmlFor="github-repo">
            <Select value={repo} onValueChange={pickRepo} disabled={!repos.data?.repos.length}>
              <SelectTrigger id="github-repo">
                <SelectValue placeholder={repos.isLoading ? "Loading repositories" : "Select a repository"} />
              </SelectTrigger>
              <SelectContent>
                {repos.data?.repos.map((item) => (
                  <SelectItem key={item.id} value={item.fullName}>
                    {item.fullName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="Branch" htmlFor="github-branch">
            <Select value={branch} onValueChange={setBranch} disabled={!branches.data?.branches.length}>
              <SelectTrigger id="github-branch">
                <SelectValue placeholder={branches.isLoading ? "Loading branches" : "Select a branch"} />
              </SelectTrigger>
              <SelectContent>
                {branches.data?.branches.map((name) => (
                  <SelectItem key={name} value={name}>
                    {name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <HStack gap={3}>
            <Switch id="github-connect-auto" checked={autoDeploy} onCheckedChange={setAutoDeploy} />
            <Label htmlFor="github-connect-auto">Deploy on every push</Label>
          </HStack>
        </Form>
      </CardContent>
    </Card>
  );
};

type Domain = { id: string; hostname: string; status: string; error: string | null };

const DnsRecords = ({ hostname, dnsTarget }: { hostname: string; dnsTarget: { cname: string; ip: string } }) => {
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
          <TableCell className="font-mono text-xs">CNAME</TableCell>
          <TableCell className="font-mono text-xs">{hostname}</TableCell>
          <TableCell className="font-mono text-xs">{dnsTarget.cname}</TableCell>
        </TableRow>
        <TableRow>
          <TableCell className="font-mono text-xs">A</TableCell>
          <TableCell className="font-mono text-xs">{hostname}</TableCell>
          <TableCell className="font-mono text-xs">{dnsTarget.ip}</TableCell>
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
                  {domain.status !== "ACTIVE" && <DnsRecords hostname={domain.hostname} dnsTarget={dnsTarget} />}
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

const AppSettings = ({ app, projects, currentProjectId }: { app: { id: string; name: string; parentProjectId: string | null }; projects: ProjectOption[]; currentProjectId: string | null }) => {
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
    </Stack>
  );
};

export const AppDetailPage = () => {
  const { id = "" } = useParams();
  const navigate = useNavigate();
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
  const start = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].start.$post({ param: { id } })),
    invalidate,
    success: "App started",
  });
  const remove = useApiMutation({
    mutationFn: () => unwrap(api.apps[":id"].$delete({ param: { id } })),
    invalidate,
    success: "App deleted",
    onSuccess: () => navigate("/apps"),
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
  let appType = "Docker";
  if (isAi) {
    defaultTab = "logs";
    appType = "AI app";
  }
  let lastDeploy = "Never";
  if (deployments[0]) {
    lastDeploy = formatDate(deployments[0].createdAt);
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
        action={
          <>
            <Link href={app.url} variant="plain" inline={false} data-slot="button" className={buttonVariants({ variant: "secondary" })}>
              <ExternalLink />
              Visit
            </Link>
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
            <ConfirmButton
              title={`Delete app ${app.name}?`}
              description="This removes this app, its deployments and custom domains. Databases and storage buckets are retained."
              onConfirm={() => remove.mutate(undefined)}
            >
              <Button variant="destructive">
                <Trash2 />
                Delete app
              </Button>
            </ConfirmButton>
          </>
        }
      />
      <Facts
        className="mb-6"
        items={[
          {
            label: "Domain",
            value: (
              <Link href={app.url} className="font-mono text-[13px]">
                {app.url.replace(/^https?:\/\//, "")}
              </Link>
            ),
          },
          { label: "Type", value: appType },
          { label: "Last deploy", value: lastDeploy },
          { label: "Custom domains", value: data.domains.length },
          { label: "Updated", value: formatDate(app.updatedAt) },
        ]}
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
          {!deployments.length && (
            <Card className="py-0">
              <EmptyState icon={Rocket} title="No deployments" description="Run this in your app folder to deploy it with the CLI, or connect a GitHub repository." action={
                  <Stack gap={3} className="w-full max-w-lg items-center">
                    <HStack gap={2} className="h-10 w-full rounded-md border border-input bg-surface pr-1.5 pl-3.5 dark:bg-surface-2">
                      <Text as="span" size="sm" mono className="min-w-0 flex-1 truncate text-left">
                        {deployCommand}
                      </Text>
                      <CopyButton value={deployCommand} />
                    </HStack>
                    <Button variant="secondary" onClick={() => setTab("build")}>
                      <GitBranch />
                      Connect GitHub
                    </Button>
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
                          <Icon icon={GitCommitHorizontal} tone="muted" className="shrink-0" />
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
          <Stack gap={4}>
            <GithubSource app={app} />
            <BuildSettings key={app.id} appId={app.id} initial={app} />
          </Stack>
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
