import { z } from "zod";
import type { Distribution } from "../cloudfront/types";
import { CAPABILITY_IDS } from "../vercel/capabilities";
import { isPublicEndpoint, isS3, runsAsMiddleware } from "./rules";
import { quoteInNote } from "./verdicts";
import type { InvariantResult, Plan, PresetId, Row, Snapshot, Verdict } from "./types";

/**
 * Checks that must hold for any assessment, whoever produced the verdicts
 * (rules, model, constraint lock or human). They run on the server after every
 * assessment and again in the browser after every human override.
 */

/** Strict mirror of the vercel.json subset this tool emits. Unknown top-level keys fail. */
const HeaderPair = z.object({ key: z.string().min(1), value: z.string() }).strict();
export const VercelJsonSubset = z
  .object({
    $schema: z.literal("https://openapi.vercel.sh/vercel.json"),
    rewrites: z
      .array(z.object({ source: z.string().startsWith("/"), destination: z.string().min(1) }).strict())
      .optional(),
    redirects: z
      .array(
        z
          .object({
            source: z.string().startsWith("/"),
            destination: z.string().min(1),
            permanent: z.boolean(),
          })
          .strict(),
      )
      .optional(),
    headers: z
      .array(
        z
          .object({ source: z.string().startsWith("/"), headers: z.array(HeaderPair).min(1) })
          .strict(),
      )
      .optional(),
  })
  .strict();

/** Secret-shaped strings. Also used to set aside CloudFront Function code that holds a credential. */
export const SECRET_PATTERNS: [string, RegExp][] = [
  ["AWS access key id", /\bAKIA[0-9A-Z]{16}\b/],
  ["private key block", /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
  ["AWS secret key assignment", /aws_secret_access_key/i],
  ["bearer token", /\bBearer\s+[A-Za-z0-9._~+/-]{20,}/],
];

const ok = (id: string, title: string): InvariantResult => ({ id, title, ok: true });
const bad = (id: string, title: string, detail: string): InvariantResult => ({ id, title, ok: false, detail });

export interface InvariantInput {
  dist: Distribution;
  rows: Row[];
  verdicts: Verdict[];
  plan: Plan;
  note: string;
  constraints: PresetId[];
  /** Only passed when the note and the config are unchanged since the earlier run. */
  previous?: Pick<Snapshot, "rows" | "verdicts" | "constraints">;
}

export function checkInvariants(a: InvariantInput): InvariantResult[] {
  const out: InvariantResult[] = [];
  const vBy = new Map(a.verdicts.map((v) => [v.rowId, v]));
  const origins = new Map(a.dist.origins.map((o) => [o.id, o]));

  // 1. Coverage: every behavior and every control exactly once.
  {
    const t = "Every behavior and control is accounted for exactly once";
    const problems: string[] = [];
    for (const b of a.dist.behaviors) {
      const n = a.verdicts.filter((v) => v.rowId === b.id).length;
      if (n !== 1) problems.push(`${b.pattern}: ${n} verdicts`);
    }
    if (a.rows.length !== a.dist.behaviors.length) problems.push("row count differs from behavior count");
    const want = [
      a.dist.wafAclArn ? "waf" : null,
      a.dist.geo ? "geo" : null,
      a.dist.customErrors.length ? "errors" : null,
      a.dist.aliases.length ? "aliases" : null,
    ].filter(Boolean);
    for (const c of want) {
      const n = a.plan.controls.filter((x) => x.id === c).length;
      if (n !== 1) problems.push(`control ${c}: ${n} entries`);
    }
    out.push(problems.length ? bad("coverage", t, problems.join("; ")) : ok("coverage", t));
  }

  // 2. Allowed: automatic picks stay inside the rule-allowed set; human picks come from the row's menu.
  {
    const t = "Every verdict is inside what the rules allow";
    const problems: string[] = [];
    for (const r of a.rows) {
      const v = vBy.get(r.id);
      if (!v) continue;
      if (v.source === "human") {
        const opt = r.options.find((o) => o.id === v.option);
        if (!opt || opt.treatment !== v.treatment) problems.push(`${r.pattern}: human choice is not on the row's menu`);
      } else if (!r.allowed.includes(v.treatment)) {
        problems.push(`${r.pattern}: "${v.treatment}" is not allowed`);
      }
    }
    out.push(problems.length ? bad("allowed", t, problems.join("; ")) : ok("allowed", t));
  }

  // 3. Grounding: deviating from the rules default needs the user's own words.
  {
    const t = "Deviations from the rules default quote the context note";
    const problems: string[] = [];
    for (const r of a.rows) {
      const v = vBy.get(r.id);
      if (!v || v.source !== "model") continue;
      const deviates = v.treatment !== r.ruleDefault && v.treatment !== "decide";
      if (deviates && !(v.noteQuote && quoteInNote(v.noteQuote, a.note))) {
        problems.push(`${r.pattern}: "${v.treatment}" has no verbatim note quote`);
      }
      if (v.noteQuote && !quoteInNote(v.noteQuote, a.note)) {
        problems.push(`${r.pattern}: quote is not in the note`);
      }
    }
    out.push(problems.length ? bad("grounding", t, problems.join("; ")) : ok("grounding", t));
  }

  // 4. Capabilities cited exist.
  {
    const t = "Every cited platform capability exists in the matrix";
    const unknown = new Set<string>();
    for (const v of a.verdicts) for (const c of v.capabilityIds) if (!CAPABILITY_IDS.has(c)) unknown.add(c);
    for (const r of a.rows) for (const c of r.capabilityIds) if (!CAPABILITY_IDS.has(c)) unknown.add(c);
    for (const s of a.plan.rollout) for (const c of s.capabilityIds) if (!CAPABILITY_IDS.has(c)) unknown.add(c);
    out.push(unknown.size ? bad("capabilities", t, [...unknown].join(", ")) : ok("capabilities", t));
  }

  // 5. Constraints are respected.
  {
    const t = "Constraints are respected";
    const problems: string[] = [];
    for (const r of a.rows) {
      const v = vBy.get(r.id);
      const o = origins.get(r.originId);
      if (!v || !o) continue;
      if (a.constraints.includes("no-public-origin") && isPublicEndpoint(o.kind) && v.treatment === "proxied") {
        problems.push(`${r.pattern}: proxied to a public endpoint`);
      }
      if (r.locked && v.treatment !== r.locked.treatment) {
        problems.push(`${r.pattern}: locked row changed`);
      }
      if (a.constraints.includes("keep-s3-content-in-aws") && isS3(o.kind) && v.treatment !== "stays") {
        problems.push(`${r.pattern}: S3 content not staying`);
      }
    }
    out.push(problems.length ? bad("constraints", t, problems.join("; ")) : ok("constraints", t));
  }

  // 6. TTL carry-over is shown or flagged for every proxied row.
  {
    const t = "Every proxied row has a TTL note or a TODO";
    const problems: string[] = [];
    for (const r of a.rows) {
      if (vBy.get(r.id)?.treatment !== "proxied") continue;
      const has = a.plan.ttl.some((x) => x.rowId === r.id) || a.plan.todos.some((x) => x.startsWith(`[${r.pattern}]`));
      if (!has) problems.push(r.pattern);
    }
    out.push(problems.length ? bad("ttl", t, problems.join(", ")) : ok("ttl", t));
  }

  // 7. No origin silently disappears.
  {
    const t = "No origin silently disappears";
    const problems: string[] = [];
    const behaviorOf = new Map(a.dist.behaviors.map((b) => [b.id, b]));
    for (const o of a.dist.origins) {
      const kept = a.rows.some((r) => {
        const treatment = vBy.get(r.id)?.treatment ?? "";
        if (r.originId === o.id) return ["proxied", "stays", "decide"].includes(treatment);
        // An origin-group member that is not the primary stays in use only while CloudFront keeps serving the path.
        return ["stays", "decide"].includes(treatment) && !!behaviorOf.get(r.id)?.failover?.members.includes(o.id);
      });
      const retired = a.plan.retiredOrigins.includes(o.id);
      if (kept === retired) problems.push(`${o.id}: ${kept ? "kept and retired" : "neither kept nor retired"}`);
    }
    out.push(problems.length ? bad("origins", t, problems.join("; ")) : ok("origins", t));
  }

  // 8. Output matches the verified vercel.json subset.
  {
    const t = "Generated vercel.json matches the verified subset";
    const parsed = VercelJsonSubset.safeParse(a.plan.vercelJson);
    const problems: string[] = [];
    if (!parsed.success) problems.push(parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
    else {
      const seen = new Set<string>();
      for (const rw of parsed.data.rewrites ?? []) {
        if (seen.has(rw.source)) problems.push(`duplicate rewrite source ${rw.source}`);
        seen.add(rw.source);
        try {
          const u = new URL(rw.destination);
          if (u.protocol !== "https:" && u.protocol !== "http:") problems.push(`bad protocol ${rw.destination}`);
        } catch {
          problems.push(`destination is not a URL: ${rw.destination}`);
        }
      }
    }
    out.push(problems.length ? bad("schema", t, problems.join("; ")) : ok("schema", t));
  }

  // 9. Diff discipline: only rows whose analysis changed may change, and each change cites why.
  if (a.previous) {
    const t = "Only affected rows changed, and each change cites a constraint";
    const problems: string[] = [];
    const prevRow = new Map(a.previous.rows.map((r) => [r.id, r]));
    const prevV = new Map(a.previous.verdicts.map((v) => [v.rowId, v]));
    const added = a.constraints.filter((c) => !a.previous!.constraints.includes(c));
    for (const r of a.rows) {
      const pr = prevRow.get(r.id);
      const pv = prevV.get(r.id);
      const v = vBy.get(r.id);
      if (!pr || !pv || !v) continue;
      const changed = pv.treatment !== v.treatment || pv.option !== v.option;
      if (pr.hash === r.hash && changed && v.source !== "human" && pv.source !== "human") {
        problems.push(`${r.pattern}: changed although its analysis did not`);
      }
      if (changed && v.source !== "human" && pv.source !== "human") {
        if (!v.because.some((c) => added.includes(c))) problems.push(`${r.pattern}: changed without citing a new constraint`);
      }
    }
    out.push(problems.length ? bad("diff", t, problems.join("; ")) : ok("diff", t));
  }

  // 10. Nothing secret-shaped reaches the output.
  {
    const t = "No secret-shaped strings in the output";
    const text = JSON.stringify({ plan: a.plan, verdicts: a.verdicts, rows: a.rows });
    const hits = SECRET_PATTERNS.filter(([, re]) => re.test(text)).map(([n]) => n);
    out.push(hits.length ? bad("secrets", t, hits.join(", ")) : ok("secrets", t));
  }

  // 11. An edge function is carried over or explicitly replaced, never dropped by proxying its path.
  {
    const t = "No edge function is dropped from a path Vercel serves";
    const problems: string[] = [];
    const behaviorOf = new Map(a.dist.behaviors.map((b) => [b.id, b]));
    const inMiddleware = new Set(a.plan.middleware?.patterns ?? []);
    for (const r of a.rows) {
      const v = vBy.get(r.id);
      const b = behaviorOf.get(r.id);
      if (!v || !b || b.edgeFunctions.length === 0) continue;
      if (runsAsMiddleware(b)) {
        if ((v.treatment === "proxied" || v.treatment === "moves") && !inMiddleware.has(b.pattern)) {
          problems.push(`${r.pattern}: its function is missing from middleware.js`);
        }
      } else if (v.treatment === "proxied") {
        problems.push(`${r.pattern}: proxied without its edge function`);
      }
    }
    out.push(problems.length ? bad("edge-functions", t, problems.join("; ")) : ok("edge-functions", t));
  }

  return out;
}
