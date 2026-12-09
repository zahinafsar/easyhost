const REDIRECTS: Record<string, string> = {
  "/learn": "/guides",
  "/learn/what-is-a-database-migration": "/products/postgres",
  "/learn/what-is-a-connection-string": "/products/postgres",
  "/learn/what-is-a-shadow-database": "/errors/prisma-p3014",
  "/learn/what-is-connection-pooling": "/errors/too-many-connections",
  "/learn/what-is-object-storage": "/products/storage",
  "/learn/what-is-s3-compatible-storage": "/products/storage",
  "/learn/what-is-a-presigned-url": "/products/storage",
  "/learn/what-is-musl-alpine": "/errors/sharp-musl",
  "/learn/what-is-node-lts": "/languages/nodejs",
  "/learn/localhost-vs-0-0-0-0": "/errors/app-not-listening",
  "/learn/what-is-an-environment-variable": "/guides/build-time-environment-variables",
  "/learn/what-is-paas": "/products/app-hosting",
  "/learn/what-is-serverless": "/products/app-hosting",
  "/learn/what-is-a-container": "/products/app-hosting",
  "/learn/what-is-a-cold-start": "/products/app-hosting",
  "/learn/what-is-an-a-record": "/products/custom-domains",
  "/learn/what-is-a-cname-record": "/products/custom-domains",
  "/learn/what-is-dns-propagation": "/products/custom-domains",
  "/learn/what-is-a-tls-certificate": "/products/custom-domains",
  "/learn/what-is-a-reverse-proxy": "/products/custom-domains",
  "/learn/what-is-a-dockerfile": "/guides/write-a-dockerfile",
  "/learn/what-is-ssr": "/frameworks",
  "/learn/what-is-a-monorepo": "/docs",
  "/learn/what-is-llms-txt": "/docs",
  "/learn/ephemeral-filesystem": "/errors/file-disappeared",
  "/learn/what-is-an-agent-skill": "/products/agent-skill",
  "/learn/what-is-a-lockfile": "/errors/npm-ci-out-of-sync",
  "/errors/easyhost-domain-rejected": "/errors/domain-verify-failed",
  "/errors/too-many-projects": "/errors/too-many-apps",
};

const NOINDEX_FILES = new Set(["/install.sh", "/install.ps1", "/llms.txt", "/llms-index.json", "/sitemap.xml"]);

export const marketingRedirect = (path: string) => {
  const target = REDIRECTS[path];
  if (target) {
    return target;
  }
  if (path.startsWith("/learn/")) {
    return "/guides";
  }
  return null;
};

export const isNoindexFile = (path: string) => NOINDEX_FILES.has(path);
