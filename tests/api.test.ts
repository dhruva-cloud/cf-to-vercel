import { describe, expect, it, vi } from "vitest";
import { handleAssess, handleDeploy, handleListDistributions, handleStatus, type Deps } from "../src/lib/api/assess-handler";
import { MAX_BODY_BYTES } from "../src/lib/api/schema";
import {
  AwsReadError,
  customPolicyIds,
  distributionAllowed,
  responseHeadersPolicyIds,
  listDistributions,
  mapAwsError,
  readAwsEnv,
  readDistribution,
  type CloudFrontLike,
} from "../src/lib/aws/reader";
import { ModelUnavailableError, type Picker } from "../src/lib/engine/assess";
import { rulesVerdict } from "../src/lib/engine/verdicts";
import type { Assessment, PresetId } from "../src/lib/engine/types";
import { NORTHWIND } from "../src/lib/scenarios";
import { deployMirror, fingerprintOf, MirrorError, readMirrorEnv } from "../src/lib/vercel/mirror";
import { CUSTOM_POLICY, NW_FUNCTION, smallEstate, northwindLive, northwindWithoutFunction } from "./helpers";

const ID = "E1ABCDEFGHIJKL";
// Posted as a pasted config: the function association is there, its code is not.
const example = NORTHWIND;

/** A fake CloudFront that answers GetDistribution, GetCachePolicy, GetResponseHeadersPolicy and GetFunction from memory. */
function fakeAws(
  opts: {
    fail?: Error;
    policy?: boolean;
    config?: unknown;
    headers?: Record<string, unknown>;
    /** Function code by name: text, raw bytes, or the error AWS throws. */
    functions?: Record<string, string | Uint8Array | Error>;
  } = {},
) {
  const sent: string[] = [];
  const functionReads: unknown[] = [];
  const client: CloudFrontLike = {
    async send(command) {
      const name = (command as { constructor: { name: string } }).constructor.name;
      sent.push(name);
      if (opts.fail) throw opts.fail;
      if (name === "GetDistributionCommand") {
        const cfg = opts.config ?? smallEstate().DistributionConfig;
        return { Distribution: { Id: ID, DomainName: "d111abcdef.cloudfront.net", DistributionConfig: cfg } };
      }
      if (name === "GetCachePolicyCommand") {
        if (opts.policy === false) throw Object.assign(new Error("denied: arn:aws:iam::111122223333:role/x"), { name: "AccessDenied" });
        return { CachePolicy: { CachePolicyConfig: { Name: "store-policy", MinTTL: 0, DefaultTTL: 120, MaxTTL: 600 } } };
      }
      if (name === "GetResponseHeadersPolicyCommand") {
        const id = (command as { input: { Id: string } }).input.Id;
        const c = opts.headers?.[id];
        if (!c) throw Object.assign(new Error("no such policy"), { name: "NoSuchResponseHeadersPolicy" });
        return { ResponseHeadersPolicy: { Id: id, ResponseHeadersPolicyConfig: c } };
      }
      if (name === "GetFunctionCommand") {
        const input = (command as { input: { Name: string; Stage?: string } }).input;
        functionReads.push(input);
        const f = opts.functions?.[input.Name];
        if (f === undefined) throw Object.assign(new Error("no such function"), { name: "NoSuchFunctionExists" });
        if (f instanceof Error) throw f;
        return { FunctionCode: typeof f === "string" ? new TextEncoder().encode(f) : f, ETag: "E3FUNCTIONETAG", ContentType: "application/octet-stream" };
      }
      throw new Error("unexpected command " + name);
    },
  };
  return { client, sent, functionReads };
}

function deps(over: Partial<Deps> = {}): Deps {
  return {
    awsEnv: () => ({ roleArn: undefined, ids: [] }),
    awsClient: () => fakeAws().client,
    picker: () => undefined,
    modelStatus: () => ({ enabled: false, reason: "No AI Gateway credentials in this environment." }),
    classify: async () => [],
    mirrorEnv: () => ({ project: "cloudfront-mirror" }),
    fetch: async () => {
      throw new Error("no network in tests");
    },
    ...over,
  };
}

const post = (body: unknown, raw?: string) =>
  new Request("http://localhost/api/assess", { method: "POST", body: raw ?? JSON.stringify(body), headers: { "content-type": "application/json" } });

async function run(body: unknown, d: Deps = deps(), raw?: string) {
  const res = await handleAssess(post(body, raw), d);
  return { res, body: (await res.json()) as { assessment?: Assessment; error?: string } };
}

const scenarioReq = (extra: Record<string, unknown> = {}) => ({ source: { kind: "json", config: example.config }, note: example.note, ...extra });

describe("POST /api/assess: request validation", () => {
  it("rejects invalid JSON, unknown fields, bad enums and oversized bodies without running anything", async () => {
    expect((await run(null, deps(), "{nope")).res.status).toBe(400);
    expect((await run({ ...scenarioReq(), surprise: 1 })).res.status).toBe(400);
    expect((await run(scenarioReq({ presets: ["delete-everything"] }))).res.status).toBe(400);
    expect((await run(scenarioReq({ overrides: { b0: "rm-rf" } }))).res.status).toBe(400);
    expect((await run(scenarioReq({ note: "x".repeat(2001) }))).res.status).toBe(400);
    const big = await run(null, deps(), JSON.stringify({ source: { kind: "json", config: { pad: "x".repeat(MAX_BODY_BYTES) } } }));
    expect(big.res.status).toBe(413);
    const declared = new Request("http://localhost/api/assess", { method: "POST", body: "{}", headers: { "content-length": String(MAX_BODY_BYTES + 1) } });
    expect((await handleAssess(declared, deps())).status).toBe(413);
  });

  it("no longer offers saved examples, and answers 400 with a readable message for a config that is not CloudFront", async () => {
    // The examples are test and eval fixtures now; the API reads live AWS or a pasted config only.
    expect((await run({ source: { kind: "scenario", id: "northwind" } })).res.status).toBe(400);
    expect((await run({ source: { kind: "scenario", id: "injection" } })).res.status).toBe(400);
    const bad = await run({ source: { kind: "json", config: { hello: "world" } } });
    expect(bad.res.status).toBe(400);
    expect(bad.body.error).toMatch(/No origins found/);
  });

  it("rejects a forged snapshot with the wrong shape", async () => {
    const r = await run(scenarioReq({ prior: { noteHash: "x", configHash: "y", constraints: [], rows: [], verdicts: [{ rowId: "b0", treatment: "teleport" }] } }));
    expect(r.res.status).toBe(400);
  });
});

describe("POST /api/assess: behavior", () => {
  it("runs rules-only with a clear banner when the model is off", async () => {
    const { res, body } = await run(scenarioReq());
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(body.assessment!.meta.mode).toBe("rules-only");
    expect(body.assessment!.meta.banner).toBe("No AI Gateway credentials in this environment.");
    expect(body.assessment!.invariants.every((i) => i.ok)).toBe(true);
  });

  it("rulesOnly forces the rules even when the model is on, and never constructs a picker", async () => {
    const picker = vi.fn(() => undefined);
    const { body } = await run(scenarioReq({ rulesOnly: true }), deps({ modelStatus: () => ({ enabled: true, id: "m" }), picker }));
    expect(picker).not.toHaveBeenCalled();
    expect(body.assessment!.meta.banner).toBe("Rules-only mode was selected.");
  });

  it("uses the model when enabled and degrades to rules with a banner when it is unavailable", async () => {
    const ok: Picker = {
      modelId: "fake/model",
      async pick({ rows }) {
        return { verdicts: rows.map((r) => rulesVerdict(r, "model")), failed: [], attempts: 1 };
      },
    };
    const on = await run(scenarioReq(), deps({ modelStatus: () => ({ enabled: true, id: "fake/model" }), picker: () => ok }));
    expect(on.body.assessment!.meta).toMatchObject({ mode: "model", modelId: "fake/model" });

    const down: Picker = {
      modelId: "fake/model",
      async pick() {
        throw new ModelUnavailableError("rate limited");
      },
    };
    const off = await run(scenarioReq(), deps({ modelStatus: () => ({ enabled: true }), picker: () => down }));
    expect(off.res.status).toBe(200);
    expect(off.body.assessment!.meta.banner).toMatch(/Model unavailable \(rate limited\)/);
  });

  it("maps a free-text curveball onto presets, and reports text it could not map", async () => {
    const on = { modelStatus: () => ({ enabled: true, id: "m" }) };
    const mapped = await run(scenarioReq({ freeText: "security says nothing may face the internet" }), deps({ ...on, classify: async () => ["no-public-origin" as PresetId] }));
    expect(mapped.body.assessment!.constraints).toEqual(["no-public-origin"]);
    expect(mapped.body.assessment!.meta.unmappedConstraints).toEqual([]);

    const unmapped = await run(scenarioReq({ freeText: "no deploys on Fridays" }), deps({ ...on, classify: async () => [] }));
    expect(unmapped.body.assessment!.constraints).toEqual([]);
    expect(unmapped.body.assessment!.meta.unmappedConstraints).toEqual(["no deploys on Fridays"]);

    const thrown = await run(scenarioReq({ freeText: "x y z" }), deps({ ...on, classify: async () => { throw new Error("boom"); } }));
    expect(thrown.res.status).toBe(200);
    expect(thrown.body.assessment!.meta.unmappedConstraints).toEqual(["x y z"]);

    const modelOff = await run(scenarioReq({ freeText: "keep buckets in aws" }));
    expect(modelOff.body.assessment!.meta.unmappedConstraints).toEqual(["keep buckets in aws"]);
  });

  it("merges preset checkboxes with the free-text mapping and replays human overrides", async () => {
    const r = await run(
      scenarioReq({ presets: ["keep-s3-content-in-aws"], freeText: "no public origins", overrides: { default: "recreate-in-app" } }),
      deps({ modelStatus: () => ({ enabled: true }), classify: async () => ["no-public-origin" as PresetId], picker: () => undefined }),
    );
    expect(r.body.assessment!.constraints.sort()).toEqual(["keep-s3-content-in-aws", "no-public-origin"]);
    expect(r.body.assessment!.verdicts.find((v) => v.rowId === "default")).toMatchObject({ source: "human", option: "recreate-in-app" });
  });

  it("does not turn an unexpected failure into a stack trace", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const boom = deps({ modelStatus: () => { throw new Error("secret-internal sk-123"); } });
    const { res, body } = await run(scenarioReq(), boom);
    expect(res.status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("secret-internal");
    spy.mockRestore();
  });
});

describe("POST /api/assess: live AWS source", () => {
  const live = { source: { kind: "aws", distributionId: ID }, note: "" };
  const env = { roleArn: "arn:aws:iam::111122223333:role/cf-to-vercel-readonly", ids: [ID] };

  it("is unavailable when AWS is not configured and refuses ids outside the allowlist", async () => {
    expect((await run(live)).res.status).toBe(503);
    const other = await run({ source: { kind: "aws", distributionId: "E2ZZZZZZZZZZZZ" } }, deps({ awsEnv: () => env }));
    expect(other.res.status).toBe(403);
  });

  it("reads through the injected client, resolves custom cache policies, and records the live id and domain", async () => {
    const aws = fakeAws();
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => aws.client }));
    expect(res.status).toBe(200);
    expect(aws.sent).toEqual(["GetDistributionCommand", "GetCachePolicyCommand"]);
    const a = body.assessment!;
    expect(a.dist.id).toBe(ID);
    expect(a.dist.domainName).toBe("d111abcdef.cloudfront.net");
    const def = a.dist.behaviors.find((b) => b.id === "default")!;
    expect(def.cache).toMatchObject({ source: "resolved", defaultTtl: 120 });
  });

  it("reads the response headers policies a live distribution names, so a live read matches the saved scenario", async () => {
    const cfg = northwindWithoutFunction().DistributionConfig;
    const aws = fakeAws({ config: cfg, headers: NORTHWIND.resolved!.responseHeadersPolicies as Record<string, unknown> });
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => aws.client }));
    expect(res.status).toBe(200);
    expect(aws.sent.filter((n) => n === "GetResponseHeadersPolicyCommand")).toHaveLength(1);
    const product = body.assessment!.dist.behaviors.find((b) => b.pattern === "/product/*")!;
    expect(product.responseHeaders?.headers?.map((h) => h.key)).toHaveLength(5);
  });

  it("an unreadable response headers policy is reported as not read instead of failing the request", async () => {
    const cfg = northwindWithoutFunction().DistributionConfig;
    const aws = fakeAws({ config: cfg, headers: {} });
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => aws.client }));
    expect(res.status).toBe(200);
    const product = body.assessment!.dist.behaviors.find((b) => b.pattern === "/product/*")!;
    expect(product.responseHeaders).toBeDefined();
    expect(product.responseHeaders?.headers).toBeUndefined();
  });

  it("an unreadable cache policy stays unknown instead of failing the request", async () => {
    const aws = fakeAws({ policy: false });
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => aws.client }));
    expect(res.status).toBe(200);
    expect(body.assessment!.dist.behaviors.find((b) => b.id === "default")!.cache.source).toBe("unknown");
  });

  it("never forwards AWS error text to the browser", async () => {
    const denied = Object.assign(new Error("User: arn:aws:sts::111122223333:assumed-role/x is not authorized"), { name: "AccessDenied" });
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => fakeAws({ fail: denied }).client }));
    expect(res.status).toBe(502);
    expect(JSON.stringify(body)).not.toMatch(/111122223333|assumed-role/);
    expect(body.error).toMatch(/denied the read/);
  });
});

describe("POST /api/assess: a live distribution with a CloudFront Function", () => {
  const live = { source: { kind: "aws", distributionId: ID }, note: "" };
  const env = { roleArn: "arn:aws:iam::111122223333:role/cf-to-vercel-readonly", ids: [ID] };
  const headers = NORTHWIND.resolved!.responseHeadersPolicies as Record<string, unknown>;
  const withFunction = (code: string | Uint8Array | Error) =>
    fakeAws({ config: northwindLive().config.DistributionConfig, headers, functions: { "nw-viewer-request": code } });
  const defaultRow = (body: { assessment?: Assessment }) => body.assessment!.rows.find((r) => r.id === "default")!;

  it("reads the function's published (LIVE) code, proxies its path and carries it into middleware.js", async () => {
    const aws = withFunction(NW_FUNCTION);
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => aws.client }));
    expect(res.status).toBe(200);
    expect(aws.functionReads).toEqual([{ Name: "nw-viewer-request", Stage: "LIVE" }]);
    const a = body.assessment!;
    expect(a.verdicts.find((v) => v.rowId === "default")?.treatment).toBe("proxied");
    expect(a.plan.middleware?.functions).toEqual(["nw-viewer-request"]);
    expect(a.invariants.filter((r) => !r.ok)).toEqual([]);
  });

  it("when AWS denies reading the code, the path stays a decision naming the missing permission, with no AWS text", async () => {
    const denied = Object.assign(new Error("User: arn:aws:sts::111122223333:assumed-role/x is not authorized to perform cloudfront:GetFunction"), {
      name: "AccessDenied",
    });
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => withFunction(denied).client }));
    expect(res.status).toBe(200);
    expect(defaultRow(body).ruleDefault).toBe("decide");
    expect(defaultRow(body).facts.join(" ")).toMatch(/AWS denied reading its code\. Allow cloudfront:GetFunction on the function\./);
    expect(JSON.stringify(body)).not.toMatch(/assumed-role|111122223333:assumed/);
    expect(body.assessment!.plan.middleware).toBeUndefined();
  });

  it("code that holds a credential is set aside whole: never shown, carried or sent to the browser", async () => {
    const secret = "dXNlcjpzM2NyZXQtcGFzc3dvcmQ=";
    const code = `var EXPECTED = 'Basic ${secret}';\n${NW_FUNCTION}`;
    const { res, body } = await run(live, deps({ awsEnv: () => env, awsClient: () => withFunction(code).client }));
    expect(res.status).toBe(200);
    expect(JSON.stringify(body)).not.toContain(secret);
    expect(defaultRow(body).ruleDefault).toBe("decide");
    expect(defaultRow(body).facts.join(" ")).toMatch(/its code is not available: It appears to hold a credential/);
    expect(body.assessment!.plan.middleware).toBeUndefined();
  });

  it("code that is not UTF-8 text, or has no published version, is reported instead of guessed", async () => {
    const binary = await run(live, deps({ awsEnv: () => env, awsClient: () => withFunction(new Uint8Array([0xff, 0xfe, 0x00])).client }));
    expect(defaultRow(binary.body).facts.join(" ")).toMatch(/its code is not available: Its code is not valid UTF-8 text/);
    const missing = fakeAws({ config: northwindLive().config.DistributionConfig, headers, functions: {} });
    const unpublished = await run(live, deps({ awsEnv: () => env, awsClient: () => missing.client }));
    expect(defaultRow(unpublished.body).facts.join(" ")).toMatch(/no published \(LIVE\) version/);
  });
});

describe("aws reader", () => {
  it("parses env: valid ids only, at most five", () => {
    const e = readAwsEnv({ AWS_ROLE_ARN: " arn:aws:iam::1:role/x ", DEMO_DISTRIBUTION_IDS: `${ID}, bad id,e1lower, E2ABCDEFGHIJKL,E3ABCDEFGHIJKL,E4ABCDEFGHIJKL,E5ABCDEFGHIJKL,E6ABCDEFGHIJKL` });
    expect(e.roleArn).toBe("arn:aws:iam::1:role/x");
    expect(e.ids).toHaveLength(5);
    expect(e.ids).not.toContain("bad id");
    expect(readAwsEnv({}).ids).toEqual([]);
  });

  it("finds custom cache policy ids only (managed ones are known), capped and sanitized", () => {
    const dist = { DistributionConfig: smallEstate().DistributionConfig };
    expect(customPolicyIds(dist)).toEqual([CUSTOM_POLICY]);
    expect(customPolicyIds({})).toEqual([]);
    expect(customPolicyIds({ DistributionConfig: { DefaultCacheBehavior: { CachePolicyId: "../../x" } } })).toEqual([]);
  });

  it("finds each response headers policy id once, sanitized", () => {
    expect(responseHeadersPolicyIds(NORTHWIND.config)).toEqual(["c3b2a190-8d7e-4f6a-9b5c-0d1e2f3a4b5c"]);
    expect(responseHeadersPolicyIds({})).toEqual([]);
    expect(responseHeadersPolicyIds({ DistributionConfig: { DefaultCacheBehavior: { ResponseHeadersPolicyId: "../../x" } } })).toEqual([]);
  });

  it("refuses an invalid id before touching the client", async () => {
    const aws = fakeAws();
    await expect(readDistribution(aws.client, "x; DROP")).rejects.toBeInstanceOf(AwsReadError);
    expect(aws.sent).toEqual([]);
  });

  it("maps error names to safe messages", () => {
    for (const [name, status] of [["NoSuchDistribution", 404], ["AccessDenied", 502], ["CredentialsProviderError", 502], ["TimeoutError", 504], ["Whatever", 502]] as const) {
      const e = mapAwsError(Object.assign(new Error("arn:aws:iam::111122223333:role/secret"), { name }));
      expect(e.status).toBe(status);
      expect(e.message).not.toMatch(/111122223333/);
    }
  });

  it("lists allowlisted distributions with a reason for each one it could not read", async () => {
    const mixed: CloudFrontLike = {
      async send(command) {
        const input = (command as { input: { Id: string } }).input;
        if (input.Id === "E2BADBADBADBAD") throw Object.assign(new Error("x"), { name: "NoSuchDistribution" });
        return { Distribution: { Id: input.Id, DomainName: "d1.cloudfront.net", DistributionConfig: { Comment: "Northwind\u0007 demo", Aliases: { Items: ["shop.example.com"] } } } };
      },
    };
    const out = await listDistributions(mixed, [ID, "E2BADBADBADBAD"]);
    expect(out.distributions).toEqual([{ id: ID, domainName: "d1.cloudfront.net", aliases: ["shop.example.com"], comment: "Northwind demo" }]);
    expect(out.unavailable).toEqual([{ id: "E2BADBADBADBAD", reason: "That distribution does not exist in the sandbox account." }]);
  });
});

describe("status and listing endpoints", () => {
  it("status reports model and AWS configuration without leaking values", async () => {
    const res = handleStatus(deps({ modelStatus: () => ({ enabled: true, id: "anthropic/claude-sonnet-5.5" }), awsEnv: () => ({ roleArn: "arn:aws:iam::1:role/x", ids: [ID] }) }));
    const body = await res.json();
    expect(body).toEqual({ model: { enabled: true, id: "anthropic/claude-sonnet-5.5" }, aws: { configured: true }, mirror: { configured: false } });
    expect(JSON.stringify(body)).not.toContain("arn:aws");
  });

  it("listing degrades gracefully when AWS is not configured, and when the read itself fails", async () => {
    const none = await (await handleListDistributions(deps())).json();
    expect(none).toMatchObject({ available: false, distributions: [] });
    const env = { roleArn: "arn:aws:iam::1:role/x", ids: [ID] };
    const broken = await (await handleListDistributions(deps({ awsEnv: () => env, awsClient: () => fakeAws({ fail: Object.assign(new Error("x"), { name: "ExpiredToken" }) }).client }))).json();
    expect(broken.available).toBe(false);
    expect(broken.unavailable[0].reason).toMatch(/Could not assume the AWS role/);
    const ok = await (await handleListDistributions(deps({ awsEnv: () => env, awsClient: () => fakeAws().client }))).json();
    expect(ok.available).toBe(true);
    expect(ok.distributions[0].id).toBe(ID);
  });
});

describe("live AWS without an allowlist", () => {
  const env = { roleArn: "arn:aws:iam::111122223333:role/cf-to-vercel-readonly", ids: [] as string[] };

  it("allows any well-formed id when there is no allowlist, and only listed ids when there is one", () => {
    expect(distributionAllowed(env, ID)).toBe(true);
    expect(distributionAllowed(env, "x; DROP")).toBe(false);
    expect(distributionAllowed({ ...env, ids: [ID] }, "E2ZZZZZZZZZZZZ")).toBe(false);
  });

  it("lists what the role can see with ListDistributions", async () => {
    const sent: string[] = [];
    const client: CloudFrontLike = {
      async send(command) {
        sent.push((command as { constructor: { name: string } }).constructor.name);
        return {
          DistributionList: {
            Items: [
              { Id: ID, DomainName: "d1.cloudfront.net", Aliases: { Quantity: 0 }, Comment: "store" },
              { Id: "not valid!", DomainName: "x" },
            ],
          },
        };
      },
    };
    const res = await (await handleListDistributions(deps({ awsEnv: () => env, awsClient: () => client }))).json();
    expect(sent).toEqual(["ListDistributionsCommand"]);
    expect(res.distributions).toEqual([{ id: ID, domainName: "d1.cloudfront.net", aliases: [], comment: "store" }]);
  });

  it("says which permission is missing when the role may not list", async () => {
    const denied: CloudFrontLike = {
      async send() {
        throw Object.assign(new Error("arn:aws:iam::111122223333:role/x"), { name: "AccessDenied" });
      },
    };
    const res = await (await handleListDistributions(deps({ awsEnv: () => env, awsClient: () => denied }))).json();
    expect(res.available).toBe(false);
    expect(res.reason).toMatch(/ListDistributions/);
    expect(JSON.stringify(res)).not.toContain("111122223333");
  });

  it("reads a distribution that is not on any allowlist", async () => {
    const { res } = await run({ source: { kind: "aws", distributionId: ID } }, deps({ awsEnv: () => env, awsClient: () => fakeAws().client }));
    expect(res.status).toBe(200);
  });
});

describe("POST /api/deploy: the mirror project", () => {
  const env = { roleArn: "arn:aws:iam::111122223333:role/cf-to-vercel-readonly", ids: [ID] };
  const mirror = { token: "test-token", team: "team_abc", project: "cloudfront-mirror" };
  const deployReq = (body: unknown) => new Request("http://localhost/api/deploy", { method: "POST", body: JSON.stringify(body) });

  /** A fake Vercel API. `existing` is the fingerprint the live production deployment carries, if any. */
  function fakeVercel(opts: { project?: boolean; existing?: string; status?: number } = {}) {
    const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
    let created = opts.project ?? true;
    const fetch = async (url: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : undefined;
      calls.push({ method, url, body });
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer test-token");
      if (opts.status) return Response.json({ error: { message: "secret detail team_abc" } }, { status: opts.status });
      const project = { id: "prj_1", name: "cloudfront-mirror", targets: { production: { alias: ["cloudfront-mirror.vercel.app"] } } };
      if (url.includes("/v9/projects/")) return created ? Response.json(project) : Response.json({}, { status: 404 });
      if (url.includes("/v11/projects")) {
        created = true;
        return Response.json(project);
      }
      if (url.includes("/v6/deployments")) {
        return Response.json({ deployments: opts.existing ? [{ meta: { cfFingerprint: opts.existing } }] : [] });
      }
      if (url.includes("/v13/deployments")) return Response.json({ id: "dpl_1", inspectorUrl: "https://vercel.com/x/y/z" });
      throw new Error("unexpected " + url);
    };
    return { fetch, calls };
  }

  // Without its function, so a deployment is vercel.json alone; the middleware test below adds the function.
  const northwindAws = () =>
    fakeAws({
      config: northwindWithoutFunction().DistributionConfig,
      headers: NORTHWIND.resolved!.responseHeadersPolicies as Record<string, unknown>,
    }).client;

  async function deploy(body: unknown, over: Partial<Deps>) {
    const res = await handleDeploy(deployReq(body), deps({ awsEnv: () => env, awsClient: northwindAws, mirrorEnv: () => mirror, ...over }));
    return { res, body: await res.json() };
  }

  it("is unavailable without a token, and refuses ids outside the allowlist", async () => {
    expect((await deploy({ distributionId: ID }, { mirrorEnv: () => ({ project: "cloudfront-mirror" }) })).res.status).toBe(503);
    expect((await deploy({ distributionId: "E2ZZZZZZZZZZZZ" }, { fetch: fakeVercel().fetch })).res.status).toBe(403);
    expect((await deploy({ distributionId: ID, extra: 1 }, {})).res.status).toBe(400);
  });

  it("creates the project on first use and deploys vercel.json alone to production", async () => {
    const v = fakeVercel({ project: false });
    const { res, body } = await deploy({ distributionId: ID }, { fetch: v.fetch });
    expect(res.status).toBe(200);
    expect(body.mirror).toMatchObject({ status: "deployed", url: "https://cloudfront-mirror.vercel.app", inspectorUrl: "https://vercel.com/x/y/z" });
    expect(v.calls.some((c) => c.method === "POST" && c.url.includes("/v11/projects"))).toBe(true);
    const dep = v.calls.find((c) => c.url.includes("/v13/deployments"))!;
    expect(dep.url).toContain("teamId=team_abc");
    expect(dep.body).toMatchObject({ target: "production", project: "prj_1" });
    const files = dep.body!.files as { file: string; data: string }[];
    // With no CloudFront Function to carry, vercel.json is the only file.
    expect(files.map((f) => f.file)).toEqual(["vercel.json"]);
    const served = JSON.parse(Buffer.from(files[0].data, "base64").toString());
    expect(served.rewrites).toHaveLength(7); // six paths, plus the root path's own rule
    expect((dep.body!.meta as Record<string, string>).cfFingerprint).toBe(body.mirror.fingerprint);
    expect(body.mirror.files).toEqual(["vercel.json"]);
  });

  it("deploys nothing when production already serves the same vercel.json", async () => {
    const first = await deploy({ distributionId: ID }, { fetch: fakeVercel().fetch });
    const v = fakeVercel({ existing: first.body.mirror.fingerprint });
    const { body } = await deploy({ distributionId: ID }, { fetch: v.fetch });
    expect(body.mirror.status).toBe("unchanged");
    expect(v.calls.some((c) => c.url.includes("/v13/deployments"))).toBe(false);
  });

  it("deploys nothing when the default path needs a decision, so a working mirror is not replaced by one that answers 404", async () => {
    // The function on the default behavior cannot be read, so its path needs a decision and has no rewrite.
    const unread = () =>
      fakeAws({
        config: northwindLive().config.DistributionConfig,
        headers: NORTHWIND.resolved!.responseHeadersPolicies as Record<string, unknown>,
        functions: {},
      }).client;
    const v = fakeVercel();
    const { res, body } = await deploy({ distributionId: ID }, { fetch: v.fetch, awsClient: unread });
    expect(res.status).toBe(422);
    expect(body.error).toMatch(/^Not deployed: the default path \(\*\) needs a decision/);
    expect(v.calls).toEqual([]);
  });

  it("deploys again when the distribution changed", async () => {
    const v = fakeVercel({ existing: fingerprintOf([{ path: "vercel.json", content: "an older vercel.json" }]) });
    const { body } = await deploy({ distributionId: ID }, { fetch: v.fetch });
    expect(body.mirror.status).toBe("deployed");
  });

  it("deploys middleware.js and package.json with vercel.json when a CloudFront Function is carried", async () => {
    const withCode = (code: string) => () =>
      fakeAws({
        config: northwindLive().config.DistributionConfig,
        headers: NORTHWIND.resolved!.responseHeadersPolicies as Record<string, unknown>,
        functions: { "nw-viewer-request": code },
      }).client;
    const v = fakeVercel();
    const { res, body } = await deploy({ distributionId: ID }, { fetch: v.fetch, awsClient: withCode(NW_FUNCTION) });
    expect(res.status).toBe(200);
    const dep = v.calls.find((c) => c.url.includes("/v13/deployments"))!;
    const files = dep.body!.files as { file: string; data: string }[];
    expect(files.map((f) => f.file)).toEqual(["vercel.json", "middleware.js", "package.json"]);
    expect(Buffer.from(files[1].data, "base64").toString()).toContain("OLD_CATEGORY"); // the function's own code
    expect(JSON.parse(Buffer.from(files[2].data, "base64").toString())).toMatchObject({ type: "module" });
    expect(body.mirror.files).toEqual(["vercel.json", "middleware.js", "package.json"]);

    // The fingerprint covers every file, so publishing a change to the function alone deploys again.
    const same = await deploy({ distributionId: ID }, { fetch: fakeVercel({ existing: body.mirror.fingerprint }).fetch, awsClient: withCode(NW_FUNCTION) });
    expect(same.body.mirror.status).toBe("unchanged");
    const edited = await deploy(
      { distributionId: ID },
      { fetch: fakeVercel({ existing: body.mirror.fingerprint }).fetch, awsClient: withCode(`${NW_FUNCTION}\n// v2`) },
    );
    expect(edited.body.mirror.status).toBe("deployed");
  });

  it("deploys only vercel.json, middleware.js and package.json, and never without vercel.json", async () => {
    const attempt = (files: { path: string; content: string }[]) =>
      deployMirror({ env: mirror, fetch: fakeVercel().fetch, files, distributionId: ID });
    await expect(attempt([{ path: "vercel.json", content: "{}" }, { path: "api/run.js", content: "" }])).rejects.toMatchObject({ status: 400 });
    await expect(attempt([{ path: "middleware.js", content: "" }])).rejects.toBeInstanceOf(MirrorError);
  });

  it("refuses to deploy over this tool's own project, found by id or by production host", async () => {
    for (const self of [{ selfProjectId: "prj_1" }, { selfHost: "cloudfront-mirror.vercel.app" }]) {
      const v = fakeVercel();
      const { res, body } = await deploy({ distributionId: ID }, { fetch: v.fetch, mirrorEnv: () => ({ ...mirror, ...self }) });
      expect(res.status).toBe(409);
      expect(body.error).toMatch(/own project/);
      expect(v.calls.some((c) => c.url.includes("/v13/deployments"))).toBe(false);
    }
    expect(readMirrorEnv({ VERCEL_PROJECT_ID: "prj_9", VERCEL_PROJECT_PRODUCTION_URL: "CF-To-Vercel.vercel.app" })).toMatchObject({
      selfProjectId: "prj_9",
      selfHost: "cf-to-vercel.vercel.app",
    });
  });

  it("never forwards Vercel's error text", async () => {
    const { res, body } = await deploy({ distributionId: ID }, { fetch: fakeVercel({ status: 403 }).fetch });
    expect(res.status).toBe(502);
    expect(body.error).toMatch(/refused the token/);
    expect(JSON.stringify(body)).not.toContain("secret detail");
  });

  it("reads its settings safely: a bad project name falls back to the default", () => {
    expect(readMirrorEnv({ MIRROR_VERCEL_TOKEN: " t ", MIRROR_PROJECT: "../evil" })).toEqual({ token: "t", team: undefined, project: "cloudfront-mirror" });
    expect(readMirrorEnv({ MIRROR_PROJECT: "My-Mirror", MIRROR_VERCEL_TEAM: "newbee7" })).toMatchObject({ project: "my-mirror", team: "newbee7" });
  });
});
