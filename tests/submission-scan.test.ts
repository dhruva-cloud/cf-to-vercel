import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SKIP, scanText } from "../src/lib/submission/scan";

// Fixtures are assembled from pieces so this file does not itself look like a secret to the scanner.
const todo = "TODO" + "(author)";
const markup = `<span data-todo="` + "author" + `">`;
const akia = "AKI" + "A" + "ABCDEFGHIJKLMNOP";
const pem = "-----BEGIN " + "RSA PRIVATE KEY-----";
const jwt = ["eyJ" + "hbGciOiJSUzI1NiJ9", "eyJ" + "zdWIiOiJ0ZXN0In0", "c2lnbmF0dXJlLWJ5dGVz"].join(".");
const gatewayKey = "AI_GATEWAY_API_" + "KEY=abcdefghijklmnopqrstuvwx";
const awsSecret = "aws_secret_access_" + "key = abcdefghijklmnopqrstuvwxyz0123456789ABCD";

describe("scanText", () => {
  it("flags author placeholders in prose and in markup, with line numbers", () => {
    const f = scanText("README.md", `fine\n${todo}: say what you reviewed\n${markup}x</span>`);
    expect(f.map((x) => [x.kind, x.line])).toEqual([
      ["placeholder", 2],
      ["placeholder", 3],
    ]);
  });

  it("flags each kind of secret-shaped string", () => {
    const text = [
      `key = ${akia}`,
      pem,
      `token ${jwt}`,
      gatewayKey,
      awsSecret,
      `arn:aws:iam::${"9".repeat(12)}:role/x`,
    ].join("\n");
    const f = scanText("x.txt", text).filter((x) => x.kind === "secret");
    expect(f.map((x) => x.line)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("does not flag templates, empty assignments or documentation account ids", () => {
    const text = [
      "AI_GATEWAY_API_KEY=",
      "AI_GATEWAY_API_KEY=your_api_key_here",
      "arn:aws:iam::<AWS_ACCOUNT_ID>:role/x",
      "arn:aws:cloudfront::111122223333:distribution/EDFDVBD6EXAMPLE",
      "arn:aws:iam::123456789012:role/x",
      "Authorization: Bearer <token>",
    ].join("\n");
    expect(scanText("x.txt", text)).toEqual([]);
  });

  it("does not flag its own source", () => {
    const src = readFileSync(join(__dirname, "..", "src", "lib", "submission", "scan.ts"), "utf8");
    expect(scanText("scan.ts", src)).toEqual([]);
  });
});

const inGitRepo = existsSync(join(__dirname, "..", ".git"));

describe("tracked files", () => {
  it.runIf(inGitRepo)("contain no secret-shaped strings", () => {
    const root = join(__dirname, "..");
    const files = execFileSync("git", ["ls-files"], { cwd: root, encoding: "utf8" })
      .split("\n")
      .filter((f) => f && !SKIP.test(f));
    const found = files.flatMap((f) => {
      try {
        return scanText(f, readFileSync(join(root, f), "utf8")).filter((x) => x.kind === "secret");
      } catch {
        return [];
      }
    });
    expect(found.map((x) => `${x.file}:${x.line} ${x.what}`)).toEqual([]);
  });
});
