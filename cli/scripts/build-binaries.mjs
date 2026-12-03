import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { platform } from "node:os";

const TARGETS = [
  { bun: "bun-darwin-arm64", name: "ezhst-darwin-arm64" },
  { bun: "bun-darwin-x64", name: "ezhst-darwin-x64" },
  { bun: "bun-linux-x64-baseline", name: "ezhst-linux-x64" },
  { bun: "bun-linux-arm64", name: "ezhst-linux-arm64" },
  { bun: "bun-linux-x64-musl-baseline", name: "ezhst-linux-x64-musl" },
  { bun: "bun-linux-arm64-musl", name: "ezhst-linux-arm64-musl" },
  { bun: "bun-windows-x64-baseline", name: "ezhst-windows-x64.exe" },
];

const root = new URL("../", import.meta.url);
const outDir = new URL("bin/", root);

execFileSync("node", [new URL("scripts/embed.mjs", root).pathname], { stdio: "inherit" });

rmSync(outDir, { recursive: true, force: true });
mkdirSync(outDir, { recursive: true });

const checksums = [];
for (const target of TARGETS) {
  const outfile = new URL(target.name, outDir).pathname;
  execFileSync(
    "bun",
    ["build", "src/index.ts", "--compile", "--minify", `--target=${target.bun}`, `--outfile=${outfile}`],
    { cwd: root.pathname, stdio: "inherit" },
  );
  if (target.bun.startsWith("bun-darwin") && platform() === "darwin") {
    execFileSync("codesign", ["--force", "--sign", "-", outfile], { stdio: "inherit" });
  }
  const hash = createHash("sha256").update(readFileSync(outfile)).digest("hex");
  checksums.push(`${hash}  ${target.name}`);
}

writeFileSync(new URL("checksums.txt", outDir), `${checksums.join("\n")}\n`);
