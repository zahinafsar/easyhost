import { readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const metadata = JSON.parse(readFileSync(new URL("package.json", root), "utf8"));
if (typeof metadata.version !== "string" || !metadata.version) {
  throw new Error("package.json version is missing or malformed");
}
const skill = readFileSync(new URL("skill/SKILL.md", root), "utf8");

writeFileSync(
  new URL("src/embedded.ts", root),
  `export const VERSION = ${JSON.stringify(metadata.version)};\n\nexport const SKILL = ${JSON.stringify(skill)};\n`,
);
