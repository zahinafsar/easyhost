import { useState } from "react";
import { useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { HardDrive, Plus } from "lucide-react";
import { Button, Card, EmptyState, Link, Skeleton, Table, TableBody, TableCell, TableHead, TableHeader, TableRow, Text } from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { CreateResourceDialog } from "@/components/create-resource-dialog";
import { api, unwrap } from "@/lib/api";
import { storageQuery, userQuery } from "@/lib/queries";
import { formatBytes, formatDate } from "@/lib/format";
import { useApiMutation } from "@/hooks/use-api-mutation";

export const StoragePage = () => {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { data, isLoading } = useQuery(storageQuery().buckets());

  const createStorage = useApiMutation({
    mutationFn: (name: string) => unwrap(api.storage.buckets.$post({ json: { name } })),
    invalidate: [storageQuery().all, userQuery().all],
    success: "Bucket created",
    onSuccess: ({ bucket }) => navigate(`/storage/${bucket.id}`),
  });

  if (isLoading || !data) {
    return <Skeleton className="h-64 w-full rounded-xl" />;
  }

  const atLimit = data.used >= data.limit;
  const createButton = (
    <Button disabled={atLimit} onClick={() => setOpen(true)}>
      <Plus />
      Create bucket
    </Button>
  );

  return (
    <>
      <PageHeader
        title="Storage"
        action={
          <>
            <Text as="span" size="sm" tone="muted" tabular>
              {data.used} / {data.limit} buckets on your plan
            </Text>
            {createButton}
          </>
        }
      />
      <CreateResourceDialog
        title="Create bucket"
        placeholder="uploads"
        open={open}
        onOpenChange={setOpen}
        isPending={createStorage.isPending}
        onSubmit={(name) => createStorage.mutateAsync(name)}
      />
      {!data.buckets.length && (
        <Card className="py-0">
          <EmptyState icon={HardDrive} title="No buckets yet" action={createButton} />
        </Card>
      )}
      {!!data.buckets.length && (
        <Table framed>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Access</TableHead>
              <TableHead className="text-right">Created</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.buckets.map((bucket) => (
              <TableRow key={bucket.id} className="relative cursor-pointer">
                <TableCell>
                  <Link to={`/storage/${bucket.id}`} variant="plain" className="font-medium after:absolute after:inset-0">
                    {bucket.name}
                  </Link>
                </TableCell>
                <TableCell>
                  <Text as="span" size="sm" tone="muted" tabular>
                    {formatBytes(bucket.sizeBytes)} / {formatBytes(data.limitBytes)}
                  </Text>
                </TableCell>
                <TableCell>
                  <Text as="span" size="sm" tone="muted">
                    {bucket.public ? "Public" : "Private"}
                  </Text>
                </TableCell>
                <TableCell className="text-right">
                  <Text as="span" size="sm" tone="muted">
                    {formatDate(bucket.createdAt)}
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
