import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The files in aws/ are what a person copies into their own AWS account. They cannot be run against
 * AWS from the build environment, so these tests check what can be checked offline: that the policies
 * stay as narrow as AWS_SETUP.md says they are. The Northwind sandbox configs are checked in
 * tests/aws-northwind.test.ts.
 */

const read = (name: string) => JSON.parse(readFileSync(join(__dirname, "..", "aws", name), "utf8"));

describe("aws/read-policy.example.json", () => {
  const policy = read("read-policy.example.json") as { Statement: { Effect: string; Action: string | string[]; Resource: string | string[] }[] };
  const actions = policy.Statement.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));

  it("allows exactly four read actions and nothing else", () => {
    expect(actions.sort()).toEqual([
      "cloudfront:GetCachePolicy",
      "cloudfront:GetDistribution",
      "cloudfront:GetFunction",
      "cloudfront:GetResponseHeadersPolicy",
    ]);
    expect(policy.Statement.every((s) => s.Effect === "Allow")).toBe(true);
  });

  it("never uses a wildcard action or a bare wildcard resource", () => {
    expect(actions.some((a) => a.includes("*"))).toBe(false);
    const resources = policy.Statement.flatMap((s) => (Array.isArray(s.Resource) ? s.Resource : [s.Resource]));
    expect(resources.every((r) => r !== "*" && r.startsWith("arn:aws:cloudfront::"))).toBe(true);
  });

  it("scopes distribution reads to named distributions, not distribution/*", () => {
    const dist = policy.Statement.find((s) => s.Action === "cloudfront:GetDistribution");
    const resources = Array.isArray(dist?.Resource) ? dist.Resource : [dist?.Resource ?? ""];
    expect(resources.length).toBeGreaterThan(0);
    expect(resources.some((r) => r.endsWith("/*"))).toBe(false);
  });
});

describe("aws/trust-policy.example.json", () => {
  const trust = read("trust-policy.example.json") as {
    Statement: { Effect: string; Action: string; Condition: { StringEquals: Record<string, string> } }[];
  };
  const stmt = trust.Statement[0];
  const cond = stmt.Condition.StringEquals;

  it("only allows web-identity assumption, and checks audience and subject with exact matches", () => {
    expect(trust.Statement).toHaveLength(1);
    expect(stmt.Effect).toBe("Allow");
    expect(stmt.Action).toBe("sts:AssumeRoleWithWebIdentity");
    expect(Object.keys(cond).some((k) => k.endsWith(":aud"))).toBe(true);
    expect(Object.keys(cond).some((k) => k.endsWith(":sub"))).toBe(true);
  });

  it("pins the subject to one project and one environment, with no wildcard", () => {
    const sub = Object.entries(cond).find(([k]) => k.endsWith(":sub"))?.[1] ?? "";
    expect(sub).toMatch(/^owner:<TEAM_SLUG>:project:<PROJECT_NAME>:environment:production$/);
    expect(sub).not.toContain("*");
  });
});
