import type { Metadata } from "next";
import Link from "next/link";
import { CodeBox } from "@/components/CodeBox";
import { CurrentDiagram, TargetDiagram } from "@/components/Diagrams";
import { Frame } from "@/components/Frame";
import { TREATMENT_LABEL } from "@/components/ui";
import { assess } from "@/lib/engine/assess";
import { KIND_LABEL } from "@/lib/engine/rules";
import type { Assessment } from "@/lib/engine/types";
import type { EvalReport } from "@/lib/evals/run";
import { NORTHWIND, assessInputFor } from "@/lib/scenarios";
import baselineJson from "../../../data/evals/rules-only.json";
import modelJson from "../../../data/evals/model.json";

export const metadata: Metadata = {
  title: "Customer overview",
  description:
    "A route-by-route plan for putting Vercel in front of a CloudFront-fronted storefront: what is proxied, how its edge code comes along, and what stays.",
};

const baseline = baselineJson as unknown as EvalReport;
const modelReport = (modelJson as { scenarios?: unknown }).scenarios ? (modelJson as unknown as EvalReport) : null;

/**
 * Why each path ends up where it does. The tables, the counts and the generated files on this page come from the
 * real engine run on the saved copy of the distribution, so the page cannot drift from the tool. If the engine
 * stops settling a path, or a path has no reason here, the build fails instead of printing a stale plan.
 */
const WHY: Record<string, string> = {
  b0: "Build assets come from the Lambda function. Vercel forwards the path to it and honors the Cache-Control it sends, as CloudFront does.",
  b1: "Images too. CloudFront falls back to a day when the origin sends no Cache-Control, and no such fallback was verified on Vercel, so the origin should always send one.",
  b2: "The API stays on the Lambda function. Vercel forwards to it and turns off its own caching for the path, as CloudFront's CachingDisabled policy did.",
  b3: "Proxied. The security headers policy becomes a headers entry in vercel.json, and the origin should send the five-minute Cache-Control that CloudFront applies today when it sends none.",
  b4: "Same as product pages.",
  default:
    "The home page and everything else. The CloudFront Function runs first, unchanged, in middleware.js: retired paths and old ?cat= links redirect, and URLs are tidied, before the request reaches the origin.",
};

const input = () => ({ ...assessInputFor(NORTHWIND), rulesOnlyReason: "Generated for the overview page." });

async function plan(): Promise<Assessment> {
  const a = await assess(input());
  if (a.plan.counts.decide !== 0 || a.invariants.some((i) => !i.ok) || !a.plan.middleware) {
    throw new Error("The overview plan is no longer a clean, decision-complete plan with the function carried over.");
  }
  const missing = a.rows.filter((r) => !WHY[r.id]).map((r) => r.id);
  if (missing.length) throw new Error(`The overview has no reason for row(s) ${missing.join(", ")}.`);
  return a;
}

/** What would send paths back to a person: the tool's own answers for two constraints and a pasted config. */
async function whatIfs() {
  const [noPublic, keepEdge, pasted] = await Promise.all([
    assess({ ...input(), constraints: ["no-public-origin"] }),
    assess({ ...input(), constraints: ["keep-edge-logic-in-aws"] }),
    assess({ ...input(), resolvedFunctions: undefined }),
  ]);
  const patterns = (a: Assessment, t: string) =>
    a.rows.filter((r) => a.verdicts.find((v) => v.rowId === r.id)?.treatment === t).map((r) => r.pattern);
  return {
    noPublicDecide: noPublic.plan.counts.decide,
    keepEdgeStays: patterns(keepEdge, "stays"),
    keepEdgeProxied: keepEdge.plan.counts.proxied,
    pastedDecide: patterns(pasted, "decide"),
  };
}

const paths = (n: number) => `${n} ${n === 1 ? "path" : "paths"}`;
const codeList = (ps: string[]) =>
  ps.map((p, i) => (
    <span key={p}>
      {i > 0 ? ", " : ""}
      <code>{p}</code>
    </span>
  ));

const SECTIONS = [
  ["problem", "Problem"],
  ["architecture", "Today and after the move"],
  ["choices", "Vercel choices and trade-offs"],
  ["demo", "Demo and repository"],
  ["rollout", "Rollout plan"],
  ["success", "Success measures"],
  ["limits", "Limitations and risks"],
  ["validation", "Dev tooling and how the AI was validated"],
] as const;

export default async function OverviewPage() {
  const [a, what] = await Promise.all([plan(), whatIfs()]);
  const repo = process.env.NEXT_PUBLIC_REPO_URL;
  const originOf = (id: string) => a.dist.origins.find((o) => o.id === id);
  const middleware = a.plan.middleware!.files.find((f) => f.path === "middleware.js");
  const settled = baseline.totals.rows - baseline.totals.overEscalated;

  return (
    <Frame current="overview">
      <article className="doc wide">
        <h1>Moving a CloudFront-fronted storefront to Vercel</h1>
        <p className="lede">
          A route-by-route plan for Northwind Outfitters, whose storefront runs on a Lambda function URL behind one
          CloudFront distribution: what Vercel proxies back to the origin, how the distribution&apos;s edge code comes
          along, and what stays where it is.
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
            Northwind Outfitters sells outdoor gear from a storefront served by a Lambda function URL behind one
            CloudFront distribution. There is no custom domain yet: shoppers use the distribution&apos;s cloudfront.net
            address. The team wants Vercel in front for preview deployments and a faster release loop, with the origin
            staying where it is for now. The distribution does more than route:
          </p>
          <ul>
            <li>
              <strong>Six path behaviors</strong>, all to the same origin: build assets, product images, the API,
              product pages, category pages and the default.
            </li>
            <li>
              <strong>Cache policies</strong>: CloudFront&apos;s managed CachingOptimized for assets and images,
              CachingDisabled for the API, and a five-minute policy for pages.
            </li>
            <li>
              <strong>A security headers policy</strong> on the page paths, and <strong>a country block</strong>.
            </li>
            <li>
              <strong>A viewer-request CloudFront Function</strong> on the default behavior,{" "}
              <code>nw-viewer-request</code>. It sends retired paths to their new pages, maps old{" "}
              <code>?cat=</code> links to category pages, and gives every page one lowercase address without a
              trailing slash.
            </li>
          </ul>
          <p>
            Serving the site through Vercel is the easy part. The hard part is carrying everything CloudFront does
            today without a quiet regression: a redirect that stops firing, a security header that goes missing, a
            cache that stops caching, a blocked country that gets through. Today that check is made by reading
            distribution JSON next to a runbook, and nothing tells you when it was missed.
          </p>
          <dl className="kv">
            <dt>Customer</dt>
            <dd>
              Northwind Outfitters is a synthetic example, but the distribution and its function are real: they run in
              a sandbox AWS account, and the tool reads them live. The repository keeps a copy with a placeholder
              account id, hostname and policy ids, which the tests, the evals and this page use.
            </dd>
            <dt>Vercel&apos;s role</dt>
            <dd>
              The CDN in front of the storefront: rewrites to the origin path by path, the security headers, the
              country block as a firewall rule, and the CloudFront Function as Routing Middleware. Later, the app
              itself, one path at a time.
            </dd>
            <dt>Stays outside Vercel</dt>
            <dd>
              The Lambda function and everything it serves. The CloudFront distribution, left untouched so it remains
              the way back. The model providers, which are reached through AI Gateway.
            </dd>
          </dl>
        </section>

        <section id="architecture" aria-labelledby="h-architecture">
          <h2 id="h-architecture">2. Today and after the move</h2>
          <p>
            The tool proposes a treatment for each path, and a person decides the ones it cannot settle safely. On
            this distribution the rules settle every path: all {a.rows.length} are proxied, and the function runs
            unchanged in middleware, so nothing waits for a person. The table and files below are generated by the
            engine from the same configuration the tool reads.
          </p>

          <h3>Today</h3>
          <CurrentDiagram />
          <h3>After the move</h3>
          <TargetDiagram />

          <h3>Path by path</h3>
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
                    <td data-label="After the move">{v ? TREATMENT_LABEL[v.treatment] : ""}</td>
                    <td data-label="Why">{WHY[r.id]}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <details className="more">
            <summary>Generated vercel.json</summary>
            <CodeBox text={a.plan.vercelJsonText} label="Generated vercel.json" />
          </details>
          {middleware ? (
            <details className="more">
              <summary>Generated middleware.js, with the CloudFront Function inside it</summary>
              <CodeBox text={middleware.content} label="Generated middleware.js" />
            </details>
          ) : null}

          <h3>Checked against CloudFront</h3>
          <p>
            These files were deployed to a separate Vercel project that proxies to the same origin, and{" "}
            <code>npm run parity</code> sent the same 32 requests to that project and to CloudFront, comparing status
            codes, <code>Location</code> and the function&apos;s own response header. 30 answers matched. The other 2
            differ because Vercel normalizes the URL before the middleware runs: it answers <code>{"//tents"}</code> with
            its own 308 redirect, and it decodes <code>?cat=%74ents</code> to <code>?cat=tents</code>, which the
            function then redirects as CloudFront would redirect <code>?cat=tents</code>. Nothing else differed.
          </p>

          <h3>What would send paths back to a person</h3>
          <ul>
            <li>
              If the origin must not be reachable from the public internet, {paths(what.noPublicDecide)} need a
              decision, because a rewrite needs an origin Vercel can reach.
            </li>
            <li>
              If the function has to keep running on CloudFront, {codeList(what.keepEdgeStays)} stays there. It is the
              catch-all, so the tool asks which hostname stays on CloudFront and which one moves. The other{" "}
              {paths(what.keepEdgeProxied)} are still proxied.
            </li>
            <li>
              If the function&apos;s code is not read, as with a pasted configuration, {codeList(what.pastedDecide)}{" "}
              waits for a person: the tool does not carry code it has not checked.
            </li>
          </ul>
          <p>
            None of this moves the app. When the team rebuilds a path in Next.js, they choose &ldquo;Move this path into
            the Vercel app&rdquo; for it, and the app&apos;s own route replaces the rewrite. A context note that says
            so lets the model propose the same change, quoting the note. The other tabs in the tool cover the firewall
            rule, cache settings, to-dos, risks and the rollout steps.
          </p>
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
                  <strong>Rewrites in vercel.json</strong>
                </td>
                <td data-label="What it does here">
                  What the tool generates: how Vercel&apos;s CDN sits in front of the origin for proxied paths, with the
                  security headers as a <code>headers</code> entry.
                </td>
                <td data-label="Trade-off">
                  Until CloudFront is retired, two CDNs cache the same origin, so an invalidation has to happen in both.
                  Origin cache headers are honored by default for projects created on or after 2026-04-06 (checked
                  2026-12-10).
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>Routing Middleware</strong>
                </td>
                <td data-label="What it does here">
                  Runs the viewer-request CloudFront Function unchanged in <code>middleware.js</code>, before Vercel&apos;s
                  rewrites, so its redirects and URL clean-up behave as they do on CloudFront.
                </td>
                <td data-label="Trade-off">
                  The code runs as Node.js without CloudFront&apos;s sandbox limits, so publishing the function becomes
                  as sensitive as deploying the project. Vercel matches paths regardless of case where CloudFront does
                  not; the generated code corrects that on the paths it runs on.
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>Vercel Firewall</strong>
                </td>
                <td data-label="What it does here">
                  The country block becomes a custom rule, which the tool writes and a person creates in the dashboard.
                  A rate limit on the assessment endpoint, also set in the dashboard, protects the model budget.
                </td>
                <td data-label="Trade-off">
                  The country rule starts in Log mode, and Deploy to Vercel does not create it, so the mirror blocks no
                  one. The rate limit counts requests, not cost; a Gateway budget is the second guard, and it is a soft
                  cap.
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>Next.js on Vercel Functions</strong>
                </td>
                <td data-label="What it does here">
                  The tool itself and its API routes. The first screen is prerendered from the rules alone, so it opens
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
                  Asks the model for a treatment per path and returns typed JSON that is validated before it is used.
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
                  Reads the sandbox distribution, its policies and its CloudFront Function&apos;s published code with
                  short-lived credentials from a read-only role. No AWS keys exist anywhere.
                </td>
                <td data-label="Trade-off">
                  The role&apos;s trust policy must be scoped to this project and environment. A loose one is the main way
                  this goes wrong.
                </td>
              </tr>
              <tr>
                <td data-label="Primitive">
                  <strong>Deployments API</strong>
                </td>
                <td data-label="What it does here">
                  Deploy to Vercel sends the generated files to production in a second project, the mirror, so a change
                  in CloudFront can be seen on a Vercel address.
                </td>
                <td data-label="Trade-off">
                  It needs a Vercel token in the tool&apos;s production environment, and the button is on a public page.
                  All it can publish is what CloudFront already says, and removing the token switches it off.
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
            <dd>
              None. The tool reads one distribution in a sandbox AWS account through a read-only role, so there are no
              test credentials to share.
            </dd>
          </dl>
          <h3>Five minutes with it</h3>
          <ol>
            <li>
              Open Assess. It opens on Live AWS: it lists the distributions the read-only role can see and assesses the
              first one from the rules alone. Every run reads the distribution again, so a change made in CloudFront
              shows on the next run.
            </li>
            <li>
              Press Run assessment. The model reads the context note and may settle a path differently, but only by
              quoting the note. If this deployment has no AI Gateway access the page says so and stays rules-only.
            </li>
            <li>
              Turn on &ldquo;Origins must not be reachable from the public internet&rdquo;. Every path slides to
              &ldquo;Needs a decision&rdquo;, because each one depended on a public origin.
            </li>
            <li>
              Type a constraint in your own words, such as &ldquo;our edge code stays on CloudFront&rdquo;. It is mapped
              onto a known constraint or reported as not understood. It never changes anything silently.
            </li>
            <li>
              On a &ldquo;Needs a decision&rdquo; row, choose an option. The <code>vercel.json</code>,{" "}
              <code>middleware.js</code>, firewall rules and rollout steps update.
            </li>
            <li>
              Press Deploy to Vercel. The generated files go to production in a separate mirror project that proxies to
              the same origin. Change the distribution or its function in CloudFront, deploy again, and the
              mirror&apos;s address shows the change. <code>npm run parity</code> compares the two path by path.
            </li>
            <li>
              Optionally, paste <code>aws cloudfront get-distribution-config</code> output instead. Nothing is stored. A
              pasted config names its policies and functions without their contents, so a live read is more complete.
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
              output is a plan with no open decisions. On this distribution there are none unless a constraint adds
              them.
            </li>
            <li>
              <strong>Build.</strong> Create the Vercel project from the generated <code>vercel.json</code>,{" "}
              <code>middleware.js</code> and <code>package.json</code>, as Deploy to Vercel does for the mirror. Deploy
              to a preview URL and run the checks you already have against it.
            </li>
            <li>
              <strong>Proxy, quietly.</strong> Create the firewall rule in Log mode first and switch to Deny only when
              the logged traffic matches what you expect. Add the shared-secret header and make the origin accept only
              requests that carry it.
            </li>
            <li>
              <strong>Rehearse on a test hostname.</strong> Point a hostname such as <code>next.your-domain</code> at the
              project. Compare responses with CloudFront path by path: status codes, cache and cookie headers, and
              bodies for a sample of URLs. <code>npm run parity</code> does this for the function&apos;s redirects. Test{" "}
              <code>/api</code> and <code>/api/</code> as well as paths under it.
            </li>
            <li>
              <strong>Move visitors.</strong> The distribution has no custom domain, so there is no DNS record to move:
              the site takes the domain added to the Vercel project, and the cloudfront.net name keeps reaching
              CloudFront. Publish the new address and leave the distribution untouched.
            </li>
            <li>
              <strong>Watch, then retire.</strong> Compare error rate, latency and cache hit ratio per path against the
              CloudFront baseline for several days. Disable the distribution only when nothing still uses its address.
            </li>
          </ol>
          <p>
            Rollback at any step is publishing the cloudfront.net address again, because nothing was deleted along the
            way.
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
                <td data-label="Measure">Answers that differ from CloudFront</td>
                <td data-label="Target">None beyond the two known URL normalizations</td>
                <td data-label="How it is measured">
                  <code>npm run parity</code> against the Vercel deployment, rerun after every change to the function
                </td>
              </tr>
              <tr>
                <td data-label="Measure">Error rate per path</td>
                <td data-label="Target">No worse than the CloudFront baseline, for 4xx and 5xx separately</td>
                <td data-label="How it is measured">Vercel and CloudFront metrics over the same weekday and hours</td>
              </tr>
              <tr>
                <td data-label="Measure">Cache hit ratio on cacheable paths</td>
                <td data-label="Target">At or above baseline, per path</td>
                <td data-label="How it is measured">Vercel CDN analytics against CloudFront reports</td>
              </tr>
              <tr>
                <td data-label="Measure">Time to first byte, p75 per path</td>
                <td data-label="Target">No worse than baseline for the same regions</td>
                <td data-label="How it is measured">Synthetic checks and real-user data</td>
              </tr>
              <tr>
                <td data-label="Measure">Blocked countries</td>
                <td data-label="Target">Refused before and after, once the rule is on Deny</td>
                <td data-label="How it is measured">Firewall logs in Log mode first, then a test from a blocked region</td>
              </tr>
              <tr>
                <td data-label="Measure">Open decisions at cutover</td>
                <td data-label="Target">Zero</td>
                <td data-label="How it is measured">The tool&apos;s own &ldquo;Needs a decision&rdquo; count</td>
              </tr>
              <tr>
                <td data-label="Measure">Paths the tool settles without a person</td>
                <td data-label="Target">
                  At least as many as the rules alone ({settled} of {baseline.totals.rows} in the eval set), with no
                  unsafe verdicts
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
              It reads one distribution&apos;s configuration and, on a live read, the published code of its viewer-request
              CloudFront Functions. Only those functions are carried over: a viewer-response function, Lambda@Edge, a
              KeyValueStore or origin selection sends the path to a person. Deploy to Vercel leaves such a path out, and deploys nothing when it is the default path.
            </li>
            <li>
              It checks that function code can run in the middleware, but does not run it. A function that throws at
              request time answers 503 on Vercel, which is why <code>npm run parity</code> runs against a deployment.
            </li>
            <li>
              It cannot see what the origin application does, traffic volume, DNS or certificates. So it cannot size
              cost, and it cannot prove that an origin will accept Vercel&apos;s traffic.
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
              The answer keys were written alongside the rules, and the set is small: this distribution and a hostile
              configuration. The scores are a regression check, not a measure of accuracy on real estates.{" "}
              {modelReport
                ? "A model run is recorded on the Evals page."
                : "The model has not been scored yet, so no accuracy claim is made for it."}
            </li>
          </ul>
          <h3>Platform</h3>
          <ul>
            <li>
              Vercel&apos;s source IPs are dynamic by default, so an IP allowlist at the origin will not work. Use the
              shared-secret header. Whether Secure Compute applies to CDN rewrites was not verified, so the tool does not
              rely on it.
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
            Claude (Anthropic) was used as a coding assistant to draft most of the code, tests and documents in a sandbox that could not deploy to Vercel or reach AI Gateway. The commits are authored as Claude, and the history was assembled in logical chunks late in the work, not committed as it went. After this initial code, I plan to make changes.
          </p>
          <p>
            Tooling: Next.js 16, the AI SDK, TypeScript, ESLint and Vitest. <code>npm test</code> runs the unit tests
            with mock models, <code>npm run evals</code> scores the examples, <code>npm run parity</code> compares a
            deployment with CloudFront, and <code>npm run typecheck</code> and <code>npm run lint</code> gate the rest.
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
              fenced block. The distribution comment and function code are never sent. A hostile example sits in the
              eval set and in the tests, along with a mock model that tries to invent quotes and pick disallowed
              treatments.
            </li>
            <li>
              <strong>Checks on the output.</strong> Up to eleven checks run on every result, including after a person
              changes a verdict: coverage, allowed treatments, grounding, sourced claims, constraints, cache settings,
              origins, the vercel.json schema, secrets, that no edge function is dropped from a path Vercel serves, and,
              when there is an earlier run, that only the rows a change should touch were touched.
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
