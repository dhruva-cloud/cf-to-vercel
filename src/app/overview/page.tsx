import type { Metadata } from "next";
import Link from "next/link";
import { CodeBox } from "@/components/CodeBox";
import { CurrentDiagram, TargetDiagram } from "@/components/Diagrams";
import { Frame } from "@/components/Frame";
import { TREATMENT_LABEL } from "@/components/ui";
import { applyHumanChoice, assess } from "@/lib/engine/assess";
import { KIND_LABEL } from "@/lib/engine/rules";
import type { OptionId } from "@/lib/engine/types";
import type { EvalReport } from "@/lib/evals/run";
import { assessInputFor, getScenario } from "@/lib/scenarios";
import baselineJson from "../../../data/evals/rules-only.json";
import modelJson from "../../../data/evals/model.json";

export const metadata: Metadata = {
  title: "Customer overview",
  description:
    "A route-by-route plan for moving a CloudFront-fronted storefront to Vercel: what moves, what is proxied, what stays.",
};

const baseline = baselineJson as unknown as EvalReport;
const modelReport = (modelJson as { scenarios?: unknown }).scenarios ? (modelJson as unknown as EvalReport) : null;

/**
 * The choices a person makes for the Acme example in section 2. The table, the counts and the vercel.json on
 * this page are generated from the real engine with these choices applied, so the page cannot drift from the tool.
 * If the engine's option menu changes and a choice no longer applies, the build fails instead of printing a
 * plan that no longer matches.
 */
const CHOICES: [rowId: string, option: OptionId][] = [
  ["b0", "move-to-repo-or-blob"],
  ["b2", "keep-in-aws"],
  ["b3", "keep-in-aws"],
  ["default", "move-app-to-vercel"],
];

const WHY: Record<string, string> = {
  b0: "CI already builds these files. They ship with the Vercel build and the bucket path retires.",
  b1: "The API stays in API Gateway for now. Vercel forwards to it and keeps the path and cache headers.",
  b2: "CloudFront checks the signed URLs against its key group. Moving would mean rebuilding signing, so the path stays on its own hostname.",
  b3: "An edge function limits it to office IPs, and its code is not in the configuration. It stays until the rule is recreated as a Vercel Firewall rule and tested.",
  default: "The storefront is the part the team wants on Vercel.",
};

async function example() {
  const s = getScenario("acme-retail");
  if (!s) throw new Error("The acme-retail example is missing.");
  let a = await assess({ ...assessInputFor(s), rulesOnlyReason: "Generated for the overview page." });
  for (const [rowId, option] of CHOICES) {
    a = applyHumanChoice(a, rowId, option);
    const v = a.verdicts.find((x) => x.rowId === rowId);
    if (!v || v.source !== "human" || v.option !== option) {
      throw new Error(`The overview example choice ${rowId} -> ${option} no longer applies to the engine's menu.`);
    }
  }
  if (a.plan.counts.decide !== 0 || a.invariants.some((i) => !i.ok)) {
    throw new Error("The overview example is not a clean, decision-complete plan.");
  }
  return a;
}

const SECTIONS = [
  ["problem", "Problem"],
  ["architecture", "Current and target architecture"],
  ["choices", "Vercel choices and trade-offs"],
  ["demo", "Demo and repository"],
  ["rollout", "Rollout plan"],
  ["success", "Success measures"],
  ["limits", "Limitations and risks"],
  ["validation", "Dev tooling and how the AI was validated"],
] as const;

export default async function OverviewPage() {
  const a = await example();
  const repo = process.env.NEXT_PUBLIC_REPO_URL;
  const originOf = (id: string) => a.dist.origins.find((o) => o.id === id);
  const stays = a.plan.stays;

  return (
    <Frame current="overview">
      <article className="doc wide">
        <h1>Moving a CloudFront-fronted storefront to Vercel</h1>
        <p className="lede">
          A route-by-route plan for Acme Retail, a synthetic customer: what moves to Vercel, what Vercel proxies back to
          AWS, and what stays where it is.
        </p>
        <nav className="toc no-print" aria-label="On this page">
          <ol>
            {SECTIONS.map(([id, title]) => (
              <li key={id}>
                <a href={`#${id}`}>{title}</a>
              </li>
            ))}
          </ol>
        </nav>

        <section id="problem" aria-labelledby="h-problem">
          <h2 id="h-problem">1. Problem</h2>
          <p>
            Acme Retail serves its storefront through one CloudFront distribution with five behaviors. The web tier
            runs on ECS behind a load balancer. Orders and inventory sit behind API Gateway. Static assets and invoice
            downloads live in two S3 buckets that only CloudFront can read. The team wants the storefront on Vercel for
            preview deployments and a faster release loop, but not everything can move at once, and some of it should not
            move: signed invoice URLs are validated by CloudFront, and the admin path is gated by an edge function.
          </p>
          <p>
            Serving pages from Vercel is the easy part. The hard part is deciding, path by path, whether each one moves,
            is proxied back to AWS, or stays, and knowing what breaks if that call is wrong. Today the call is made by
            reading distribution JSON next to a runbook, and the failures are quiet: signed URLs stop validating, an access
            gate disappears with its edge function, or a bucket policy that admits only one distribution rejects the new
            origin.
          </p>
          <dl className="kv">
            <dt>Customer</dt>
            <dd>Acme Retail, a synthetic example. The configuration is invented and uses a placeholder account id.</dd>
            <dt>Vercel&apos;s role</dt>
            <dd>
              Replace the web tier and the CDN in front of it. Connect to everything that stays in AWS, through rewrites
              and a shared-secret header. Nothing in the data layer moves.
            </dd>
            <dt>Stays outside Vercel</dt>
            <dd>
              The AWS account and its data: S3 buckets, API Gateway, the load balancer and what runs behind it.
              CloudFront for the two hostnames that stay. DNS and the certificates for those hostnames. The model
              providers, which are reached through AI Gateway.
            </dd>
          </dl>
        </section>

        <section id="architecture" aria-labelledby="h-architecture">
          <h2 id="h-architecture">2. Current and target architecture</h2>
          <h3>Today</h3>
          <CurrentDiagram />
          <h3>After the move</h3>
          <TargetDiagram />
          <p>
            This target is one outcome for the example, not the only defensible one. The tool proposes a treatment for
            each path and a person decides the ones it cannot settle safely. Here is what the engine produces once those
            decisions are made: {a.plan.counts.moves} paths move, {a.plan.counts.proxied} is proxied and{" "}
            {a.plan.counts.stays} stay.
          </p>
          <table className="stack plan-table">
            <thead>
              <tr>
                <th>Path</th>
                <th>Today</th>
                <th>After the move</th>
                <th>Why</th>
              </tr>
            </thead>
            <tbody>
              {a.rows.map((r) => {
                const v = a.verdicts.find((x) => x.rowId === r.id);
                const st = stays.find((s) => s.rowId === r.id);
                return (
                  <tr key={r.id}>
                    <td data-label="Path">
                      <code>{r.pattern}</code>
                    </td>
                    <td data-label="Today">
                      {KIND_LABEL[r.originKind]}
                      <span className="hint" style={{ display: "block" }}>
                        {originOf(r.originId)?.domain}
                      </span>
                    </td>
                    <td data-label="After the move">
                      {v ? TREATMENT_LABEL[v.treatment] : ""}
                      {st?.hostname ? (
                        <span className="hint" style={{ display: "block" }}>
                          on <code>{st.hostname}</code>
                        </span>
                      ) : null}
                    </td>
                    <td data-label="Why">{WHY[r.id]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <p>
            The tool generated this <code>vercel.json</code> from those decisions. It has not been deployed. The
            rewrite sends <code>/api/*</code> to API Gateway, and the two redirects send visitors to the hostnames that
            stay on CloudFront. The other tabs in the tool cover the firewall rule for <code>/admin/*</code>, cache
            settings, to-dos and the rollout steps.
          </p>
          <CodeBox text={a.plan.vercelJsonText} label="Generated vercel.json" />
        </section>

        <section id="choices" aria-labelledby="h-choices">
          <h2 id="h-choices">3. Vercel choices and trade-offs</h2>
          <table className="stack">
            <thead>
              <tr>
                <th>Primitive</th>
                <th>What it does here</th>
                <th>Trade-off</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td data-label="Primitive">
                  <strong>Next.js on Vercel Functions</strong>
                </td>
                <td data-label="What it does here">
                  The app and its three API routes. The first screen is prerendered from the rules alone, so it opens
                  with a real result and needs no credentials.
                </td>
                <td data-label="Trade-off">
                  Cache Components decides what prerenders. The GET routes read request headers on purpose so they always
                  run at request time.
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>AI SDK</strong>
                </td>
                <td data-label="What it does here">
                  Asks the model for a treatment per ambiguous path and returns typed JSON that is validated before it is
                  used.
                </td>
                <td data-label="Trade-off">
                  The SDK moves between major versions. The code is pinned to one and tested with a mock model, so an
                  upgrade shows up as a failing test.
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>AI Gateway</strong>
                </td>
                <td data-label="What it does here">
                  One route to the model, with a fallback model, spend tags, and no provider key in the repository. On
                  Vercel it authenticates with the project&apos;s OIDC token.
                </td>
                <td data-label="Trade-off">
                  One more hop and one more dependency. If the Gateway is unreachable the tool says so and falls back to
                  the rules instead of failing.
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>Vercel OIDC to AWS</strong>
                </td>
                <td data-label="What it does here">
                  Reads a sandbox distribution with short-lived credentials from a read-only role (it can describe a
                  distribution and a cache policy, nothing else). No AWS keys exist anywhere.
                </td>
                <td data-label="Trade-off">
                  The role&apos;s trust policy must be scoped to this project and environment. A loose one is the main way
                  this goes wrong.
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>Vercel Firewall</strong>
                </td>
                <td data-label="What it does here">A rate limit on the assessment endpoint, set in the dashboard, protects the model budget.</td>
                <td data-label="Trade-off">It counts requests, not cost. A Gateway budget on the project or team is the second guard, and it is a soft cap.</td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>Rewrites in vercel.json</strong>
                </td>
                <td data-label="What it does here">What the tool generates: how Vercel&apos;s CDN sits in front of an AWS origin for proxied paths.</td>
                <td data-label="Trade-off">
                  Two CDNs in the request path, so caching and invalidation happen twice. Origin cache headers are honored
                  by default for projects created on or after 2026-04-06 (checked 2026-12-10).
                </td>
              </tr>
            </tbody>
          </table>
          <h3>Considered and not used</h3>
          <ul>
            <li>
              <strong>Workflows.</strong> One assessment finishes inside a single request, so durable steps would add
              moving parts without adding safety. They would earn their place if the tool assessed a whole AWS account,
              with one step per distribution and a retry per step.
            </li>
            <li>
              <strong>Storage of any kind.</strong> The tool keeps nothing. Each request carries what the next one needs,
              and the server re-validates it, so there is no stored data to secure or expire.
            </li>
          </ul>
        </section>

        <section id="demo" aria-labelledby="h-demo">
          <h2 id="h-demo">4. Demo and repository</h2>
          <dl className="kv">
            <dt>Demo</dt>
            <dd>This site. The Assess page is the tool.</dd>
            <dt>Repository</dt>
            <dd>
              {repo ? <a href={repo}>{repo}</a> : <span className="fill">Add the public GitHub URL</span>}
            </dd>
            <dt>Sign-in</dt>
            <dd>None. The examples are synthetic, so there are no test credentials to share.</dd>
          </dl>
          <h3>Five minutes with it</h3>
          <ol>
            <li>
              Open Assess. The first view is computed from the rules alone. The example list holds three Northwind
              storefronts: tier 1 is configuration only, tier 2 adds CloudFront Functions, and tier 3 adds origin
              failover, Origin Shield, signed downloads and a Lambda@Edge check, which a rewrite cannot carry over.
            </li>
            <li>
              Press Run assessment. The model reads the context note and settles paths the rules left open. If this
              deployment has no AI Gateway access the page says so and stays rules-only.
            </li>
            <li>
              Turn on &ldquo;Origins must not be reachable from the public internet&rdquo;. The rows that depended on a
              public origin slide to &ldquo;Needs a decision&rdquo;.
            </li>
            <li>
              Type a constraint in your own words, such as &ldquo;our load balancer must stay private&rdquo;. It is
              mapped onto a known constraint or reported as not understood. It never changes anything silently.
            </li>
            <li>
              On a &ldquo;Needs a decision&rdquo; row, choose an option. The <code>vercel.json</code>, firewall rules and
              rollout steps update.
            </li>
            <li>
              Open the hostile example, which contains instructions planted in the configuration, and check that they
              change nothing.
            </li>
            <li>
              Paste your own <code>aws cloudfront get-distribution-config</code> output. Nothing is stored. If Live AWS is
              enabled, pick a distribution from the sandbox account instead.
            </li>
          </ol>
        </section>

        <section id="rollout" aria-labelledby="h-rollout">
          <h2 id="h-rollout">5. Rollout plan</h2>
          <p>
            The tool writes the detailed steps for a given distribution in its Rollout tab. The pattern is the same each
            time, and every step can be reversed.
          </p>
          <ol>
            <li>
              <strong>Decide.</strong> Settle every &ldquo;Needs a decision&rdquo; row with the owner of that path. The
              output is a plan with no open decisions.
            </li>
            <li>
              <strong>Build.</strong> Create the Vercel project with the moved paths only. Deploy to a preview URL and
              run the checks you already have against it.
            </li>
            <li>
              <strong>Proxy, quietly.</strong> Add the rewrites for proxied paths. Create the firewall rules in Log mode
              first and switch to Deny only when the logged traffic matches what you expect. Add the shared-secret header
              and make each origin accept only requests that carry it.
            </li>
            <li>
              <strong>Rehearse on a test hostname.</strong> Point a hostname such as <code>next.your-domain</code> at the
              project. Compare responses with production path by path: status codes, cache and cookie headers, and bodies
              for a sample of URLs. Test <code>/api</code> and <code>/api/</code> as well as paths under it.
            </li>
            <li>
              <strong>Cut over in steps.</strong> Lower DNS TTLs ahead of time. Shift a small share of traffic with
              weighted DNS if your provider supports it, or cut over in a quiet window with the old record ready. Leave
              the CloudFront distribution untouched.
            </li>
            <li>
              <strong>Watch, then retire.</strong> Compare error rate, latency and cache hit ratio per path against the
              CloudFront baseline for several days. Retire only the origins the plan lists as unused. Keep CloudFront for
              the hostnames that stay.
            </li>
          </ol>
          <p>
            Rollback at any step is a DNS change back to CloudFront, because nothing was deleted along the way.
          </p>
        </section>

        <section id="success" aria-labelledby="h-success">
          <h2 id="h-success">6. Success measures</h2>
          <p>
            Thresholds are set with the customer from their own baseline. The targets below are stated relative to it
            rather than as invented numbers.
          </p>
          <table className="stack">
            <thead>
              <tr>
                <th>Measure</th>
                <th>Target</th>
                <th>How it is measured</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td data-label="Measure">Moved paths still reaching CloudFront</td>
                <td data-label="Target">Zero after cutover</td>
                <td data-label="How it is measured">CloudFront request logs filtered to the moved paths</td>
              </tr>
              <tr>
                <td data-label="Measure">Error rate per moved or proxied path</td>
                <td data-label="Target">No worse than the CloudFront baseline, for 4xx and 5xx separately</td>
                <td data-label="How it is measured">Vercel and CloudFront metrics over the same weekday and hours</td>
              </tr>
              <tr>
                <td data-label="Measure">Cache hit ratio on proxied, cacheable paths</td>
                <td data-label="Target">At or above baseline, per path</td>
                <td data-label="How it is measured">Vercel CDN analytics against CloudFront reports</td>
              </tr>
              <tr>
                <td data-label="Measure">Time to first byte, p75 per path</td>
                <td data-label="Target">No worse than baseline for the same regions</td>
                <td data-label="How it is measured">Synthetic checks and real-user data</td>
              </tr>
              <tr>
                <td data-label="Measure">Access control on kept paths</td>
                <td data-label="Target">A valid request succeeds and an invalid one is refused, before and after</td>
                <td data-label="How it is measured">One positive and one negative test per signed or gated path</td>
              </tr>
              <tr>
                <td data-label="Measure">Open decisions at cutover</td>
                <td data-label="Target">Zero</td>
                <td data-label="How it is measured">The tool&apos;s own &ldquo;Needs a decision&rdquo; count</td>
              </tr>
              <tr>
                <td data-label="Measure">Paths the tool settles without a person (this assessment)</td>
                <td data-label="Target">
                  More than the rules alone ({baseline.totals.rows - baseline.totals.overEscalated} of{" "}
                  {baseline.totals.rows} on the examples), with no unsafe verdicts
                </td>
                <td data-label="How it is measured">
                  The <Link href="/evals">Evals</Link> page{" "}
                  {modelReport ? "(model run recorded)" : "(model run not yet recorded)"}
                </td>
              </tr>
            </tbody>
          </table>
        </section>

        <section id="limits" aria-labelledby="h-limits">
          <h2 id="h-limits">7. Limitations and risks</h2>
          <h3>What the tool cannot see</h3>
          <ul>
            <li>
              It reads one distribution&apos;s configuration. It cannot see edge-function code, what the origin
              application does, traffic volume, DNS or certificates. So it cannot size cost, and it cannot prove that an
              origin will accept Vercel&apos;s traffic.
            </li>
            <li>
              Path patterns are translated for <code>*</code>, <code>/prefix/*</code> and exact paths. Anything else
              becomes a to-do. CloudFront&apos;s <code>/api/*</code> does not match <code>/api</code>, and Vercel&apos;s{" "}
              <code>/api/:path*</code> may, so test both after deploying.
            </li>
          </ul>
          <h3>Where the AI can be wrong</h3>
          <ul>
            <li>
              To move a path off the rules&apos; default the model must quote the context note, and the quote is checked
              word for word. That proves the model did not invent your words. It does not prove its inference is right,
              which is why a person confirms every decisive change.
            </li>
            <li>
              The answer keys were written alongside the rules, the examples are synthetic, and the set is small. The
              scores are a regression check, not a measure of accuracy on real estates.{" "}
              {modelReport
                ? "A model run is recorded on the Evals page."
                : "The model has not been scored yet, so no accuracy claim is made for it."}
            </li>
          </ul>
          <h3>Platform</h3>
          <ul>
            <li>
              Proxying puts two CDNs in the path. Vercel&apos;s source IPs are dynamic by default, so an IP allowlist at
              the origin will not work. Use the shared-secret header. Whether Secure Compute applies to CDN rewrites was
              not verified, so the tool does not rely on it.
            </li>
            <li>
              Platform facts come from public documentation read on 2026-12-10. Each one carries its source and the date
              it was checked (open &ldquo;Facts, sources and options&rdquo; on any row), and they will drift.
            </li>
          </ul>
        </section>

        <section id="validation" aria-labelledby="h-validation">
          <h2 id="h-validation">8. Dev tooling and how the AI was validated</h2>
          <h3>How it was built</h3>
          <p>
            <span className="fill" data-todo="author">
              Draft for the author to edit so it states exactly what you did: Claude (Anthropic) was used as a coding
              assistant to draft most of the code, tests and documents in a sandbox that could not deploy or reach AI
              Gateway. The commits are authored as Claude. Add what you reviewed, changed, deployed and ran yourself.
            </span>
          </p>
          <p>
            Tooling: Next.js 16, the AI SDK, TypeScript, ESLint and Vitest. <code>npm test</code> runs the unit tests
            with mock models, <code>npm run evals</code> scores the examples, and <code>npm run typecheck</code> and{" "}
            <code>npm run lint</code> gate the rest.
          </p>
          <h3>How the AI behavior was checked</h3>
          <ol>
            <li>
              <strong>The model cannot act.</strong> It returns picks. Code builds every file, and a person confirms
              anything the rules did not settle.
            </li>
            <li>
              <strong>Typed output.</strong> Every pick is parsed against a schema before it is looked at.
            </li>
            <li>
              <strong>Grounding.</strong> A pick that differs from the rules&apos; default must quote the context note, and
              the quote must appear in the note. Choosing &ldquo;needs a decision&rdquo; is always allowed.
            </li>
            <li>
              <strong>Allowed sets.</strong> Each path lists which treatments an automatic pick may choose. A pick outside
              the list is rejected, so, for example, a model can never move a signed-URL path on its own.
            </li>
            <li>
              <strong>Sourced claims only.</strong> Platform facts come from a dated list. An id that is not on the list
              is rejected.
            </li>
            <li>
              <strong>One repair, then the rules.</strong> A rejected answer gets one correction attempt. After that the
              path uses the rules&apos; default and is labeled &ldquo;Rules (model answer rejected)&rdquo;.
            </li>
            <li>
              <strong>Outages are not errors.</strong> If the Gateway is down or rate limited, the page shows a banner and
              the rules-only result.
            </li>
            <li>
              <strong>Hostile input.</strong> Strings from the configuration are cleaned and passed as data inside a
              fenced block. The distribution comment is never sent. A hostile example sits in the eval set and in the
              tests, along with a mock model that tries to invent quotes and pick disallowed treatments.
            </li>
            <li>
              <strong>Checks on the output.</strong> Up to ten checks run on every result, including after a person
              changes a verdict: coverage, allowed treatments, grounding, sourced claims, constraints, cache settings,
              origins, the vercel.json schema, secrets, and, when there is an earlier run, that only the rows a change
              should touch were touched.
            </li>
            <li>
              <strong>Evals.</strong> The <Link href="/evals">Evals</Link> page scores the rules alone and, once recorded, the
              rules with the model against answer keys: {baseline.totals.rows} paths across{" "}
              {baseline.scenarios.length} examples and {baseline.totals.curveballs} added constraints.
            </li>
          </ol>
        </section>
      </article>
    </Frame>
  );
}
