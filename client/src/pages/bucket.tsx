import { useRef, useState } from "react";
import { useNavigate, useParams } from "react-router";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft, ExternalLink, Eye, EyeOff, File, Folder, Globe, KeyRound, Link2, Lock, Plug, Trash2, Upload } from "lucide-react";
import { toast } from "sonner";
import {
  Button,
  buttonVariants,
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  HStack,
  Icon,
  IconButton,
  Input,
  Link,
  Skeleton,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableEmpty,
  TableHead,
  TableHeader,
  TableRow,
  Text,
} from "@/components/ui";
import { PageHeader } from "@/components/page-header";
import { ConfirmButton } from "@/components/confirm-button";
import { Facts } from "@/components/facts";
import { SecretField } from "@/components/resources/secret-field";
import { api, unwrap, upload } from "@/lib/api";
import { storageQuery, userQuery } from "@/lib/queries";
import { formatBytes, formatDate } from "@/lib/format";
import { useApiMutation } from "@/hooks/use-api-mutation";

export const BucketPage = () => {
  const { id = "" } = useParams();
  const navigate = useNavigate();
  const [prefix, setPrefix] = useState("");
  const [revealed, setRevealed] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const { data, isLoading } = useQuery(storageQuery().objects(id, prefix));
  const usage = useQuery(storageQuery().buckets());

  const invalidate = [storageQuery().all];

  const uploadFiles = useApiMutation({
    mutationFn: async (files: File[]) => {
      for (const file of files) {
        const form = new FormData();
        form.append("file", file);
        form.append("prefix", prefix);
        await upload(`/api/storage/buckets/${id}/objects`, form);
      }
    },
    invalidate,
    success: "Upload complete",
  });

  const removeObject = useApiMutation({
    mutationFn: (key: string) => unwrap(api.storage.buckets[":id"].objects.$delete({ param: { id }, query: { key } })),
    invalidate,
    success: "File deleted",
  });

  const rotateKeys = useApiMutation({
    mutationFn: () => unwrap(api.storage.buckets[":id"]["rotate-keys"].$post({ param: { id } })),
    invalidate,
    success: "Keys rotated. Update the credentials in your apps.",
  });

  const setVisibility = useApiMutation({
    mutationFn: (isPublic: boolean) => unwrap(api.storage.buckets[":id"].$patch({ param: { id }, json: { public: isPublic } })),
    invalidate,
    success: "Access updated",
  });

  const removeBucket = useApiMutation({
    mutationFn: () => unwrap(api.storage.buckets[":id"].$delete({ param: { id } })),
    invalidate: [storageQuery().all, userQuery().all],
    success: "Bucket deleted",
    onSuccess: () => navigate("/storage"),
  });

  const copy = async (value: string, message: string) => {
    await navigator.clipboard.writeText(value);
    toast.success(message);
  };

  if (isLoading || !data) {
    return (
      <Stack gap={6}>
        <Skeleton className="h-20 w-full rounded-xl" />
        <Skeleton className="h-64 w-full rounded-xl" />
      </Stack>
    );
  }

  const { bucket, objects } = data;
  const parentPrefix = prefix.split("/").slice(0, -2).join("/");
  const { s3 } = bucket;

  const credentials = [
    { label: "Endpoint", value: s3.endpoint, secret: false },
    { label: "Region", value: s3.region, secret: false },
    { label: "Bucket", value: s3.bucket, secret: false },
    { label: "Access key ID", value: s3.accessKeyId, secret: false },
    { label: "Secret access key", value: s3.secretAccessKey, secret: true },
  ];

  const displayValue = (credential: { value: string; secret: boolean }) => {
    if (credential.secret && !revealed) {
      return "*".repeat(credential.value.length);
    }
    return credential.value;
  };

  let usedLabel = "...";
  const current = usage.data?.buckets.find((bucket) => bucket.id === id);
  if (usage.data && current) {
    usedLabel = `${formatBytes(current.sizeBytes)} / ${formatBytes(usage.data.limitBytes)}`;
  }

  let accessLabel = "Private";
  let visibilityTitle = "Make bucket public?";
  let visibilityDescription = "Anyone with a file's URL will be able to read every file in this bucket. Never keep secrets or private user files in a public bucket.";
  let visibilityLabel = "Make public";
  let VisibilityIcon = Globe;
  let linkMessage = "Link copied. It expires in 1 hour.";
  if (bucket.public) {
    accessLabel = "Public";
    visibilityTitle = "Make bucket private?";
    visibilityDescription = "Public file URLs stop working immediately. Files stay readable with the S3 keys and through expiring links.";
    visibilityLabel = "Make private";
    VisibilityIcon = Lock;
    linkMessage = "Link copied";
  }

  const facts = [
    { label: "Used", value: usedLabel },
    { label: "Access", value: accessLabel },
    { label: "Region", value: s3.region },
    { label: "Endpoint", value: <span className="font-mono text-[13px]">{s3.endpoint}</span> },
  ];
  if (bucket.baseUrl) {
    facts.push({ label: "Public URL", value: <span className="font-mono text-[13px]">{bucket.baseUrl}</span> });
  }

  let revealLabel = "Show";
  let RevealIcon = Eye;
  if (revealed) {
    revealLabel = "Hide";
    RevealIcon = EyeOff;
  }

  return (
    <>
      <PageHeader
        title={bucket.name}
        action={
          <>
            <Input
              ref={fileInput}
              type="file"
              multiple
              className="hidden"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                event.target.value = "";
                if (files.length) {
                  uploadFiles.mutate(files);
                }
              }}
            />
            <Dialog>
              <DialogTrigger asChild>
                <Button variant="secondary">
                  <Plug />
                  Connect
                </Button>
              </DialogTrigger>
              <DialogContent size="lg" aria-describedby={undefined}>
                <DialogHeader>
                  <DialogTitle>S3 credentials</DialogTitle>
                </DialogHeader>
                <Stack gap={4}>
                  {credentials.map((credential) => (
                    <SecretField key={credential.label} label={credential.label} display={displayValue(credential)} onCopy={() => copy(credential.value, "Copied")} />
                  ))}
                </Stack>
                <DialogFooter>
                  <Button variant="ghost" onClick={() => setRevealed(!revealed)}>
                    <RevealIcon />
                    {revealLabel}
                  </Button>
                  <ConfirmButton
                    title="Rotate keys?"
                    description="The current access key stops working immediately. Apps using it must be updated."
                    confirmLabel="Rotate"
                    onConfirm={() => rotateKeys.mutate(undefined)}
                  >
                    <Button variant="secondary" disabled={rotateKeys.isPending}>
                      <KeyRound />
                      Rotate keys
                    </Button>
                  </ConfirmButton>
                </DialogFooter>
              </DialogContent>
            </Dialog>
            <Button onClick={() => fileInput.current?.click()} loading={uploadFiles.isPending}>
              {!uploadFiles.isPending && <Upload />}
              {uploadFiles.isPending ? "Uploading..." : "Upload"}
            </Button>
            <ConfirmButton title={visibilityTitle} description={visibilityDescription} confirmLabel={visibilityLabel} onConfirm={() => setVisibility.mutate(!bucket.public)}>
              <Button variant="secondary" disabled={setVisibility.isPending}>
                <VisibilityIcon />
                {visibilityLabel}
              </Button>
            </ConfirmButton>
            <ConfirmButton
              title={`Delete ${bucket.name}?`}
              description="All files in this bucket will be permanently deleted."
              onConfirm={() => removeBucket.mutate(undefined)}
            >
              <Button variant="destructive">
                <Trash2 />
                Delete
              </Button>
            </ConfirmButton>
          </>
        }
      />
      <Facts className="mb-6" items={facts} />
      <Stack gap={3} className="min-w-0">
        <HStack gap={1} className="min-h-6">
          <Text as="span" size="sm" mono tone="muted">
            /{prefix}
          </Text>
        </HStack>
        <Table framed>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Size</TableHead>
              <TableHead>Modified</TableHead>
              <TableHead className="w-32" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {prefix && (
              <TableRow className="cursor-pointer" onClick={() => setPrefix(parentPrefix && `${parentPrefix}/`)}>
                <TableCell colSpan={4}>
                  <HStack gap={2}>
                    <Icon icon={ChevronLeft} tone="muted" />
                    <Text as="span" size="sm" tone="muted">
                      Back
                    </Text>
                  </HStack>
                </TableCell>
              </TableRow>
            )}
            {!objects.length && <TableEmpty colSpan={4}>No files</TableEmpty>}
            {objects.map((object) => {
              const name = object.key.slice(prefix.length);
              if (object.isFolder) {
                return (
                  <TableRow key={object.key} className="cursor-pointer" onClick={() => setPrefix(object.key)}>
                    <TableCell colSpan={4}>
                      <HStack gap={2}>
                        <Icon icon={Folder} tone="muted" />
                        <Text as="span" weight="medium">
                          {name}
                        </Text>
                      </HStack>
                    </TableCell>
                  </TableRow>
                );
              }
              return (
                <TableRow key={object.key}>
                  <TableCell>
                    <HStack gap={2}>
                      <Icon icon={File} tone="muted" />
                      <Text as="span">{name}</Text>
                    </HStack>
                  </TableCell>
                  <TableCell>
                    <Text as="span" size="sm" tone="muted" tabular>
                      {formatBytes(object.size)}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <Text as="span" size="sm" tone="muted">
                      {formatDate(object.lastModified)}
                    </Text>
                  </TableCell>
                  <TableCell>
                    <HStack gap={1} justify="end">
                      {object.url && (
                        <>
                          <Link href={object.url} variant="plain" inline={false} aria-label="Open file" className={buttonVariants({ variant: "ghost", size: "icon-sm" })}>
                            <ExternalLink />
                          </Link>
                          <IconButton icon={Link2} label="Copy link" onClick={() => copy(object.url as string, linkMessage)} />
                        </>
                      )}
                      <ConfirmButton title="Delete file?" description={object.key} onConfirm={() => removeObject.mutate(object.key)}>
                        <IconButton icon={Trash2} label="Delete file" tooltip={false} />
                      </ConfirmButton>
                    </HStack>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </Stack>
    </>
  );
};
