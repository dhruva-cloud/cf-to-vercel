import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { MANAGED_CACHE_POLICIES } from "../src/lib/cloudfront/managed-policies";
import { assess } from "../src/lib/engine/assess";

/**
 * The files in aws/ are what a person copies into their own AWS account. They cannot be run against
 * AWS from the build environment, so these tests check what can be checked offline: that the JSON is
 * internally consistent, that the sample distribution goes through the tool, and that the policies
 * stay as narrow as AWS_SETUP.md says they are.
 */

const read = (name: string) => JSON.parse(readFileSync(join(__dirname, "..", "aws", name), "utf8"));

interface Items<T> {
  Quantity: number;
  Items: T[];
}
interface SampleBehavior {
  PathPattern?: string;
  TargetOriginId: string;
  CachePolicyId?: string;
  AllowedMethods?: Items<string> & { CachedMethods?: Items<string> };
}
interface Sample {
  CallerReference: string;
  Enabled: boolean;
  Origins: Items<{ Id: string; DomainName: string }>;
  DefaultCacheBehavior: SampleBehavior;
  CacheBehaviors: Items<SampleBehavior>;
}

describe("aws/sample-distribution.example.json", () => {
  const sample = read("sample-distribution.example.json") as Sample;

  it("is disabled, so it cannot serve traffic or be abused", () => {
    expect(sample.Enabled).toBe(false);
  });

  it("has Quantity fields that match their lists (CloudFront rejects a mismatch)", () => {
    expect(sample.Origins.Quantity).toBe(sample.Origins.Items.length);
    expect(sample.CacheBehaviors.Quantity).toBe(sample.CacheBehaviors.Items.length);
    for (const b of [sample.DefaultCacheBehavior, ...sample.CacheBehaviors.Items]) {
      if (b.AllowedMethods) {
        expect(b.AllowedMethods.Quantity).toBe(b.AllowedMethods.Items.length);
        if (b.AllowedMethods.CachedMethods) {
          expect(b.AllowedMethods.CachedMethods.Quantity).toBe(b.AllowedMethods.CachedMethods.Items.length);
        }
      }
    }
  });

  it("only points behaviors at origins it defines, and uses each path once", () => {
    const ids = new Set(sample.Origins.Items.map((o) => o.Id));
    expect(ids.size).toBe(sample.Origins.Items.length);
    for (const b of [sample.DefaultCacheBehavior, ...sample.CacheBehaviors.Items]) {
      expect(ids.has(b.TargetOriginId)).toBe(true);
    }
    const paths = sample.CacheBehaviors.Items.map((b) => b.PathPattern);
    expect(new Set(paths).size).toBe(paths.length);
  });

  it("uses only managed cache policies the tool knows, so no TTL is left unknown", () => {
    for (const b of [sample.DefaultCacheBehavior, ...sample.CacheBehaviors.Items]) {
      expect(b.CachePolicyId && MANAGED_CACHE_POLICIES[b.CachePolicyId]).toBeTruthy();
    }
  });

  it("goes through the tool: every behavior gets a verdict and every safety check passes", async () => {
    const a = await assess({ config: sample, note: "" });
    expect(a.rows).toHaveLength(1 + sample.CacheBehaviors.Items.length);
    expect(a.verdicts).toHaveLength(a.rows.length);
    expect(a.invariants.filter((i) => !i.ok).map((i) => i.id)).toEqual([]);
    expect(a.meta.warnings.join(" ")).not.toMatch(/TTLs are unknown/);
  });

  it("shows the interesting case live: a bucket behind OAC needs a person, the API is proxied", async () => {
    const a = await assess({ config: sample, note: "" });
    const treatment = (pattern: string) => {
      const row = a.rows.find((r) => r.pattern === pattern);
      return a.verdicts.find((v) => v.rowId === row?.id)?.treatment;
    };
    expect(treatment("/static/*")).toBe("decide");
    expect(treatment("/api/*")).toBe("proxied");
  });

  it("has exactly one <OAC_ID> placeholder, which AWS_SETUP.md tells the reader to replace", () => {
    expect(JSON.stringify(sample).match(/<OAC_ID>/g)).toHaveLength(1);
  });

  it("contains no real-looking account id or access key", () => {
    const text = JSON.stringify(sample);
    expect(text).not.toMatch(/\b\d{12}\b/);
    expect(text).not.toMatch(/AKIA[0-9A-Z]{16}/);
  });
});

describe("aws/read-policy.example.json", () => {
  const policy = read("read-policy.example.json") as { Statement: { Effect: string; Action: string | string[]; Resource: string | string[] }[] };
  const actions = policy.Statement.flatMap((s) => (Array.isArray(s.Action) ? s.Action : [s.Action]));

  it("allows exactly two read actions and nothing else", () => {
    expect(actions.sort()).toEqual(["cloudfront:GetCachePolicy", "cloudfront:GetDistribution"]);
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
