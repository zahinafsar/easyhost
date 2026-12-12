import { env } from "./env.js";
import { docker, removeImage } from "./docker.js";
import { ARTIFACT_HOST, ARTIFACT_REPO, GCP_REGION, gcpAccessToken, gcpRequest } from "./gcp.js";

export const APP_IMAGE_PREFIX = `${ARTIFACT_HOST}/${env.gcp.projectId}/${ARTIFACT_REPO}/`;

export const imageTag = (slug: string, deploymentId: string) => `${APP_IMAGE_PREFIX}${slug}:${deploymentId.toLowerCase()}`;

const packageUrl = (slug: string) => {
  return `https://artifactregistry.googleapis.com/v1/projects/${env.gcp.projectId}/locations/${GCP_REGION}/repositories/${ARTIFACT_REPO}/packages/${encodeURIComponent(slug)}`;
};

const parseTag = (tag: string) => {
  if (!tag.startsWith(APP_IMAGE_PREFIX)) {
    return null;
  }
  const rest = tag.slice(APP_IMAGE_PREFIX.length);
  const index = rest.lastIndexOf(":");
  if (index === -1) {
    return null;
  }
  return { slug: rest.slice(0, index), reference: rest.slice(index + 1) };
};

const removeFromRegistry = async (tag: string) => {
  const parsed = parseTag(tag);
  if (!parsed) {
    return;
  }
  try {
    await gcpRequest(`${packageUrl(parsed.slug)}/tags/${encodeURIComponent(parsed.reference)}`, { method: "DELETE" });
  } catch (error) {
    console.error(`Failed to remove ${tag} from the registry`, error);
  }
};

export const removeAppImage = async (tag: string) => {
  await removeImage(tag);
  await removeFromRegistry(tag);
};

export const removeAppPackage = async (slug: string) => {
  try {
    await gcpRequest(packageUrl(slug), { method: "DELETE" });
  } catch (error) {
    console.error(`Failed to remove ${slug} images from the registry`, error);
  }
};

export const pullImage = async (tag: string, onLog: (line: string) => void) => {
  const stream = await docker.pull(tag, {
    authconfig: { username: "oauth2accesstoken", password: await gcpAccessToken(), serveraddress: ARTIFACT_HOST },
  });
  await new Promise<void>((resolve, reject) => {
    docker.modem.followProgress(
      stream,
      (error: Error | null) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      },
      (event: { status?: string; id?: string; error?: string }) => {
        if (event.error) {
          onLog(event.error);
        }
      },
    );
  });
  onLog("Image downloaded");
};
