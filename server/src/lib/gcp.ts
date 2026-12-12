import { GoogleAuth } from "google-auth-library";
import { env } from "./env.js";

export const GCP_REGION = "europe-west3";
export const ARTIFACT_HOST = `${GCP_REGION}-docker.pkg.dev`;
export const ARTIFACT_REPO = "apps";

const REQUEST_TIMEOUT_MS = 30000;

const auth = new GoogleAuth({
  credentials: {
    client_email: env.gcp.serviceAccount.clientEmail,
    private_key: env.gcp.serviceAccount.privateKey,
  },
  scopes: ["https://www.googleapis.com/auth/cloud-platform"],
});

export const gcpAccessToken = async () => {
  const token = await auth.getAccessToken();
  if (!token) {
    throw new Error("Could not get a Google Cloud access token");
  }
  return token;
};

export const gcpRequest = async (url: string, init: RequestInit = {}, timeoutMs = REQUEST_TIMEOUT_MS) => {
  const token = await gcpAccessToken();
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${token}`);
  return fetch(url, { ...init, headers, signal: AbortSignal.timeout(timeoutMs) });
};
