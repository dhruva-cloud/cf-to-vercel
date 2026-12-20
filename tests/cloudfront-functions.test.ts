import { describe, expect, it } from "vitest";
import { buildPrompt } from "../src/lib/ai/prompt";
import { checkFunctionCode } from "../src/lib/cloudfront/function-code";
import { applyHumanChoice, assess, type Picker } from "../src/lib/engine/assess";
import { checkInvariants, type InvariantInput } from "../src/lib/engine/invariants";
import type { Assessment } from "../src/lib/engine/types";
import { items, NW_FUNCTION, tier1WithFunction } from "./helpers";

const rowOf = (a: Assessment) => a.rows.find((r) => r.id === "default")!;
const verdictOf = (a: Assessment) => a.verdicts.find((v) => v.rowId === "default")!;
const input = (a: Assessment, over: Partial<InvariantInput> = {}): InvariantInput => ({
  dist: a.dist,
  rows: a.rows,
  verdicts: a.verdicts,
  plan: a.plan,
  note: a.note,
  constraints: [],
  ...over,
});
const failing = (i: InvariantInput) => checkInvariants(i).filter((r) => !r.ok).map((r) => r.id);

/** Tier 1 with more function associations on the default behavior, to test paths that cannot be carried. */
function withAssociations(extra: { functions?: unknown[]; lambdas?: unknown[] }) {
  const base = tier1WithFunction();
  const def = base.config.DistributionConfig.DefaultCacheBehavior;
  const own = (def.FunctionAssociations as { Items: unknown[] }).Items;
  def.FunctionAssociations = items([...own, ...(extra.functions ?? [])]);
  if (extra.lambdas) def.LambdaFunctionAssociations = items(extra.lambdas);
  return base;
}

describe("a viewer-request CloudFront Function whose code was read from AWS", () => {
  it("runs as middleware, so its path is judged by its origin: proxied, citing Routing Middleware", async () => {
    const a = await assess(tier1WithFunction());
    const row = rowOf(a);
    expect(row.ruleDefault).toBe("proxied");
    expect(row.facts.join(" ")).toMatch(/"nw-viewer-request" \(cloudfront-function, viewer-request\); its code was read from AWS and runs unchanged/);
    expect(verdictOf(a)).toMatchObject({ treatment: "proxied", source: "rules" });
    expect(verdictOf(a).capabilityIds.slice(0, 2)).toEqual(["rewrite.external-origin", "middleware.routing"]);
    expect(a.plan.risks.join(" ")).toMatch(/runs unchanged in the generated Vercel middleware \(middleware\.js\).*no network access/);
    expect(a.plan.rollout.map((s) => s.title)).toContain("Check the middleware against CloudFront");
    expect(a.plan.middleware?.notes.join(" ")).toMatch(/Known differences/);
  });

  it("keeps the path a decision when the code cannot run unchanged, and says why", async () => {
    const code = `import cf from 'cloudfront';\n${NW_FUNCTION}`;
    const a = await assess(tier1WithFunction({ code, problems: checkFunctionCode(code) }));
    expect(rowOf(a).ruleDefault).toBe("decide");
    expect(rowOf(a).risks.join(" ")).toMatch(/cannot run unchanged as Vercel middleware: It uses CloudFront's own module/);
    expect(a.plan.middleware).toBeUndefined();
    expect(failing(input(a))).toEqual([]);
  });

  it("keeps the path a decision when the code was not read: pasted JSON, or AWS refused to return it", async () => {
    const pasted = await assess(tier1WithFunction({ read: false }));
    expect(rowOf(pasted).ruleDefault).toBe("decide");
    expect(rowOf(pasted).facts.join(" ")).toMatch(/its code is not in the config/);

    const denied = await assess({
      ...tier1WithFunction(),
      resolvedFunctions: { "nw-viewer-request": { problems: ["AWS denied reading its code. Allow cloudfront:GetFunction on the function."] } },
    });
    expect(rowOf(denied).ruleDefault).toBe("decide");
    expect(rowOf(denied).facts.join(" ")).toMatch(/its code is not available: AWS denied reading its code\. Allow cloudfront:GetFunction/);
    expect(denied.plan.middleware).toBeUndefined();
  });

  it("does not carry a path that also has a viewer-response function or Lambda@Edge", async () => {
    const response = await assess(
      withAssociations({
        functions: [{ EventType: "viewer-response", FunctionARN: "arn:aws:cloudfront::111122223333:function/nw-headers" }],
      }),
    );
    expect(rowOf(response).ruleDefault).toBe("decide");
    expect(rowOf(response).risks.join(" ")).toMatch(/Only viewer-request CloudFront Functions can run as Vercel middleware/);
    expect(response.plan.middleware).toBeUndefined();

    const lambda = await assess(
      withAssociations({
        lambdas: [{ EventType: "origin-request", LambdaFunctionARN: "arn:aws:lambda:us-east-1:111122223333:function:nw-origin:3" }],
      }),
    );
    expect(rowOf(lambda).ruleDefault).toBe("decide");
    expect(rowOf(lambda).risks.join(" ")).toMatch(/Lambda@Edge logic cannot be expressed/);
  });

  it("a function attached at viewer-response alone gets no code, so nothing is carried", async () => {
    const a = await assess(tier1WithFunction({ eventType: "viewer-response" }));
    expect(rowOf(a).ruleDefault).toBe("decide");
    expect(a.plan.middleware).toBeUndefined();
  });
});

describe("invariant 11: no edge function is dropped from a path Vercel serves", () => {
  it("fails when a carried function is missing from middleware.js, or a path is proxied without its function", async () => {
    const a = await assess(tier1WithFunction());
    expect(failing(input(a))).toEqual([]);
    expect(failing(input(a, { plan: { ...a.plan, middleware: undefined } }))).toEqual(["edge-functions"]);

    const pasted = await assess(tier1WithFunction({ read: false }));
    const proxied = pasted.verdicts.map((v) => (v.rowId === "default" ? { ...v, treatment: "proxied" as const } : v));
    expect(failing(input(pasted, { verdicts: proxied }))).toContain("edge-functions");
  });

  it("holds after a person moves the app to Vercel or keeps it in AWS", async () => {
    const a = await assess(tier1WithFunction());
    const moved = applyHumanChoice(a, "default", "move-app-to-vercel");
    expect(verdictOf(moved).treatment).toBe("moves");
    expect(moved.plan.middleware?.patterns).toEqual(["*"]);
    expect(moved.plan.middleware!.files[0].content).toContain('pattern: "*", re: new RegExp("^.*$"), anyCase: new RegExp("^.*$", "i"), fn: "nw-viewer-request", origin: null');
    expect(moved.invariants.filter((r) => !r.ok)).toEqual([]);

    const kept = applyHumanChoice(a, "default", "keep-in-aws");
    expect(verdictOf(kept).treatment).toBe("stays");
    expect(kept.plan.middleware).toBeUndefined();
    expect(kept.invariants.filter((r) => !r.ok)).toEqual([]);
  });
});

describe("function code and the model", () => {
  const MARKER = "zq-marker-5d1f";
  const marked = `${NW_FUNCTION}\n// ${MARKER}`;

  it("is never part of what the model sees", async () => {
    const seen: string[] = [];
    const picker: Picker = {
      modelId: "test-model",
      async pick(args) {
        seen.push(JSON.stringify(args));
        return { verdicts: [], failed: args.rows.map((r) => ({ rowId: r.id, problem: "test" })), attempts: 1 };
      },
    };
    const a = await assess(tier1WithFunction({ code: marked }), { picker });
    expect(seen.length).toBeGreaterThan(0);
    for (const s of seen) expect(s).not.toMatch(new RegExp(`${MARKER}|OLD_CATEGORY|statusCode`));
    expect(buildPrompt(a.rows, a.note, [])).not.toContain(MARKER);
    // It is in middleware.js, which is the point.
    expect(a.plan.middleware!.files[0].content).toContain(MARKER);
  });

  it("a code change counts as a config change, so model picks from before it are not reused", async () => {
    const before = await assess(tier1WithFunction());
    const after = await assess(tier1WithFunction({ code: marked }));
    expect(after.meta.snapshot.configHash).not.toBe(before.meta.snapshot.configHash);
  });
});
