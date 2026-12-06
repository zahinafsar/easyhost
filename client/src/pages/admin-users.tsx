import { useState } from "react";
import { useSearchParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Ban, Ellipsis, MailX, Search, Trash2, UserRound, UserRoundCheck } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/providers/auth-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Textarea } from "@/components/ui/textarea";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Avatar } from "@/components/ui/avatar";
import { Form } from "@/components/ui/form";
import { IconButton } from "@/components/ui/icon-button";
import { InputGroup } from "@/components/ui/input";
import { Link } from "@/components/ui/link";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Stack } from "@/components/ui/stack";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Text } from "@/components/ui/text";
import { ConfirmButton } from "@/components/confirm-button";
import { api, unwrap } from "@/lib/api";
import { adminQuery, type AdminUserFilters } from "@/lib/queries/admin";
import { clearSelectedProject } from "@/lib/project";
import { formatDate } from "@/lib/format";
import { useApiMutation } from "@/hooks/use-api-mutation";
import { AdminHeader, EmptyRow, IMPERSONATE_NOTICE, Paginator, TableCard, formatNumber, formatRelative } from "@/components/admin-layout";

type UserActionKind = "impersonate" | "delete" | "blockEmail" | "block" | "unblock";

type ActionUser = { id: string; email: string; projects: number; role: string; blocked: boolean };

const actionDialog = (kind: UserActionKind, user: ActionUser) => {
  const deleted = `all ${user.projects} of its projects, including apps, deployments, domains, storage, databases, memberships and AI tokens. The user is emailed that the account was closed due to unusual activity. This cannot be undone.`;
  if (kind === "impersonate") {
    return { title: `Impersonate ${user.email}?`, description: IMPERSONATE_NOTICE, confirmLabel: "Impersonate", destructive: false };
  }
  if (kind === "delete") {
    return { title: `Delete ${user.email}?`, description: `This permanently deletes the account and ${deleted}`, confirmLabel: "Delete user", destructive: true };
  }
  if (kind === "blockEmail") {
    const domain = user.email.split("@").pop();
    return {
      title: `Block the email domain ${domain}?`,
      description: `No one can register with an @${domain} address again. Existing accounts on this domain are not affected. It also permanently deletes this account and ${deleted}`,
      confirmLabel: "Block domain and delete",
      destructive: true,
    };
  }
  if (kind === "block") {
    return {
      title: `Block ${user.email}?`,
      description: "The user is signed out and cannot log in, and every running app they own is stopped. Their data is kept and you can unblock them later.",
      confirmLabel: "Block user",
      destructive: true,
    };
  }
  return {
    title: `Unblock ${user.email}?`,
    description: "The user can log in again. Apps stopped by the block stay stopped until the user starts them.",
    confirmLabel: "Unblock user",
    destructive: false,
  };
};

export const useImpersonate = () => {
  return useApiMutation({
    mutationFn: (id: string) => unwrap(api.admin.users[":id"].impersonate.$post({ param: { id } })),
    onSuccess: () => {
      clearSelectedProject();
      window.location.href = "/";
    },
  });
};

const runUserAction = async (kind: UserActionKind, id: string): Promise<{ warning: boolean; message: string }> => {
  const param = { id };
  if (kind === "delete" || kind === "blockEmail") {
    let result;
    let done;
    if (kind === "delete") {
      result = await unwrap(api.admin.users[":id"].$delete({ param }));
      done = "User deleted";
    } else {
      result = await unwrap(api.admin.users[":id"]["block-domain"].$post({ param }));
      done = "Domain blocked and user deleted";
    }
    if (result.emailSent) {
      return { warning: false, message: `${done}, user notified by email` };
    }
    return { warning: true, message: `${done}, but the email to the user failed` };
  }
  if (kind === "block") {
    const result = await unwrap(api.admin.users[":id"].block.$post({ param }));
    if (result.failed > 0) {
      return { warning: true, message: `User blocked, ${result.stopped} apps stopped, ${result.failed} could not be stopped` };
    }
    return { warning: false, message: `User blocked, ${result.stopped} apps stopped` };
  }
  await unwrap(api.admin.users[":id"].unblock.$post({ param }));
  return { warning: false, message: "User unblocked" };
};

export const UserActions = ({ user, onDeleted, variant = "icon" }: { user: ActionUser; onDeleted?: () => void; variant?: "icon" | "button" }) => {
  const { user: current } = useAuth();
  const [kind, setKind] = useState<UserActionKind | null>(null);
  const impersonate = useImpersonate();
  const action = useApiMutation({
    mutationFn: async (next: UserActionKind) => {
      const result = await runUserAction(next, user.id);
      return { ...result, kind: next };
    },
    invalidate: [adminQuery().all],
    onSuccess: (result) => {
      if (result.warning) {
        toast.warning(result.message);
      } else {
        toast.success(result.message);
      }
      if (result.kind === "delete" || result.kind === "blockEmail") {
        onDeleted?.();
      }
    },
  });

  if (!current || current.id === user.id) {
    return null;
  }

  let dialog = null;
  if (kind) {
    dialog = actionDialog(kind, user);
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          {variant === "icon" ? (
            <IconButton icon={Ellipsis} label="User actions" variant="secondary" tooltip={false} disabled={action.isPending || impersonate.isPending} />
          ) : (
            <Button variant="secondary" loading={action.isPending || impersonate.isPending}>
              <Ellipsis />
              Actions
            </Button>
          )}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {!user.blocked && (
            <DropdownMenuItem onSelect={() => setKind("impersonate")}>
              <UserRound />
              Impersonate
            </DropdownMenuItem>
          )}
          {user.role !== "ADMIN" && (
            <>
              {!user.blocked && <DropdownMenuSeparator />}
              {user.blocked ? (
                <DropdownMenuItem onSelect={() => setKind("unblock")}>
                  <UserRoundCheck />
                  Unblock (User)
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => setKind("block")}>
                  <Ban />
                  Block (User)
                </DropdownMenuItem>
              )}
              <DropdownMenuItem variant="destructive" onSelect={() => setKind("blockEmail")}>
                <MailX />
                Block (Domain)
              </DropdownMenuItem>
              <DropdownMenuItem variant="destructive" onSelect={() => setKind("delete")}>
                <Trash2 />
                Delete (Full)
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <AlertDialog
        open={kind !== null}
        onOpenChange={(open) => {
          if (!open) {
            setKind(null);
          }
        }}
      >
        {dialog && kind && (
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{dialog.title}</AlertDialogTitle>
              <AlertDialogDescription>{dialog.description}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction
                variant={dialog.destructive ? "destructive" : "default"}
                onClick={() => {
                  if (kind === "impersonate") {
                    impersonate.mutate(user.id);
                  } else {
                    action.mutate(kind);
                  }
                }}
              >
                {dialog.confirmLabel}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </>
  );
};

const FILTER_DEFAULTS: Omit<AdminUserFilters, "page" | "search"> = { plan: "all", state: "all", sort: "newest" };

const useUserFilters = () => {
  const [params, setParams] = useSearchParams();
  const filters: AdminUserFilters = {
    page: Math.max(1, Number(params.get("page")) || 1),
    search: params.get("search") ?? "",
    plan: (params.get("plan") as AdminUserFilters["plan"]) ?? FILTER_DEFAULTS.plan,
    state: (params.get("state") as AdminUserFilters["state"]) ?? FILTER_DEFAULTS.state,
    sort: (params.get("sort") as AdminUserFilters["sort"]) ?? FILTER_DEFAULTS.sort,
  };
  const update = (changes: Partial<AdminUserFilters>) => {
    const next = new URLSearchParams(params);
    for (const [key, value] of Object.entries({ page: 1, ...changes })) {
      next.set(key, String(value));
    }
    setParams(next, { replace: true });
  };
  return { filters, update };
};

const UsersTable = () => {
  const { filters, update } = useUserFilters();
  const [draft, setDraft] = useState(filters.search);
  const { data } = useQuery(adminQuery().users(filters));

  return (
    <Stack gap={4}>
      <Stack direction="row" align="center" wrap gap={2}>
        <Form
          gap="sm"
          className="min-w-64 flex-1 flex-row"
          onSubmit={() => {
            update({ search: draft.trim() });
          }}
        >
          <InputGroup icon={Search} className="flex-1" value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Search by name or email" />
          <Button type="submit" variant="secondary">
            Search
          </Button>
        </Form>
        <Select value={filters.plan} onValueChange={(value) => update({ plan: value as AdminUserFilters["plan"] })}>
          <SelectTrigger className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All plans</SelectItem>
            <SelectItem value="free">Free</SelectItem>
            <SelectItem value="pro">Pro</SelectItem>
            <SelectItem value="enterprise">Enterprise</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filters.state} onValueChange={(value) => update({ state: value as AdminUserFilters["state"] })}>
          <SelectTrigger className="w-36">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All users</SelectItem>
            <SelectItem value="verified">Verified</SelectItem>
            <SelectItem value="unverified">Unverified</SelectItem>
            <SelectItem value="blocked">Blocked</SelectItem>
            <SelectItem value="admin">Admins</SelectItem>
          </SelectContent>
        </Select>
        <Select value={filters.sort} onValueChange={(value) => update({ sort: value as AdminUserFilters["sort"] })}>
          <SelectTrigger className="w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="newest">Newest first</SelectItem>
            <SelectItem value="oldest">Oldest first</SelectItem>
            <SelectItem value="active">Recently active</SelectItem>
            <SelectItem value="projects">Most projects</SelectItem>
          </SelectContent>
        </Select>
      </Stack>
      {!data && <Skeleton className="h-96 w-full rounded-xl" />}
      {data && (
        <TableCard footer={<Paginator page={data.page} pages={data.pages} total={data.total} label="users" onPage={(page) => update({ page })} />}>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>User</TableHead>
                <TableHead>State</TableHead>
                <TableHead className="text-right">Projects</TableHead>
                <TableHead className="text-right">Running</TableHead>
                <TableHead className="text-right">Tokens</TableHead>
                <TableHead>Last active</TableHead>
                <TableHead>Joined</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.users.length === 0 && <EmptyRow colSpan={8}>No users match these filters</EmptyRow>}
              {data.users.map((user) => (
                <TableRow key={user.id}>
                  <TableCell>
                    <Stack direction="row" align="center" gap={3}>
                      <Avatar name={user.name} size="sm" />
                      <Stack gap={0}>
                        <Link to={`/admin/users/${user.id}`}>{user.name}</Link>
                        <Text size="xs" tone="muted">
                          {user.email}
                        </Text>
                      </Stack>
                    </Stack>
                  </TableCell>
                  <TableCell>
                    <Stack direction="row" wrap gap={1}>
                      {user.role === "ADMIN" && <Badge>Admin</Badge>}
                      {user.blocked && <Badge variant="destructive">Blocked</Badge>}
                      {user.plan !== "Free" && <Badge variant="success">{user.plan}</Badge>}
                      <Badge variant="outline">{user.verified ? "Verified" : "Unverified"}</Badge>
                    </Stack>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {user.projects} ({user.apps} / {user.appLimit} apps)
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{user.runningApps}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(user.tokenBalance)}</TableCell>
                  <TableCell>
                    <Text as="span" size="sm" tone="muted">
                      {formatRelative(user.lastActiveAt)}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as="span" size="sm" tone="muted">
                      {formatDate(user.createdAt)}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Stack direction="row" justify="end">
                      <UserActions user={user} />
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableCard>
      )}
    </Stack>
  );
};

const BlockedDomains = () => {
  const { data } = useQuery(adminQuery().blockedDomains());
  const unblock = useApiMutation({
    mutationFn: (domain: string) => unwrap(api.admin["blocked-domains"][":domain"].$delete({ param: { domain } })),
    invalidate: [adminQuery().all],
    success: "Domain unblocked",
  });
  if (!data) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }
  return (
    <TableCard title="Blocked domains" description="Nobody can register with an address on these domains.">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>Domain</TableHead>
            <TableHead>Blocked</TableHead>
            <TableHead />
          </TableRow>
        </TableHeader>
        <TableBody>
          {data.domains.length === 0 && <EmptyRow colSpan={3}>No blocked domains</EmptyRow>}
          {data.domains.map((row) => (
            <TableRow key={row.domain}>
              <TableCell>
                <Text as="span" size="sm" mono>
                  {row.domain}
                </Text>
              </TableCell>
              <TableCell>
                <Text as="span" size="sm" tone="muted">
                  {formatDate(row.createdAt)}
                </Text>
              </TableCell>
              <TableCell className="text-right">
                <ConfirmButton
                  title={`Unblock ${row.domain}?`}
                  description={`People can register with @${row.domain} addresses again.`}
                  confirmLabel="Unblock"
                  onConfirm={() => unblock.mutate(row.domain)}
                >
                  <Button size="sm" variant="secondary" disabled={unblock.isPending}>
                    Unblock
                  </Button>
                </ConfirmButton>
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
};

type BulkBlockRow = { email: string; status: "blocked" | "partial" | "skipped"; detail: string };

const BULK_BATCH = 5;

const BULK_BADGE = { blocked: "success", partial: "warning", skipped: "muted" } as const;

const parseEmails = (value: string) => {
  return [...new Set(value.split(/\s+/).map((email) => email.trim().toLowerCase()).filter(Boolean))];
};

const BulkBlock = () => {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [value, setValue] = useState("");
  const [results, setResults] = useState<BulkBlockRow[]>([]);
  const emails = parseEmails(value);
  const run = useApiMutation({
    mutationFn: async (list: string[]) => {
      const rows: BulkBlockRow[] = [];
      for (let index = 0; index < list.length; index += BULK_BATCH) {
        const result = await unwrap(api.admin.users["bulk-block"].$post({ json: { emails: list.slice(index, index + BULK_BATCH) } }));
        rows.push(...result.results);
        setResults([...rows]);
      }
      return rows;
    },
    invalidate: [adminQuery().all],
    onSuccess: (rows) => {
      const blocked = rows.filter((row) => row.status === "blocked").length;
      if (rows.some((row) => row.status !== "blocked")) {
        toast.warning(`${blocked} of ${rows.length} users fully blocked, check the results`);
      } else {
        toast.success(`${blocked} users blocked`);
      }
    },
  });

  const close = (next: boolean) => {
    if (run.isPending) {
      return;
    }
    setOpen(next);
    if (!next) {
      setValue("");
      setResults([]);
      setConfirming(false);
    }
  };

  return (
    <>
      <Button variant="secondary" onClick={() => setOpen(true)}>
        <Ban />
        Bulk block
      </Button>
      <Dialog open={open} onOpenChange={close}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>Bulk block users</DialogTitle>
            <DialogDescription>
              Each user is blocked, every project they own is permanently deleted, and they are emailed that the account was blocked for breaking the terms. This cannot be undone.
            </DialogDescription>
          </DialogHeader>
          {results.length === 0 ? (
            <Field label="Emails, one per line" htmlFor="bulk-block-emails">
              <Textarea
                id="bulk-block-emails"
                rows={10}
                value={value}
                onChange={(event) => {
                  setValue(event.target.value);
                  setConfirming(false);
                }}
                placeholder={"spam@example.com\nfake@example.com"}
                disabled={run.isPending}
                autoFocus
              />
            </Field>
          ) : (
            <div className="max-h-80 overflow-auto">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Email</TableHead>
                    <TableHead>Result</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {results.map((row) => (
                    <TableRow key={row.email}>
                      <TableCell>
                        <Text as="span" size="sm" mono>
                          {row.email}
                        </Text>
                      </TableCell>
                      <TableCell>
                        <Stack direction="row" align="center" gap={2}>
                          <Badge variant={BULK_BADGE[row.status]}>{row.status}</Badge>
                          <Text as="span" size="sm" tone="muted">
                            {row.detail}
                          </Text>
                        </Stack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
          <DialogFooter>
            {results.length > 0 && !run.isPending ? (
              <Button variant="secondary" onClick={() => close(false)}>
                Done
              </Button>
            ) : confirming ? (
              <>
                <Button variant="secondary" disabled={run.isPending} onClick={() => setConfirming(false)}>
                  Back
                </Button>
                <Button variant="destructive" loading={run.isPending} onClick={() => run.mutate(emails)}>
                  {`Block ${emails.length} users and delete their projects`}
                </Button>
              </>
            ) : (
              <Button variant="destructive" disabled={emails.length === 0} onClick={() => setConfirming(true)}>
                {`Block ${emails.length} users`}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
};

export const AdminUsersPage = () => {
  return (
    <Stack gap={6}>
      <AdminHeader title="Users" description="Search, filter and manage accounts." action={<BulkBlock />} />
      <Tabs defaultValue="users" className="gap-4">
        <TabsList className="self-start">
          <TabsTrigger value="users">Users</TabsTrigger>
          <TabsTrigger value="domains">Blocked domains</TabsTrigger>
        </TabsList>
        <TabsContent value="users">
          <UsersTable />
        </TabsContent>
        <TabsContent value="domains">
          <BlockedDomains />
        </TabsContent>
      </Tabs>
    </Stack>
  );
};
