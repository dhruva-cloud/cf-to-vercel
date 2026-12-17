import { beforeAll, describe, expect, it } from "vitest";
import { applyHumanChoice, assess } from "../src/lib/engine/assess";
import { checkInvariants, type InvariantInput } from "../src/lib/engine/invariants";
import type { Assessment, PresetId, Verdict } from "../src/lib/engine/types";
import { behavior, customOrigin, distConfig, s3Origin, smallEstate } from "./helpers";

let base: Assessment;
beforeAll(async () => {
  base = await assess({ config: smallEstate(), note: "Static assets are built by CI and uploaded to the assets bucket." });
});

const input = (over: Partial<InvariantInput> = {}): InvariantInput => ({
  dist: base.dist,
  rows: base.rows,
  verdicts: base.verdicts,
  plan: base.plan,
  note: base.note,
  constraints: [],
  ...over,
});
const failing = (i: InvariantInput) => checkInvariants(i).filter((r) => !r.ok).map((r) => r.id);
const withVerdict = (rowId: string, patch: Partial<Verdict>) =>
  base.verdicts.map((v) => (v.rowId === rowId ? { ...v, ...patch } : v));

describe("checkInvariants", () => {
  it("passes on an honest rules-only assessment", () => {
    expect(failing(input())).toEqual([]);
  });

  it("coverage: a missing verdict or a missing control is caught", () => {
    expect(failing(input({ verdicts: base.verdicts.slice(1) }))).toContain("coverage");
    const noAlias = { ...base.plan, controls: base.plan.controls.filter((c) => c.id !== "aliases") };
    expect(failing(input({ plan: noAlias }))).toContain("coverage");
  });

  it("allowed: an automatic verdict outside the allowed set is caught; a human choice must be on the menu", () => {
    const s3 = base.rows.find((r) => r.originKind === "s3-oac")!;
    expect(failing(input({ verdicts: withVerdict(s3.id, { treatment: "proxied", source: "model" }) }))).toContain("allowed");
    expect(failing(input({ verdicts: withVerdict(s3.id, { treatment: "proxied", option: "proxy-via-rewrite", source: "human" }) }))).toContain("allowed");
    expect(failing(input({ verdicts: withVerdict(s3.id, { treatment: "proxied", option: "via-cloudfront-host", source: "human" }) }))).not.toContain("allowed");
  });

  it("grounding: a model deviation without a verbatim quote, or with a fabricated one, is caught", () => {
    const s3 = base.rows.find((r) => r.originKind === "s3-oac")!;
    expect(failing(input({ verdicts: withVerdict(s3.id, { treatment: "moves", source: "model" }) }))).toContain("grounding");
    expect(failing(input({ verdicts: withVerdict(s3.id, { treatment: "moves", source: "model", noteQuote: "not in the note at all" }) }))).toContain("grounding");
    expect(
      failing(input({ verdicts: withVerdict(s3.id, { treatment: "moves", source: "model", noteQuote: "built by CI and uploaded" }) })),
    ).not.toContain("grounding");
  });

  it("capabilities: an invented capability id is caught", () => {
    expect(failing(input({ verdicts: withVerdict("default", { capabilityIds: ["made.up"] }) }))).toContain("capabilities");
  });

  it("constraints: proxying to a public endpoint under no-public-origin, a changed lock and S3 not staying are caught", () => {
    const c = (...x: PresetId[]) => x;
    expect(failing(input({ constraints: c("no-public-origin") }))).toContain("constraints"); // the plain assessment proxies the ALB
    const s3 = base.rows.find((r) => r.originKind === "s3-oac")!;
    expect(failing(input({ constraints: c("keep-s3-content-in-aws") }))).toContain("constraints");
    const lockedRow = { ...s3, locked: { treatment: "stays" as const } };
    expect(failing(input({ rows: base.rows.map((r) => (r.id === s3.id ? lockedRow : r)) }))).toContain("constraints");
  });

  it("ttl: a proxied row without a TTL entry or a todo is caught", () => {
    expect(failing(input({ plan: { ...base.plan, ttl: [] } }))).toContain("ttl");
  });

  it("origins: an origin that is both kept and retired, or neither, is caught", () => {
    expect(failing(input({ plan: { ...base.plan, retiredOrigins: [...base.plan.retiredOrigins, "web"] } }))).toContain("origins");
    const allDecide = base.verdicts.map((v) => ({ ...v, treatment: "moves" as const }));
    expect(failing(input({ verdicts: allDecide }))).toContain("origins"); // nothing kept, nothing retired
  });

  it("schema: unknown keys, duplicate sources and non-URL destinations are caught", () => {
    const p = (j: Record<string, unknown>) => input({ plan: { ...base.plan, vercelJson: j } });
    const S = "https://openapi.vercel.sh/vercel.json";
    expect(failing(p({ $schema: S, routes: [] }))).toContain("schema");
    expect(failing(p({ $schema: S, rewrites: [{ source: "/a", destination: "https://x.example.com/a" }, { source: "/a", destination: "https://y.example.com/a" }] }))).toContain("schema");
    expect(failing(p({ $schema: S, rewrites: [{ source: "/a", destination: "not a url" }] }))).toContain("schema");
    expect(failing(p({ $schema: S, rewrites: [{ source: "/a", destination: "ftp://x.example.com/a" }] }))).toContain("schema");
    expect(failing(p({ $schema: S, rewrites: [{ source: "a", destination: "https://x.example.com/a" }] }))).toContain("schema");
    expect(failing(p({ $schema: S, headers: [{ source: "/a", headers: [] }] }))).toContain("schema");
  });

  it("diff: a row whose analysis did not change must not change, and changes must cite a new constraint", () => {
    const prev = { rows: base.rows.map((r) => ({ id: r.id, hash: r.hash })), verdicts: base.verdicts, constraints: [] as PresetId[] };
    // Same hash, different treatment.
    const flipped = withVerdict("default", { treatment: "decide", because: [] });
    expect(failing(input({ verdicts: flipped, previous: prev }))).toContain("diff");
    // Different hash, change that cites a constraint that was not added.
    const rehashed = { ...prev, rows: prev.rows.map((r) => (r.id === "default" ? { ...r, hash: "other" } : r)) };
    expect(failing(input({ verdicts: flipped, previous: rehashed }))).toContain("diff");
    // A change that cites the added constraint is fine.
    const cited = withVerdict("default", { treatment: "decide", because: ["no-public-origin"] });
    expect(failing(input({ verdicts: cited, previous: rehashed, constraints: ["no-public-origin"] }))).not.toContain("diff");
    // Human changes are exempt.
    const human = withVerdict("default", { treatment: "decide", source: "human", option: "keep-in-aws" });
    expect(failing(input({ verdicts: human, previous: prev }))).not.toContain("diff");
  });

  it("secrets: key-shaped strings anywhere in the output are caught", () => {
    // Built from pieces so the repository holds no secret-shaped literal (secret scanners and push protection).
    const evil = withVerdict("default", { rationale: `key ${"AKI" + "A"}ABCDEFGHIJKLMNOP leaked` });
    expect(failing(input({ verdicts: evil }))).toContain("secrets");
    const pem = withVerdict("default", { rationale: "-----BEGIN " + "RSA PRIVATE KEY-----" });
    expect(failing(input({ verdicts: pem }))).toContain("secrets");
    const bearer = withVerdict("default", { rationale: "Authorization: Bearer abcdefghijklmnopqrstuvwxyz0123456789" });
    expect(failing(input({ verdicts: bearer }))).toContain("secrets");
  });
});

describe("origin groups and the origins invariant", () => {
  const grouped = () =>
    distConfig({
      origins: [customOrigin("app", "origin.example.org"), s3Origin("snap", "snap.s3.us-east-1.amazonaws.com", { oac: "E1" })],
      groups: [{ id: "g", members: ["app", "snap"] }],
      default: behavior({ origin: "g" }),
    });

  it("a failover member counts as kept while the path stays or waits, and as retired once it is proxied", async () => {
    const a = await assess({ config: grouped() });
    expect(a.verdicts[0].treatment).toBe("decide");
    expect(a.invariants.filter((i) => !i.ok)).toEqual([]);
    expect(a.plan.retiredOrigins).toEqual([]);

    const proxied = applyHumanChoice(a, "default", "proxy-via-rewrite");
    expect(proxied.plan.retiredOrigins).toEqual(["snap"]);
    expect(proxied.invariants.filter((i) => !i.ok)).toEqual([]);

    const stays = applyHumanChoice(a, "default", "keep-in-aws");
    expect(stays.plan.retiredOrigins).toEqual([]);
    expect(stays.invariants.filter((i) => !i.ok)).toEqual([]);
  });
});
