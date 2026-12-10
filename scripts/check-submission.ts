/**
 * Run before you submit:   npm run check-submission
 *
 * Fails (exit 1) if a tracked file still holds an author placeholder or a secret-shaped string.
 * Prints, without failing, the things worth knowing before you send the repository.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { SKIP, scanText, type Finding } from "../src/lib/submission/scan";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });

const files = git("ls-files")
  .split("\n")
  .filter((f) => f && !SKIP.test(f));

const findings: Finding[] = [];
for (const f of files) {
  let text: string;
  try {
    text = readFileSync(join(root, f), "utf8");
  } catch {
    continue;
  }
  findings.push(...scanText(f, text));
}

const placeholders = findings.filter((f) => f.kind === "placeholder");
const secrets = findings.filter((f) => f.kind === "secret");

const show = (title: string, list: Finding[]) => {
  if (!list.length) return;
  console.log(`\n${title}`);
  for (const f of list) console.log(`  ${f.file}:${f.line}  ${f.what}`);
};
show("Placeholders still to fill in (blocking):", placeholders);
show("Secret-shaped strings (blocking):", secrets);

console.log("\nGood to know (not blocking):");
const authors = git("log", "--format=%an").split("\n").filter(Boolean);
const counts = new Map<string, number>();
for (const a of authors) counts.set(a, (counts.get(a) ?? 0) + 1);
console.log(`  commit authors: ${[...counts].map(([a, n]) => `${a} (${n})`).join(", ")}`);
console.log("  Section 8 of /overview and the README should say who wrote the code and what you reviewed.");

try {
  const model = JSON.parse(readFileSync(join(root, "data/evals/model.json"), "utf8")) as { status?: string };
  if (model.status === "not-run") console.log("  the model has not been scored: run `npm run evals -- --model` and commit data/evals/model.json.");
} catch {
  console.log("  data/evals/model.json could not be read.");
}

if (placeholders.length || secrets.length) {
  console.log(`\nNot ready: ${placeholders.length} placeholder(s), ${secrets.length} secret-shaped string(s).`);
  process.exit(1);
}
console.log("\nNo placeholders and no secret-shaped strings in tracked files.");
