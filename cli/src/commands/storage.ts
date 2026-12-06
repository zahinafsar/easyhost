import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import pc from "picocolors";
import { json, request } from "../lib/api.js";
import { resolveProject, type ProjectOption } from "../lib/project.js";
import { pickNamed } from "./db.js";
import { confirmed, fail, formatBytes, log, output } from "../lib/ui.js";

type Bucket = { id: string; name: string; minioName: string; baseUrl: string; createdAt: string };

type BucketWithCredentials = Bucket & {
  s3: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string };
};

type StorageObject = { key: string; size: number; lastModified: string | null; isFolder: boolean; url: string | null };

type BucketOption = ProjectOption & { bucket?: string };

type BucketList = { buckets: (Bucket & { sizeBytes: number })[]; limit: number; used: number; limitBytes: number };

const findBucket = async (options: BucketOption) => {
  const project = await resolveProject(options);
  const { buckets, limitBytes } = await request<BucketList>("/storage/buckets", {}, project.id);
  const bucket = pickNamed(buckets, options.bucket, "bucket", "--bucket", "ezhst storage create");
  return { project, bucket, usedBytes: bucket.sizeBytes, limitBytes };
};

export const listBuckets = async (options: ProjectOption) => {
  const project = await resolveProject(options);
  const data = await request<BucketList>("/storage/buckets", {}, project.id);
  output(data, () => {
    log.info(`${data.used} / ${data.limit} buckets on your plan`);
    if (!data.buckets.length) {
      log.info("No buckets.");
      return;
    }
    for (const bucket of data.buckets) {
      log.info(`${bucket.name.padEnd(32)} ${formatBytes(bucket.sizeBytes)} / ${formatBytes(data.limitBytes)}  ${pc.dim(bucket.baseUrl)}`);
    }
  });
};

const listObjects = async (projectId: string, bucketId: string, prefix = "") => {
  const query = new URLSearchParams({ prefix });
  return request<{ bucket: BucketWithCredentials; objects: StorageObject[] }>(
    `/storage/buckets/${bucketId}/objects?${query}`,
    {},
    projectId,
  );
};

const printCredentials = (bucket: BucketWithCredentials) => {
  log.info(`${pc.bold(bucket.name)} ${pc.dim(`(${bucket.minioName})`)}`);
  log.info(`Public URL:        ${bucket.baseUrl}/<key>`);
  log.info(`S3 endpoint:       ${bucket.s3.endpoint}`);
  log.info(`Region:            ${bucket.s3.region}`);
  log.info(`Bucket:            ${bucket.s3.bucket}`);
  log.info(`Access key ID:     ${bucket.s3.accessKeyId}`);
  log.info(`Secret access key: ${bucket.s3.secretAccessKey}`);
  log.dim("Use path-style addressing (forcePathStyle: true).");
};

export const storageInfo = async (options: BucketOption) => {
  const { project, bucket, usedBytes, limitBytes } = await findBucket(options);
  const { bucket: detail } = await listObjects(project.id, bucket.id);
  output({ bucket: detail, usedBytes, limitBytes }, () => {
    printCredentials(detail);
    log.info(`Used: ${formatBytes(usedBytes)} of ${formatBytes(limitBytes)}`);
  });
};

export const createStorage = async (name: string, options: ProjectOption) => {
  const project = await resolveProject(options);
  const { bucket } = await request<{ bucket: BucketWithCredentials }>("/storage/buckets", json("POST", { name }), project.id);
  output({ bucket }, () => {
    log.success("Bucket created");
    printCredentials(bucket);
  });
};

export const rotateStorageKeys = async (options: BucketOption) => {
  const { project, bucket } = await findBucket(options);
  const result = await request<{ bucket: BucketWithCredentials }>(
    `/storage/buckets/${bucket.id}/rotate-keys`,
    { method: "POST" },
    project.id,
  );
  output(result, () => {
    log.success("Keys rotated. The old keys no longer work.");
    printCredentials(result.bucket);
  });
};

export const listStorage = async (prefix: string | undefined, options: BucketOption) => {
  const { project, bucket } = await findBucket(options);
  const { objects } = await listObjects(project.id, bucket.id, prefix);
  output({ objects }, () => {
    if (!objects.length) {
      log.info("No files.");
      return;
    }
    for (const object of objects) {
      if (object.isFolder) {
        log.info(pc.bold(object.key));
        continue;
      }
      log.info(`${object.key.padEnd(48)} ${formatBytes(object.size).padStart(10)}  ${pc.dim(object.url ?? "")}`);
    }
  });
};

export const uploadStorage = async (files: string[], options: BucketOption & { prefix?: string }) => {
  const { project, bucket } = await findBucket(options);
  const uploaded: { key: string; url: string }[] = [];
  for (const file of files) {
    const form = new FormData();
    form.append("file", new Blob([readFileSync(file)]), path.basename(file));
    if (options.prefix) {
      form.append("prefix", options.prefix);
    }
    const result = await request<{ key: string; url: string }>(
      `/storage/buckets/${bucket.id}/objects`,
      { method: "POST", body: form },
      project.id,
    );
    uploaded.push(result);
    log.success(`Uploaded ${result.key}: ${result.url}`);
  }
  output({ uploaded }, () => undefined);
};

export const downloadStorage = async (key: string, destination: string | undefined, options: BucketOption) => {
  const { bucket } = await findBucket(options);
  const url = `${bucket.baseUrl}/${encodeURI(key)}`;
  const res = await fetch(url);
  if (!res.ok) {
    fail(`Could not download ${key} (status ${res.status}).`);
  }
  const target = destination ?? path.basename(key);
  writeFileSync(target, Buffer.from(await res.arrayBuffer()));
  output({ key, path: target }, () => log.success(`Saved ${key} to ${target}`));
};

export const removeStorageObject = async (key: string, options: BucketOption) => {
  const { project, bucket } = await findBucket(options);
  const query = new URLSearchParams({ key });
  const result = await request<{ message: string }>(
    `/storage/buckets/${bucket.id}/objects?${query}`,
    { method: "DELETE" },
    project.id,
  );
  output(result, () => log.success(`Deleted ${key}`));
};

export const deleteStorage = async (options: BucketOption & { yes?: boolean }) => {
  const { project, bucket } = await findBucket(options);
  confirmed(options.yes, `Deleting bucket ${bucket.name} removes every file in it.`);
  const result = await request<{ message: string }>(`/storage/buckets/${bucket.id}`, { method: "DELETE" }, project.id);
  output(result, () => log.success("Bucket deleted"));
};
