import { Hono } from "hono";
import { prisma } from "../lib/prisma.js";
import {
  S3_REGION,
  bucketSize,
  listAllObjects,
  bucketBaseUrl,
  minio,
  objectUrl,
  s3Endpoint,
} from "../lib/minio.js";
import { enforceProject, ownedBucketsWhere, projectEntitlement } from "../lib/billing.js";
import { createBucketIn, deleteBucket, rotateBucketKeys, setBucketVisibility } from "../lib/ai-apps.js";
import { validate } from "../lib/validator.js";
import { bucketVisibilitySchema, createBucketSchema, listObjectsSchema, objectKeySchema } from "../lib/validations.js";
import { requireUser } from "../middleware/require-user.js";
import { requireProject } from "../middleware/require-project.js";
import type { Bucket } from "@prisma/client";
import type { UserEnv } from "../lib/types.js";

const findBucket = (projectId: string, id: string) => prisma.bucket.findFirst({ where: { id, projectId } });

const summary = (bucket: Bucket) => ({
  id: bucket.id,
  name: bucket.name,
  minioName: bucket.minioName,
  public: bucket.public,
  baseUrl: bucketBaseUrl(bucket),
  createdAt: bucket.createdAt,
});

const withCredentials = (bucket: Bucket) => ({
  ...summary(bucket),
  s3: {
    endpoint: s3Endpoint(),
    region: S3_REGION,
    bucket: bucket.minioName,
    accessKeyId: bucket.accessKey,
    secretAccessKey: bucket.secretKey,
  },
});

export const storageRoutes = new Hono<UserEnv>()
  .use(requireUser)
  .use(requireProject)
  .get("/buckets", async (c) => {
    const buckets = await prisma.bucket.findMany({
      where: { projectId: c.get("projectId") },
      orderBy: { createdAt: "desc" },
    });
    const entitlement = await projectEntitlement(c.get("projectId"));
    const used = await prisma.bucket.count({ where: ownedBucketsWhere(entitlement.ownerId) });
    const items = await Promise.all(buckets.map(async (bucket) => ({ ...summary(bucket), sizeBytes: await bucketSize(bucket.minioName) })));
    return c.json({ buckets: items, limit: entitlement.limits.buckets, used, limitBytes: entitlement.limits.storageBytes });
  })
  .post("/buckets", validate("json", createBucketSchema), async (c) => {
    const projectId = c.get("projectId");
    const { name } = c.req.valid("json");

    const result = await createBucketIn(projectId, name);
    if ("error" in result) {
      return c.json({ error: result.error }, 400);
    }
    return c.json({ bucket: withCredentials(result.bucket) }, 201);
  })
  .delete("/buckets/:id", async (c) => {
    const bucket = await findBucket(c.get("projectId"), c.req.param("id"));
    if (!bucket) {
      return c.json({ error: "Bucket not found" }, 404);
    }

    await deleteBucket(bucket);
    await enforceProject(c.get("projectId"), { quotas: true }).catch((error) => console.error("[storage] enforce after delete failed", error));
    return c.json({ message: "Bucket deleted" });
  })
  .patch("/buckets/:id", validate("json", bucketVisibilitySchema), async (c) => {
    const bucket = await findBucket(c.get("projectId"), c.req.param("id"));
    if (!bucket) {
      return c.json({ error: "Bucket not found" }, 404);
    }

    const updated = await setBucketVisibility(bucket, c.req.valid("json").public);
    return c.json({ bucket: withCredentials(updated) });
  })
  .post("/buckets/:id/rotate-keys", async (c) => {
    const bucket = await findBucket(c.get("projectId"), c.req.param("id"));
    if (!bucket) {
      return c.json({ error: "Bucket not found" }, 404);
    }

    const updated = await rotateBucketKeys(bucket);
    return c.json({ bucket: withCredentials(updated) });
  })
  .get("/buckets/:id/objects", validate("query", listObjectsSchema), async (c) => {
    const bucket = await findBucket(c.get("projectId"), c.req.param("id"));
    if (!bucket) {
      return c.json({ error: "Bucket not found" }, 404);
    }

    const objects = await listAllObjects(bucket, c.req.valid("query").prefix);
    return c.json({ bucket: withCredentials(bucket), objects });
  })
  .post("/buckets/:id/objects", async (c) => {
    const bucket = await findBucket(c.get("projectId"), c.req.param("id"));
    if (!bucket) {
      return c.json({ error: "Bucket not found" }, 404);
    }

    const body = await c.req.parseBody();
    const file = body.file;
    let prefix = "";
    if (typeof body.prefix === "string") {
      prefix = body.prefix;
    }
    if (!(file instanceof File)) {
      return c.json({ error: "File is required" }, 400);
    }

    const key = `${prefix}${file.name}`;
    await minio.putObject(bucket.minioName, key, Buffer.from(await file.arrayBuffer()), file.size, {
      "Content-Type": file.type || "application/octet-stream",
    });
    return c.json({ key, url: await objectUrl(bucket, key) }, 201);
  })
  .delete("/buckets/:id/objects", validate("query", objectKeySchema), async (c) => {
    const bucket = await findBucket(c.get("projectId"), c.req.param("id"));
    if (!bucket) {
      return c.json({ error: "Bucket not found" }, 404);
    }

    await minio.removeObject(bucket.minioName, c.req.valid("query").key);
    return c.json({ message: "Object deleted" });
  });
