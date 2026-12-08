import { createHmac, createPrivateKey, timingSafeEqual } from "node:crypto";
import { Readable } from "node:stream";
import { createGunzip, createGzip } from "node:zlib";
import { SignJWT, jwtVerify } from "jose";
import { extract, pack } from "tar-stream";
import { env } from "./env.js";

const API = "https://api.github.com";
const MAX_SOURCE_BYTES = 500 * 1024 * 1024;
const MAX_PAGES = 10;
const STATE_SECRET = new TextEncoder().encode(`${env.jwtSecret}:github-state`);
const privateKey = createPrivateKey(env.github.privateKey);
const tokens = new Map<string, { token: string; expiresAt: number }>();

export const CALLBACK_URL = `${env.apiUrl}/api/github/callback`;

export type GithubCommit = { sha: string; message: string };

export class GithubError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const appJwt = () => {
  const now = Math.floor(Date.now() / 1000);
  return new SignJWT({})
    .setProtectedHeader({ alg: "RS256" })
    .setIssuer(env.github.appId)
    .setIssuedAt(now - 60)
    .setExpirationTime(now + 540)
    .sign(privateKey);
};

const request = async (path: string, token: string, init: RequestInit = {}) => {
  const response = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "reverhost",
      ...init.headers,
    },
  });
  if (!response.ok) {
    let message = `GitHub request failed with ${response.status}`;
    const body = (await response.json().catch(() => null)) as { message?: string } | null;
    if (body?.message) {
      message = `GitHub: ${body.message}`;
    }
    throw new GithubError(message, response.status);
  }
  return response;
};

const installationToken = async (installationId: string) => {
  const cached = tokens.get(installationId);
  if (cached && cached.expiresAt - Date.now() > 5 * 60 * 1000) {
    return cached.token;
  }
  const response = await request(`/app/installations/${installationId}/access_tokens`, await appJwt(), { method: "POST" });
  const body = (await response.json()) as { token: string; expires_at: string };
  tokens.set(installationId, { token: body.token, expiresAt: new Date(body.expires_at).getTime() });
  return body.token;
};

const paginate = async <T>(path: string, token: string, pick: (body: unknown) => T[]) => {
  const items: T[] = [];
  for (let page = 1; page <= MAX_PAGES; page += 1) {
    const response = await request(`${path}?per_page=100&page=${page}`, token);
    const batch = pick(await response.json());
    items.push(...batch);
    if (batch.length < 100) {
      break;
    }
  }
  return items;
};

export const installUrl = (state: string) => {
  return `https://github.com/apps/${env.github.slug}/installations/new?state=${encodeURIComponent(state)}`;
};

export const authorizeUrl = (state: string) => {
  const params = new URLSearchParams({ client_id: env.github.clientId, redirect_uri: CALLBACK_URL, state });
  return `https://github.com/login/oauth/authorize?${params}`;
};

export const createState = (userId: string, returnTo: string) => {
  return new SignJWT({ purpose: "github", returnTo })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(userId)
    .setExpirationTime("30m")
    .sign(STATE_SECRET);
};

export const readState = async (state: string) => {
  try {
    const { payload } = await jwtVerify<{ purpose: string; returnTo: string }>(state, STATE_SECRET);
    if (payload.purpose !== "github" || !payload.sub) {
      return null;
    }
    return { userId: payload.sub, returnTo: payload.returnTo };
  } catch {
    return null;
  }
};

export const userInstallations = async (code: string) => {
  const response = await fetch("https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { Accept: "application/json", "Content-Type": "application/json", "User-Agent": "reverhost" },
    body: JSON.stringify({ client_id: env.github.clientId, client_secret: env.github.clientSecret, code, redirect_uri: CALLBACK_URL }),
  });
  const body = (await response.json().catch(() => null)) as { access_token?: string; error_description?: string } | null;
  if (!body?.access_token) {
    throw new GithubError(body?.error_description ?? "GitHub sign in failed", 400);
  }
  return paginate(`/user/installations`, body.access_token, (data) => {
    const list = (data as { installations: { id: number; account: { login: string; type: string } | null }[] }).installations;
    return list.map((item) => ({
      installationId: String(item.id),
      accountLogin: item.account?.login ?? "unknown",
      accountType: item.account?.type ?? "User",
    }));
  });
};

export const installationRepos = async (installationId: string) => {
  const token = await installationToken(installationId);
  return paginate(`/installation/repositories`, token, (data) => {
    const list = (data as { repositories: { id: number; full_name: string; private: boolean; default_branch: string }[] }).repositories;
    return list.map((repo) => ({ id: String(repo.id), fullName: repo.full_name, private: repo.private, defaultBranch: repo.default_branch }));
  });
};

export const repoInfo = async (installationId: string, repo: string) => {
  const token = await installationToken(installationId);
  const response = await request(`/repos/${repo}`, token);
  const body = (await response.json()) as { id: number; full_name: string; default_branch: string };
  return { id: String(body.id), fullName: body.full_name, defaultBranch: body.default_branch };
};

export const repoBranches = async (installationId: string, repo: string) => {
  const token = await installationToken(installationId);
  return paginate(`/repos/${repo}/branches`, token, (data) => {
    return (data as { name: string }[]).map((branch) => branch.name);
  });
};

export const branchHead = async (installationId: string, repo: string, branch: string): Promise<GithubCommit> => {
  const token = await installationToken(installationId);
  const response = await request(`/repos/${repo}/commits/${encodeURIComponent(branch)}`, token);
  const body = (await response.json()) as { sha: string; commit: { message: string } };
  return { sha: body.sha, message: body.commit.message };
};

const collect = async (stream: NodeJS.ReadableStream) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
};

const stripTopFolder = async (archive: Buffer) => {
  const tar = pack();
  const output = collect(tar.pipe(createGzip()));
  const source = extract();
  const gunzip = createGunzip();
  gunzip.on("error", (error) => source.destroy(error));
  Readable.from([archive]).pipe(gunzip).pipe(source);

  for await (const entry of source) {
    const name = entry.header.name.split("/").slice(1).join("/");
    if (!name || (entry.header.type !== "file" && entry.header.type !== "directory")) {
      entry.resume();
      continue;
    }
    const header = { name, type: entry.header.type, mode: entry.header.mode, size: entry.header.size, mtime: entry.header.mtime };
    if (header.type === "directory") {
      tar.entry(header);
      entry.resume();
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      const sink = tar.entry(header, (error) => {
        if (error) {
          reject(error);
          return;
        }
        resolve();
      });
      entry.pipe(sink);
    });
  }

  tar.finalize();
  return output;
};

export const downloadSource = async (installationId: string, repo: string, sha: string) => {
  const token = await installationToken(installationId);
  const response = await request(`/repos/${repo}/tarball/${sha}`, token);
  if (!response.body) {
    throw new GithubError("GitHub returned an empty archive", 502);
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    size += value.length;
    if (size > MAX_SOURCE_BYTES) {
      await reader.cancel();
      throw new GithubError("The repository archive is larger than 500 MB", 400);
    }
    chunks.push(Buffer.from(value));
  }
  return stripTopFolder(Buffer.concat(chunks));
};

export const verifyWebhook = (body: string, signature: string | undefined) => {
  if (!signature?.startsWith("sha256=")) {
    return false;
  }
  const expected = Buffer.from(`sha256=${createHmac("sha256", env.github.webhookSecret).update(body).digest("hex")}`);
  const received = Buffer.from(signature);
  return expected.length === received.length && timingSafeEqual(expected, received);
};
