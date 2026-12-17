/**
 * Creates the three Northwind tiers as real, disabled CloudFront distributions in a sandbox AWS account, with
 * only resources that cost nothing at rest. See AWS_SETUP.md, "The Northwind tiers in AWS".
 *
 *   npm run aws:northwind -- up        create what is missing (safe to re-run)
 *   npm run aws:northwind -- status    show what exists, and the DEMO_DISTRIBUTION_IDS value
 *   npm run aws:northwind -- down      delete everything `up` created, in reverse order (safe to re-run)
 *   npm run aws:northwind -- plan      print the three distribution configs with stand-in ids; no AWS calls
 *
 * Options: --origin-domain <host>  a real domain for the app origin, such as a Lambda function URL host
 *                                  (default: the bundled placeholder host)
 *
 * It runs the AWS CLI with your own credentials (AWS_PROFILE is honored). The ids of what it creates are kept
 * in .aws-northwind.json (gitignored), so `down` deletes exactly that and nothing else. A policy or a tier's
 * distribution that already exists, such as a tier made by hand, is used as it is and never deleted.
 */
import { execFileSync } from "node:child_process";
import { generateKeyPairSync } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  CLOUDFRONT_FUNCTIONS,
  LAMBDA_FUNCTIONS,
  SANDBOX_DIFFERENCES,
  sandboxConfig,
  type SandboxIds,
} from "../aws/northwind/sandbox";
import tier1 from "../data/scenarios/northwind-tier1.json";
import tier2 from "../data/scenarios/northwind-tier2.json";
import tier3 from "../data/scenarios/northwind-tier3.json";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dir = join(root, "aws", "northwind");
const STATE_FILE = join(root, ".aws-northwind.json");
const TIERS = [tier1, tier2, tier3] as const;
const ROLE = "nw-lambda-edge";
const LAMBDA_RUNTIME = "nodejs22.x";

interface State {
  account?: string;
  ids: Record<string, string>;
  arns: Record<string, string>;
  buckets: Partial<Record<"snapshot" | "lookbook", string>>;
  publicKeyId?: string;
  roleArn?: string;
  distributions: Record<string, { id: string; arn: string; domainName: string }>;
  /** What existed before `up` ran (found by name or comment): `up` uses it, `down` leaves it alone. */
  found?: { policies: string[]; distributions: Record<string, { id: string; arn: string; domainName: string }> };
}

const load = (): State =>
  existsSync(STATE_FILE)
    ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as State)
    : { ids: {}, arns: {}, buckets: {}, distributions: {} };
const save = (s: State) => writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + "\n");

const log = (msg: string) => console.log(msg);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const tmp = mkdtempSync(join(tmpdir(), "aws-northwind-"));
process.on("exit", () => rmSync(tmp, { recursive: true, force: true }));
let n = 0;
const file = (data: unknown) => {
  const p = join(tmp, `${n++}.json`);
  writeFileSync(p, typeof data === "string" ? data : JSON.stringify(data));
  return `file://${p}`;
};

class AwsError extends Error {}

/** Runs the AWS CLI and parses its JSON. Region us-east-1: CloudFront's control plane and Lambda@Edge live there. */
function aws(...args: string[]): Record<string, unknown> {
  try {
    const out = execFileSync("aws", [...args, "--region", "us-east-1", "--output", "json"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    return out.trim() ? (JSON.parse(out) as Record<string, unknown>) : {};
  } catch (e) {
    const err = e as { stderr?: string; code?: string };
    if (err.code === "ENOENT") throw new AwsError("The AWS CLI is not installed. See AWS_SETUP.md, step 0.");
    throw new AwsError((err.stderr ?? String(e)).trim());
  }
}
const missing = (e: unknown) => e instanceof AwsError && /NoSuch|NotFound|ResourceNotFound|404/.test(e.message);

type Item = Record<string, unknown>;
const items = (list: unknown): Item[] =>
  (list && typeof list === "object" && Array.isArray((list as { Items?: unknown }).Items) ? (list as { Items: Item[] }).Items : []);
const read = (name: string) => readFileSync(join(dir, name), "utf8");

// ---------------------------------------------------------------------------------------------------- up

async function up(originDomain?: string) {
  const s = load();
  const account = String(aws("sts", "get-caller-identity").Account);
  if (s.account && s.account !== account) {
    throw new Error(`.aws-northwind.json belongs to account ${s.account}, but the CLI is signed in to ${account}.`);
  }
  s.account = account;
  save(s);
  log(`AWS account ${account}`);

  // Policies. Looked up by name first, so a re-run finds what an earlier run made.
  const policy = (kind: "cache" | "origin-request" | "response-headers", name: string, config: unknown) => {
    if (s.ids[name]) return;
    const list = { cache: "list-cache-policies", "origin-request": "list-origin-request-policies", "response-headers": "list-response-headers-policies" }[kind];
    const key = { cache: "CachePolicy", "origin-request": "OriginRequestPolicy", "response-headers": "ResponseHeadersPolicy" }[kind];
    const listed = items(aws("cloudfront", list, "--type", "custom")[`${key}List`]);
    const found = listed.find((p) => ((p[key] as Item)[`${key}Config`] as Item).Name === name);
    const id = found
      ? String((found[key] as Item).Id)
      : String((aws("cloudfront", `create-${kind}-policy`, `--${kind}-policy-config`, file(config))[key] as Item).Id);
    s.ids[name] = id;
    if (found) s.found = { policies: [...(s.found?.policies ?? []), name], distributions: s.found?.distributions ?? {} };
    save(s);
    log(`  ${found ? "found (left in place by down)" : "created"} ${kind} policy ${name}: ${id}`);
  };
  log("Policies");
  policy("cache", "nw-html-5m", JSON.parse(read("policies/nw-html-5m.cache-policy.json")));
  policy("cache", "nw-html-cohort-keyed", JSON.parse(read("policies/nw-html-cohort-keyed.cache-policy.json")));
  policy("origin-request", "nw-pages-origin", JSON.parse(read("policies/nw-pages-origin.origin-request-policy.json")));
  // The headers policy is the one the bundled tiers carry, so the live read and the bundled tier match.
  policy("response-headers", "nw-security-headers", Object.values(tier1.resolved.responseHeadersPolicies)[0]);

  log("CloudFront Functions");
  for (const name of CLOUDFRONT_FUNCTIONS) {
    if (s.arns[name]) continue;
    let etag: string;
    try {
      etag = String(aws("cloudfront", "describe-function", "--name", name).ETag);
    } catch (e) {
      if (!missing(e)) throw e;
      const code = join(dir, "functions", `${name}.js`);
      etag = String(
        aws("cloudfront", "create-function", "--name", name, "--function-config",
          file({ Comment: "Northwind demo, synthetic", Runtime: "cloudfront-js-2.0" }), "--function-code", `fileb://${code}`).ETag,
      );
    }
    aws("cloudfront", "publish-function", "--name", name, "--if-match", etag);
    const live = aws("cloudfront", "describe-function", "--name", name, "--stage", "LIVE");
    s.arns[name] = String(((live.FunctionSummary as Item).FunctionMetadata as Item).FunctionARN);
    save(s);
    log(`  ${name}: ${s.arns[name]}`);
  }

  log("Lambda@Edge");
  if (!s.roleArn) {
    try {
      s.roleArn = String((aws("iam", "get-role", "--role-name", ROLE).Role as Item).Arn);
    } catch (e) {
      if (!missing(e)) throw e;
      const trust = {
        Version: "2012-10-17",
        Statement: [{ Effect: "Allow", Principal: { Service: ["lambda.amazonaws.com", "edgelambda.amazonaws.com"] }, Action: "sts:AssumeRole" }],
      };
      s.roleArn = String((aws("iam", "create-role", "--role-name", ROLE, "--assume-role-policy-document", file(trust)).Role as Item).Arn);
      aws("iam", "attach-role-policy", "--role-name", ROLE, "--policy-arn", "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole");
      log(`  created role ${ROLE}; waiting for IAM to propagate`);
      await sleep(15_000);
    }
    save(s);
  }
  for (const name of LAMBDA_FUNCTIONS) {
    if (s.arns[name]) continue;
    try {
      aws("lambda", "get-function", "--function-name", name);
    } catch (e) {
      if (!missing(e)) throw e;
      const zip = join(tmp, `${name}.zip`);
      execFileSync("zip", ["-j", "-q", zip, join(dir, "lambda", name, "index.mjs")]);
      for (let attempt = 1; ; attempt++) {
        try {
          aws("lambda", "create-function", "--function-name", name, "--runtime", LAMBDA_RUNTIME, "--handler", "index.handler",
            "--role", s.roleArn!, "--zip-file", `fileb://${zip}`, "--timeout", "5", "--memory-size", "128",
            "--description", "Northwind demo (synthetic)");
          break;
        } catch (err) {
          // A new role can take a little longer to be assumable by Lambda.
          if (attempt >= 4 || !(err instanceof AwsError) || !/role|assume/i.test(err.message)) throw err;
          await sleep(10_000);
        }
      }
      aws("lambda", "wait", "function-active-v2", "--function-name", name);
    }
    s.arns[name] = String(aws("lambda", "publish-version", "--function-name", name).FunctionArn);
    save(s);
    log(`  ${name}: ${s.arns[name]}`);
  }

  log("S3 buckets (private, empty)");
  for (const role of ["snapshot", "lookbook"] as const) {
    if (s.buckets[role]) continue;
    const bucket = `northwind-outfitters-${role}-${account}`;
    try {
      aws("s3api", "head-bucket", "--bucket", bucket);
    } catch (e) {
      if (!(e instanceof AwsError)) throw e;
      aws("s3api", "create-bucket", "--bucket", bucket);
    }
    aws("s3api", "put-public-access-block", "--bucket", bucket, "--public-access-block-configuration",
      "BlockPublicAcls=true,IgnorePublicAcls=true,BlockPublicPolicy=true,RestrictPublicBuckets=true");
    s.buckets[role] = bucket;
    save(s);
    log(`  ${bucket}`);
  }

  log("Origin access controls");
  for (const name of ["nw-snapshot-oac", "nw-lookbook-oac"]) {
    if (s.ids[name]) continue;
    const found = items(aws("cloudfront", "list-origin-access-controls").OriginAccessControlList).find((o) => o.Name === name);
    s.ids[name] = found
      ? String(found.Id)
      : String(((aws("cloudfront", "create-origin-access-control", "--origin-access-control-config",
          `Name=${name},SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3`).OriginAccessControl as Item).Id));
    save(s);
    log(`  ${name}: ${s.ids[name]}`);
  }

  log("Key group for the signed lookbook URLs");
  if (!s.ids["nw-lookbook-signers"]) {
    if (!s.publicKeyId) {
      // Only the public half is uploaded. The private half is never written anywhere, so no URL can be signed:
      // the distribution is disabled and only needs the key group to exist.
      const { publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, publicKeyEncoding: { type: "spki", format: "pem" }, privateKeyEncoding: { type: "pkcs8", format: "pem" } });
      const out = aws("cloudfront", "create-public-key", "--public-key-config",
        file({ CallerReference: `nw-lookbook-${account}`, Name: "nw-lookbook-signer", EncodedKey: publicKey, Comment: "Northwind demo (synthetic)" }));
      s.publicKeyId = String((out.PublicKey as Item).Id);
      save(s);
    }
    s.ids["nw-lookbook-signers"] = String(((aws("cloudfront", "create-key-group", "--key-group-config",
      file({ Name: "nw-lookbook-signers", Items: [s.publicKeyId], Comment: "Northwind demo (synthetic)" })).KeyGroup as Item).Id));
    save(s);
    log(`  nw-lookbook-signers: ${s.ids["nw-lookbook-signers"]}`);
  }

  log("Distributions (disabled)");
  const ids = sandboxIds(s, originDomain);
  // A tier made outside this script carries the bundled comment. Creating it again would reuse its
  // CallerReference with a different config, which CloudFront rejects, so the one found is used instead.
  const listed = items(aws("cloudfront", "list-distributions").DistributionList);
  for (const t of TIERS) {
    if (s.distributions[t.id] || s.found?.distributions[t.id]) continue;
    const existing = listed.find((d) => d.Comment === t.config.DistributionConfig.Comment);
    if (existing) {
      const d = { id: String(existing.Id), arn: String(existing.ARN), domainName: String(existing.DomainName) };
      s.found = { policies: s.found?.policies ?? [], distributions: { ...s.found?.distributions, [t.id]: d } };
      save(s);
      log(`  ${t.id}: found ${d.id} (${d.domainName}), made outside this script; used as it is, never deleted by down`);
      continue;
    }
    const out = aws("cloudfront", "create-distribution", "--distribution-config", file(sandboxConfig(t.config, ids)));
    const d = out.Distribution as Item;
    s.distributions[t.id] = { id: String(d.Id), arn: String(d.ARN), domainName: String(d.DomainName) };
    save(s);
    log(`  ${t.id}: ${d.Id} (${d.DomainName})`);
  }

  // Tier 3's buckets admit only tier 3's distribution, the way an OAC bucket policy normally does.
  const t3 = s.distributions["northwind-tier3"] ?? s.found!.distributions["northwind-tier3"];
  for (const role of ["snapshot", "lookbook"] as const) {
    const bucket = s.buckets[role]!;
    aws("s3api", "put-bucket-policy", "--bucket", bucket, "--policy", JSON.stringify({
      Version: "2012-10-17",
      Statement: [{
        Sid: "AllowNorthwindTier3ThroughOac",
        Effect: "Allow",
        Principal: { Service: "cloudfront.amazonaws.com" },
        Action: "s3:GetObject",
        Resource: `arn:aws:s3:::${bucket}/*`,
        Condition: { StringEquals: { "AWS:SourceArn": t3.arn } },
      }],
    }));
  }

  status();
}

function sandboxIds(s: State, appOriginDomain?: string): SandboxIds {
  return { ids: s.ids, arns: s.arns, buckets: { snapshot: s.buckets.snapshot ?? "", lookbook: s.buckets.lookbook ?? "" }, appOriginDomain };
}

// ---------------------------------------------------------------------------------------------------- down

async function down() {
  const s = load();
  if (!s.account) return log("Nothing to delete: .aws-northwind.json is empty or missing.");
  const account = String(aws("sts", "get-caller-identity").Account);
  if (account !== s.account) throw new Error(`.aws-northwind.json belongs to account ${s.account}, but the CLI is signed in to ${account}.`);

  for (const [tier, d] of Object.entries(s.distributions)) {
    log(`Waiting for ${tier} (${d.id}) to finish deploying before it can be deleted`);
    try {
      aws("cloudfront", "wait", "distribution-deployed", "--id", d.id);
      const etag = String(aws("cloudfront", "get-distribution-config", "--id", d.id).ETag);
      aws("cloudfront", "delete-distribution", "--id", d.id, "--if-match", etag);
    } catch (e) {
      if (!missing(e)) throw e;
    }
    delete s.distributions[tier];
    save(s);
    log(`  deleted ${d.id}`);
  }

  for (const role of ["snapshot", "lookbook"] as const) {
    const bucket = s.buckets[role];
    if (!bucket) continue;
    try {
      aws("s3api", "delete-bucket", "--bucket", bucket);
    } catch (e) {
      if (!missing(e)) throw e;
    }
    delete s.buckets[role];
    save(s);
    log(`deleted bucket ${bucket}`);
  }

  const withEtag = (getArgs: string[], deleteArgs: string[], name: string) => {
    try {
      const etag = String(aws(...getArgs).ETag);
      aws(...deleteArgs, "--if-match", etag);
    } catch (e) {
      if (!missing(e)) throw e;
    }
    log(`deleted ${name}`);
  };
  for (const name of ["nw-snapshot-oac", "nw-lookbook-oac"]) {
    if (!s.ids[name]) continue;
    withEtag(["cloudfront", "get-origin-access-control", "--id", s.ids[name]], ["cloudfront", "delete-origin-access-control", "--id", s.ids[name]], name);
    delete s.ids[name];
    save(s);
  }
  if (s.ids["nw-lookbook-signers"]) {
    const id = s.ids["nw-lookbook-signers"];
    withEtag(["cloudfront", "get-key-group", "--id", id], ["cloudfront", "delete-key-group", "--id", id], "nw-lookbook-signers");
    delete s.ids["nw-lookbook-signers"];
    save(s);
  }
  if (s.publicKeyId) {
    withEtag(["cloudfront", "get-public-key", "--id", s.publicKeyId], ["cloudfront", "delete-public-key", "--id", s.publicKeyId], "nw-lookbook-signer public key");
    delete s.publicKeyId;
    save(s);
  }
  for (const name of CLOUDFRONT_FUNCTIONS) {
    if (!s.arns[name]) continue;
    withEtag(["cloudfront", "describe-function", "--name", name], ["cloudfront", "delete-function", "--name", name], name);
    delete s.arns[name];
    save(s);
  }
  for (const [name, kind] of [["nw-html-5m", "cache"], ["nw-html-cohort-keyed", "cache"], ["nw-pages-origin", "origin-request"], ["nw-security-headers", "response-headers"]] as const) {
    if (!s.ids[name]) continue;
    if (s.found?.policies.includes(name)) {
      log(`left ${name} in place: it existed before "up" ran`);
      delete s.ids[name];
      save(s);
      continue;
    }
    withEtag(["cloudfront", `get-${kind}-policy`, "--id", s.ids[name]], ["cloudfront", `delete-${kind}-policy`, "--id", s.ids[name]], name);
    delete s.ids[name];
    save(s);
  }

  let pending = false;
  for (const name of LAMBDA_FUNCTIONS) {
    if (!s.arns[name]) continue;
    try {
      aws("lambda", "delete-function", "--function-name", name);
    } catch (e) {
      if (!missing(e)) {
        // CloudFront removes Lambda@Edge replicas some time after the distribution is gone; until then AWS refuses.
        log(`could not delete ${name} yet (Lambda@Edge replicas are still being removed). Run "down" again in a few hours.`);
        pending = true;
        continue;
      }
    }
    delete s.arns[name];
    save(s);
    log(`deleted ${name}`);
  }
  if (!pending && s.roleArn) {
    try {
      aws("iam", "detach-role-policy", "--role-name", ROLE, "--policy-arn", "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole");
      aws("iam", "delete-role", "--role-name", ROLE);
    } catch (e) {
      if (!missing(e)) throw e;
    }
    delete s.roleArn;
    save(s);
    log(`deleted role ${ROLE}`);
  }
  if (!pending) {
    for (const [tier, d] of Object.entries(s.found?.distributions ?? {})) log(`left ${tier} (${d.id}) in place: it was made outside this script`);
    rmSync(STATE_FILE, { force: true });
    log("Everything the script created is deleted.");
  }
}

// ---------------------------------------------------------------------------------------------------- status, plan

function status() {
  const s = load();
  const made = Object.entries(s.distributions);
  const found = Object.entries(s.found?.distributions ?? {});
  if (!made.length && !found.length) return log("No Northwind distributions recorded in .aws-northwind.json.");
  log("\nNorthwind distributions:");
  for (const [tier, d] of made) log(`  ${tier}: ${d.id}  ${d.domainName}  (created disabled by this script)`);
  for (const [tier, d] of found) log(`  ${tier}: ${d.id}  ${d.domainName}  (found: made outside this script)`);
  const all = [...made, ...found].sort(([a], [b]) => a.localeCompare(b));
  log(`\nDEMO_DISTRIBUTION_IDS=${all.map(([, d]) => d.id).join(",")}`);
  log("Use those ids in the read policy (AWS_SETUP.md, step 3) and in the Vercel project's environment variables.");
  log("\nHow the sandbox copies differ from the bundled tiers:");
  for (const d of SANDBOX_DIFFERENCES) log(`  - ${d}`);
}

function plan(originDomain?: string) {
  const stand = (name: string) => `<${name}>`;
  const names = ["nw-html-5m", "nw-html-cohort-keyed", "nw-pages-origin", "nw-security-headers", "nw-lookbook-signers", "nw-snapshot-oac", "nw-lookbook-oac"];
  const ids: SandboxIds = {
    ids: Object.fromEntries(names.map((x) => [x, stand(x)])),
    arns: Object.fromEntries([...CLOUDFRONT_FUNCTIONS, ...LAMBDA_FUNCTIONS].map((x) => [x, stand(`${x} ARN`)])),
    buckets: { snapshot: "northwind-outfitters-snapshot-<ACCOUNT_ID>", lookbook: "northwind-outfitters-lookbook-<ACCOUNT_ID>" },
    appOriginDomain: originDomain,
  };
  for (const t of TIERS) log(`\n# ${t.id}\n${JSON.stringify(sandboxConfig(t.config, ids), null, 2)}`);
}

// ---------------------------------------------------------------------------------------------------- main

const [cmd, ...rest] = process.argv.slice(2);
const at = rest.indexOf("--origin-domain");
const originDomain = at >= 0 ? rest[at + 1] : undefined;
if (originDomain !== undefined && !/^[a-z0-9.-]{3,253}$/i.test(originDomain)) {
  console.error("--origin-domain must be a plain host name.");
  process.exit(1);
}

const run = { up: () => up(originDomain), down, status: async () => status(), plan: async () => plan(originDomain) }[cmd ?? ""];
if (!run) {
  console.error("Usage: npm run aws:northwind -- up | status | down | plan [--origin-domain <host>]");
  process.exit(1);
}
run().catch((e: unknown) => {
  console.error(`\n${e instanceof Error ? e.message : String(e)}`);
  console.error("Re-run the same command to continue; what was created so far is recorded in .aws-northwind.json.");
  process.exit(1);
});
