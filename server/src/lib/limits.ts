export const LIMITS = {
  aiPromptsPerDay: 30,
  aiFiles: 200,
  aiFileBytes: 262144,
  aiAssetBytes: 5242880,
  aiAttachments: 5,
  buckets: 10,
  databases: 10,
  concurrentBuilds: 5,
  appMemoryBytes: 256 * 1024 * 1024,
  appNanoCpus: 500_000_000,
  appPids: 256,
  maxImageBytes: 1024 * 1024 * 1024,
} as const;
