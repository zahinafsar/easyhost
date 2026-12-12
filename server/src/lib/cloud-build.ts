import path from "node:path";
import { env } from "./env.js";
import { LIMITS } from "./limits.js";
import { SOURCE_DIR } from "./docker.js";
import { ARTIFACT_HOST, GCP_REGION, gcpRequest } from "./gcp.js";

const BUILDER_IMAGE = "docker:27.5.1-cli";
const CACHE_IMAGE = "gcr.io/cloud-builders/gcloud";
const BUILD_TIMEOUT = "1800s";
const POLL_MS = 3000;
const UPLOAD_TIMEOUT_MS = 300000;
const MAX_WATCH_FAILURES = 20;
const CACHE_DIR = "/workspace/buildcache";
const NEW_CACHE_DIR = "/workspace/buildcache-new";
const PUSHED_MARKER = "Image pushed, deploying while the build cache is saved";
const METADATA_TOKEN_URL = "http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token";

const buildsUrl = `https://cloudbuild.googleapis.com/v1/projects/${env.gcp.projectId}/locations/${GCP_REGION}/builds`;

const expectOk = async (response: Response, action: string) => {
  if (response.ok) {
    return response;
  }
  const text = await response.text();
  throw new Error(`${action} failed (${response.status}): ${text.slice(0, 500)}`);
};

const objectUrl = (name: string) => {
  return `https://storage.googleapis.com/storage/v1/b/${env.gcp.bucket}/o/${encodeURIComponent(name)}`;
};

const uploadSource = async (name: string, body: Buffer) => {
  const url = `https://storage.googleapis.com/upload/storage/v1/b/${env.gcp.bucket}/o?uploadType=media&name=${encodeURIComponent(name)}`;
  const response = await gcpRequest(url, {
    method: "POST",
    headers: { "Content-Type": "application/gzip" },
    body: new Uint8Array(body),
  }, UPLOAD_TIMEOUT_MS);
  await expectOk(response, "Uploading build source");
};

export const removeSource = async (name: string) => {
  try {
    await gcpRequest(objectUrl(name), { method: "DELETE" });
  } catch {
    return;
  }
};

const quote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

const escapeSubstitutions = (script: string) => script.replaceAll("$", "$$$$");

const MB = 1024 * 1024;

export type BuildRequest = {
  tag: string;
  rootDir: string;
  slug: string;
  speedup: number;
};

const cacheObjectName = (slug: string) => `cache/${slug}.tar`;

const cacheUrl = (slug: string) => quote(`gs://${env.gcp.bucket}/${cacheObjectName(slug)}`);

export const removeBuildCache = async (slug: string) => {
  await removeSource(cacheObjectName(slug));
};

const restoreScript = (slug: string) => {
  return [
    `mkdir -p ${CACHE_DIR}`,
    `if gcloud storage cp ${cacheUrl(slug)} ${CACHE_DIR}.tar > /dev/null 2>&1 && tar -xf ${CACHE_DIR}.tar -C ${CACHE_DIR}; then echo "Restored build cache"; else echo "No build cache yet"; fi`,
    `rm -f ${CACHE_DIR}.tar`,
  ].join("\n");
};

const buildScript = ({ tag, rootDir }: BuildRequest) => {
  const source = quote(path.posix.join(SOURCE_DIR, rootDir));
  const maxMb = Math.floor(LIMITS.maxImageBytes / MB);
  return [
    "set -e",
    "docker buildx create --use --driver docker-container > /dev/null",
    `CACHE_FROM=""`,
    `if [ -f ${CACHE_DIR}/index.json ]; then CACHE_FROM="--cache-from type=local,src=${CACHE_DIR}"; fi`,
    `docker buildx build --progress=plain --load $CACHE_FROM --secret id=appenv,src=appenv -f Dockerfile -t ${tag} ${source}`,
    `SIZE=$(docker image inspect -f '{{.Size}}' ${tag})`,
    `echo "Image size: $((SIZE / ${MB})) MB"`,
    `if [ "$SIZE" -gt ${LIMITS.maxImageBytes} ]; then echo "Image is $((SIZE / ${MB})) MB, the limit is ${maxMb} MB. Use a smaller base image or a multi-stage build."; exit 1; fi`,
    `TOKEN=$(wget -qO- --header 'Metadata-Flavor: Google' ${METADATA_TOKEN_URL} | sed -n 's/.*"access_token" *: *"\\([^"]*\\)".*/\\1/p')`,
    `echo "$TOKEN" | docker login https://${ARTIFACT_HOST} -u oauth2accesstoken --password-stdin > /dev/null`,
    `docker push ${tag}`,
    `echo ${quote(PUSHED_MARKER)}`,
    `docker buildx build --progress=quiet $CACHE_FROM --cache-to type=local,dest=${NEW_CACHE_DIR},mode=max,ignore-error=true --secret id=appenv,src=appenv -f Dockerfile ${source} > /dev/null 2>&1 || true`,
  ].join("\n");
};

const saveScript = (slug: string) => {
  return [
    `if [ -f ${NEW_CACHE_DIR}/index.json ]; then`,
    `  if tar -cf ${NEW_CACHE_DIR}.tar -C ${NEW_CACHE_DIR} . && gcloud storage cp ${NEW_CACHE_DIR}.tar ${cacheUrl(slug)} > /dev/null 2>&1; then echo "Saved build cache"; else echo "Could not save build cache"; fi`,
    "fi",
  ].join("\n");
};

const buildOptions = (speedup: number) => {
  if (speedup === 1) {
    return { logging: "GCS_ONLY" };
  }
  return { logging: "GCS_ONLY", machineType: "E2_HIGHCPU_8" };
};

export const sourceObjectName = (deploymentId: string) => `sources/${deploymentId}.tgz`;

export const submitBuild = async (deploymentId: string, context: Buffer, build: BuildRequest) => {
  const source = sourceObjectName(deploymentId);
  await uploadSource(source, context);

  const response = await gcpRequest(buildsUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      source: { storageSource: { bucket: env.gcp.bucket, object: source } },
      steps: [
        { name: CACHE_IMAGE, entrypoint: "bash", args: ["-c", escapeSubstitutions(restoreScript(build.slug))] },
        { name: BUILDER_IMAGE, entrypoint: "sh", args: ["-c", escapeSubstitutions(buildScript(build))] },
        { name: CACHE_IMAGE, entrypoint: "bash", args: ["-c", escapeSubstitutions(saveScript(build.slug))] },
      ],
      serviceAccount: `projects/${env.gcp.projectId}/serviceAccounts/${env.gcp.serviceAccount.clientEmail}`,
      logsBucket: `gs://${env.gcp.bucket}`,
      options: buildOptions(build.speedup),
      timeout: BUILD_TIMEOUT,
      tags: ["easyhost", `deployment-${deploymentId.toLowerCase()}`],
    }),
  });
  await expectOk(response, "Starting Cloud Build");
  const operation = (await response.json()) as { metadata?: { build?: { id?: string } } };
  const buildId = operation.metadata?.build?.id;
  if (!buildId) {
    throw new Error("Cloud Build did not return a build id");
  }
  return buildId;
};

export const cancelBuild = async (buildId: string) => {
  const response = await gcpRequest(`${buildsUrl}/${buildId}:cancel`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  await expectOk(response, "Canceling Cloud Build");
};

type BuildStatus = {
  status: string;
  statusDetail?: string;
};

const getBuild = async (buildId: string) => {
  const response = await expectOk(await gcpRequest(`${buildsUrl}/${buildId}`), "Reading Cloud Build status");
  return (await response.json()) as BuildStatus;
};

const logObject = (buildId: string) => `log-${buildId}.txt`;

const readLog = async (buildId: string, offset: number) => {
  const response = await gcpRequest(`${objectUrl(logObject(buildId))}?alt=media`, {
    headers: { Range: `bytes=${offset}-` },
  });
  if (response.status === 404 || response.status === 416) {
    return "";
  }
  await expectOk(response, "Reading build log");
  return response.text();
};

const logSize = async (buildId: string) => {
  const response = await gcpRequest(objectUrl(logObject(buildId)));
  if (response.status === 404) {
    return 0;
  }
  await expectOk(response, "Reading build log size");
  const meta = (await response.json()) as { size?: string };
  return Number(meta.size ?? 0);
};

const RUNNING = ["PENDING", "QUEUED", "WORKING"];

const stripStep = (line: string) => line.replace(/^Step #\d+: /, "");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export const watchBuild = async (buildId: string, onLine: (line: string) => void, resumed: boolean) => {
  let offset = 0;
  if (resumed) {
    offset = await logSize(buildId);
    const earlier = await readLog(buildId, 0);
    if (earlier.split("\n").some((line) => stripStep(line) === PUSHED_MARKER)) {
      return;
    }
  }
  let partial = "";
  let pushed = false;

  const drain = async () => {
    const chunk = await readLog(buildId, offset);
    if (!chunk) {
      return;
    }
    offset += Buffer.byteLength(chunk);
    const lines = (partial + chunk).split("\n");
    partial = lines.pop() ?? "";
    for (const line of lines) {
      if (pushed) {
        return;
      }
      const text = stripStep(line);
      onLine(text);
      if (text === PUSHED_MARKER) {
        pushed = true;
      }
    }
  };

  let failures = 0;
  while (true) {
    let build: BuildStatus;
    try {
      build = await getBuild(buildId);
      await drain();
      failures = 0;
      if (pushed) {
        return;
      }
    } catch (error) {
      failures += 1;
      if (failures >= MAX_WATCH_FAILURES) {
        throw error;
      }
      console.error(`[cloud-build] watching ${buildId} failed (${failures}/${MAX_WATCH_FAILURES})`, error);
      await sleep(POLL_MS);
      continue;
    }
    if (!RUNNING.includes(build.status)) {
      await drain();
      if (pushed) {
        return;
      }
      if (partial) {
        onLine(stripStep(partial));
      }
      if (build.status !== "SUCCESS") {
        let message = `Build ${build.status.toLowerCase()}`;
        if (build.statusDetail) {
          message += `: ${build.statusDetail}`;
        }
        throw new Error(message);
      }
      return;
    }
    await sleep(POLL_MS);
  }
};
