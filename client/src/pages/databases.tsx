import { useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { Database, Plus } from "lucide-react";
import { Badge, Button, Card, EmptyState, Link, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { CreateResourceDialog } from "@/components/create-resource-dialog";
import { api, unwrap } from "@/lib/api";
import { databasesQuery, userQuery } from "@/lib/queries";
import { formatBytes, formatDate } from "@/lib/format";
import { useApiMutation } from "@/hooks/use-api-mutation";

export const DatabasesPage = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useQuery(databasesQuery().list());

  const createDatabase = useApiMutation({
    mutationFn: (name: string) => unwrap(api.databases.$post({ json: { name } })),
    invalidate: [databasesQuery().all, userQuery().all],
    success: "Database created",
    onSuccess: ({ database }) => navigate(`/databases/${database.id}`),
  });

  if (isLoading || !data) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }

  const atLimit = data.used >= data.limit;
  const createButton = (
    <Button disabled={atLimit} onClick={() => setOpen(true)}>
      <Plus />
      Create database
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Databases"
        action={
          <>
            <Text as="span" size="sm" tone="muted" tabular>
              {data.used} / {data.limit} databases on your plan
            </Text>
            {createButton}
          </>
        }
      />
      <CreateResourceDialog
        title="Create database"
        placeholder="main"
        open={open}
        onOpenChange={setOpen}
        isPending={createDatabase.isPending}
        onSubmit={(name) => createDatabase.mutateAsync(name)}
      />
      {!data.databases.length && (
        <Card className="py-0">
          <EmptyState icon={Database} title="No databases yet" action={createButton} />
        </Card>
      )}
      {!!data.databases.length && (
        <Table framed>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.databases.map((database) => (
              <TableRow key={database.id} className="relative cursor-pointer">
                <TableCell>
                  <Link to={`/databases/${database.id}`} variant="plain" className="font-medium after:absolute after:inset-0">
                    {database.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <Text as="span" size="sm" tone="muted" tabular>
                    {formatBytes(database.sizeBytes)} / {formatBytes(data.limitBytes)}
                  </Text>
                </TableCell>
                <TableCell>
                  {database.blocked && <Badge variant="destructive">Blocked</Badge>}
                  {!database.blocked && <Badge variant="success">Active</Badge>}
                </TableCell>
                <TableCell className="text-right">
                  <Text as="span" size="sm" tone="muted">
                    {formatDate(database.createdAt)}
                  </Text>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </>
  );
};
