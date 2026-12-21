# Decisions

Each entry says what was chosen, why, and what it costs. They are written to be argued with. Where something rests on a fact about Vercel or AWS, the fact is in `src/lib/vercel/capabilities.ts` with its source and the date it was read.

## Scope

### Vercel replaces the web tier and the CDN, and connects to what stays in AWS

The customer's front door moves: the web application and the CDN in front of it. Their data, queues and internal services stay where they are, so Vercel has to reach them. That is "replace" for the front door and "connect" for everything behind it. It is not "augment", which would leave CloudFront in place and add Vercel features beside it. That is a different project.

Cost: "replace" is a larger claim than a pilot should make. The rollout plan therefore stays incremental and reversible: a preview, a rehearsal on a test hostname, a cutover in steps, and CloudFront left untouched until the end, so that rollback is a DNS change. Paths that have not moved yet are served by rewrites to their AWS origins.

### The tool proposes; it does not decide, and it never applies anything

Some rows can be decided from the configuration alone. Others depend on things only the customer knows, such as whether an origin is allowed to be public. The tool decides what it can, says "decide" where it cannot, and lists the options with a suggestion. Nothing is applied to Vercel or AWS. The output is text for a person to review.

Cost: the user still does the migration. The value is a defensible first answer for every path, in minutes, with the reasoning shown.

## How the assessment works

### Rules narrow, the model picks, a human confirms, code builds

A routing mistake in a migration can drop access control or signed content. A model alone should not be trusted with that, and rules alone cannot use what the customer wrote in a note. So the rules compute the facts and the set of treatments that are allowed for each row, the model picks within that set, a person can override anything, and ordinary code writes the files.

Cost: more machinery than a prompt. The benefit is that most failures are caught by code before anyone reads them.

### `decide` is always allowed

If the model is unsure, or the facts are ambiguous, handing the row to a person is always a valid answer. Over-escalation costs a person a minute. A confident wrong answer costs a broken path. The rules-only baseline over-escalates 3 of 35 rows against the answer keys, and that is the cheaper error.

### `allowed` limits automatic picks; `options` is the human menu

A person may choose something the automatic path may not, such as moving S3 content into the repository after reading the trade-offs. Automation may not make that choice for them. Cost: two ideas to explain, "allowed" and "options".

### A non-default pick must quote the note

The model may choose a treatment other than the rules default only by copying a snippet of at least 12 characters from the user's note. That stops it inventing context and makes each deviation auditable.

What it does not prove: a quote shows the words are the user's. It does not show the model drew the right conclusion from them. That is why a person confirms, and why the evals check outcomes, not quotes. Cost: a correct inference from a paraphrase is rejected. After one repair attempt the row falls back to the rules default, which is the safe direction.

### A path with failover is never proxied without a person seeing it

A CloudFront origin group sends a path to a second origin when the first one answers with certain errors (for example 500, 502, 503 or 504). A rewrite in `vercel.json` has one destination, so proxying such a path would quietly drop the failover. The rules turn a failover row whose default would have been `proxied` into `decide`, suggest `keep-in-aws`, and leave `proxy-via-rewrite` on the menu for a person who accepts losing failover. The risk names both origins. The "no origin silently disappears" check covers the secondary origin too: it counts as kept only while its row stays or is undecided.

Cost: more decisions on an estate that uses origin groups, which is the honest count. The sentence "a Vercel rewrite has one destination" is not an entry in the capability matrix, so the check that rejects unknown ids does not cover it. It rests on the `vercel.json` schema, where a rewrite takes a single `destination` and has no fallback or shield property (read 2026-12-13 at https://openapi.vercel.sh/vercel.json, the rewrite item only).

### Origin Shield is a warning on proxied rows, not a verdict

Origin Shield makes cache misses pass through one AWS region before they reach the origin. A generated rewrite has no setting for it, so a proxied path can send more requests to the origin after the move. The tool adds this as a risk on the rows it proxies and leaves the verdict alone, because the effect depends on traffic that the configuration does not show. Cost: it is a warning, not a measurement. The same sourcing note applies as for failover.

### The only platform claims are the ones in the capability matrix

Every verdict, risk and plan step that relies on a fact about Vercel or AWS cites an id from one list. The checks reject ids that are not on it. That stops a model, or a later edit, from inventing a feature, and gives a reviewer one place to audit. Each entry has a source URL and the date it was read. One entry, Secure Compute for external rewrites, is marked not verified, and the tool does not rely on it.

Cost: the matrix goes stale. The dates are shown in the interface for that reason. Read it again before relying on it.

### Model access: the Gateway, plain ids, fallbacks

Models are named as `creator/model` strings and routed through AI Gateway. Swapping a model is an environment variable. Each call carries fallbacks and tags so spend can be filtered. The default pick model is `anthropic/claude-sonnet-5.5` and the default for classification and fallback is `anthropic/claude-haiku-5.5`; both ids were checked against Vercel's model pages on 2026-12-10. A refusal or an invalid answer from either is treated as a failed pick, and the row uses the rules default.

### Each run asks the model about changed rows only

When a constraint is toggled, only the rows whose analysis changed go back to the model. Earlier model picks for unchanged rows are reused, but only if the note and the configuration are unchanged, and only after the same validation a fresh pick gets. That keeps the diff small, which a reader can check, and keeps the cost per toggle low.

### The browser carries the state; nothing is stored

The browser sends back a snapshot of its previous result, and the server re-validates what it reuses. There is no database, no account and nothing to expire. A forged snapshot cannot sneak in a pick that would fail validation. Cost: a longer request body, capped at a fixed size.

## What the tool emits

### `vercel.json`, not `vercel.ts`

Vercel documents `vercel.ts` as programmatic configuration that runs at build time, and says to use only one configuration file per project. The tool's output is something a person reviews and commits into someone else's repository, so it is static, can be checked against a strict schema, and shows up in a diff. A customer who prefers `vercel.ts` can paste the three arrays into a `config` export; the docs describe migrating that way. The tool emits only `rewrites`, `redirects` and `headers`.

### The `routes` snippet is a reference, not part of the generated file

The origin secret header snippet needs a `routes` transform. The capability matrix says `routes` can sit beside rewrites, but the precedence between them was not verified, so the tool does not merge the snippet into the generated `vercel.json`. It appears under "Reference snippets" with a note to test the order. Cost: one manual step for the user.

### Path matching is not the same in the two systems

CloudFront's `/api/*` does not match `/api`. Vercel's `/api/:path*` likely matches `/api` as well. The tool says so as a to-do ("test both `/api` and `/api/`") rather than as a fact, because the Vercel side was not tested.

Case differs too. CloudFront's patterns are case-sensitive. Vercel matched `/IMG/x.png` and `/Img/x.png` to the `/img/:path*` rewrite on the deployed mirror, checked with `npm run parity` on 2026-12-19. The rewrite's literal `/img/` destination then sent them to the origin in lowercase, where CloudFront sent them, through the default behavior, unchanged. The generated middleware corrects this on the paths it runs a function on: when an earlier behavior matches once case is ignored, it sends the request to the origin CloudFront chose. Elsewhere the difference remains.

### A CloudFront Function runs unchanged as middleware; it is not translated

On a live read the tool fetches the published (LIVE) code of each viewer-request CloudFront Function and checks that it can run as it is. If it can, `middleware.js` runs that code unchanged inside an adapter. The adapter gives the function the event CloudFront would give it, with the raw path and query string, lowercase headers, cookies apart and the viewer's IP. It turns a returned response into a Vercel response, with the behavior's response headers policy added as CloudFront adds it. A returned request becomes `next()`, or a rewrite to the behavior's origin when the function changed the URI. The middleware holds the distribution's behaviors in CloudFront's order and runs a function only on paths whose first matching behavior has it, as CloudFront does. A path whose functions are all carried this way is judged by its origin, so it is normally proxied instead of waiting for a decision.

Why not translate the function into `vercel.json` rules or new middleware code, by hand-written rules or by the model: a translation can differ in exactly the edge cases such functions exist for. CloudFront's query string is raw, a repeated name keeps its first value, and patterns are case-sensitive. A translation would also have to be proven equivalent. Running the same code keeps the function the one source of truth: change it in CloudFront, publish, deploy again. The model never sees the code. The row's facts say only whether the code was read and whether it can run, in sentences the tool writes.

Why Routing Middleware and not Next.js `proxy.ts`: the mirror project has no framework, and Routing Middleware works in any project. `@vercel/functions` is pinned so a redeploy installs what was tested.

What it costs:
- The middleware runs on every request to the project and is billed as function usage.
- On Vercel the code runs as Node.js, without CloudFront's sandbox (about 1 ms of compute, 10 KB of code, no network access). Whoever can publish the function can change what the middleware does.
- Code that holds anything credential-shaped is set aside whole: it is not shown, carried or deployed.
- Vercel normalizes the URL before middleware runs. It answers `//path` with its own 308, resolves `..` segments, and decodes percent-encoded letters in the query string: `?cat=%74ents` reaches the function as `?cat=tents`, where CloudFront passes it raw.
- A viewer-response function, Lambda@Edge or KeyValueStore keeps its path a decision.

The tests compare the generated middleware with what CloudFront answered for 30 recorded paths, and `npm run parity` compares a real deployment with CloudFront. On the first deployment (2026-12-19), 30 of its 32 paths were answered the same; the other two were the slash and query normalizations above.

### A response headers policy becomes `headers` entries only on proxied paths

A CloudFront distribution holds only the id of a response headers policy, so the tool needs the policy's contents to translate it. When the contents are supplied (the saved Northwind examples carry them), a proxied row gets the policy's headers in the generated `headers`, merged by path and checked for valid names and values. Anything the tool cannot translate (cross-origin rules, removed headers, an XSS-protection setting, server timing, and headers that CloudFront sets only when the origin sent none) is reported as a to-do and not guessed. A path that moves into the Vercel app gets a to-do to set the same headers there, and a path waiting for a decision emits nothing yet. Headers that the catch-all entry already carries are left out of narrower entries, and the file notes that a catch-all entry matches every path.

Cost: a live read does not fetch the policy. That needs a third read-only AWS action, `cloudfront:GetResponseHeadersPolicy`, which the sandbox role does not have, so against a real distribution the headers are a to-do. Pasted JSON has the same limit.

## The demo estate

### One saved distribution stands in for the live one

The assessment, the tests and the evals have to run without AWS. `data/scenarios/northwind.json` is a copy of the distribution the tool was built against, which runs in the author's sandbox account: six behaviors on a Lambda function URL, a country block, cache and security headers policies, and a viewer-request CloudFront Function on the default behavior. It has the shape of `get-distribution-config` output plus the policies and function code a live read fetches, so the same code reads it as reads the live distribution. The account id, hostname and policy ids are placeholders.

Until 2026-12-20 the repository also had two larger tiers of the same storefront: CloudFront Functions and Lambda@Edge on the page paths, then failover to an S3 snapshot, Origin Shield, signed downloads and a WAF ACL, in front of an app on a VM. They described a setup that does not exist, so they were removed. Unit tests built from small configurations still cover the rules for everything they contained.

Cost: one distribution exercises few of the rules end to end. Failover, Origin Shield, signed content, Lambda@Edge and S3 origins appear only in unit tests and in the hostile configuration. The key was written after the rules, so its perfect score says the two agree, not that either is right.

## The interface

### The first screen is prerendered and rules-only

The Assess page opens with a bundled example, computed at build time from the rules alone. It loads instantly, costs nothing, and cannot fail at a visitor's first click. The model is an upgrade the page offers, and the page says "Rules only so far" until it has run. Cost: the first thing seen is not the AI. That is deliberate. The rules are the part that must always work.

### The worked example on the Customer overview is generated and guarded

The overview's example is produced by the real engine at build time, with the human choices written down in the page. The build fails if a choice is no longer on a row's menu, if a row is still undecided, or if any check fails. The write-up cannot drift away from the tool. Cost: changing the engine can break the build until the page is updated, which is the point.

### Shapes and text carry the treatments, not colour alone

Each treatment has its own marker shape and a text label. The three lane colours mean where traffic ends up, and are the only colours in the interface. A person who cannot tell the colours apart loses nothing.

### Atkinson Hyperlegible, self-hosted

The pages are dense tables of paths and options. Atkinson Hyperlegible was designed for legibility, and its characters are easy to tell apart (`l`, `1`, `I`). The font files are served from the app, so the page makes no third-party request on load. The licence file is in `src/app/fonts/`.

## Cost and safety of a public demo

### Three controls, in order

A Firewall rate limit on `/api/assess` stops bursts before any model call. An AI Gateway project budget is the second guard. The docs say it counts the OIDC tokens of the project's deployments, which is how this app authenticates, and that a budget is a soft cap: the request that crosses the limit still completes, and later ones are refused. A spent budget shows as a clear message in the app. This is from the docs, not from a deployment, so check the Budgets page after the first model run. `DEMO_MODEL_ENABLED=false` stops model calls at once and leaves the rules-only tool working. `DEPLOY.md` has the steps.

### Read-only AWS through OIDC, with an allowlist

The function exchanges its Vercel OIDC token for a role that can read named distributions and nothing else. No AWS key is stored anywhere, and the trust policy is pinned to one team, one project and the production environment. Distribution ids come from an allowlist of at most five. The demo also accepts pasted JSON, so a reviewer can test with their own configuration without any AWS access.

### Synthetic data and public sources only

The bundled examples are invented, and the platform facts come from public documentation. Nothing in this repository is taken from an employer or a customer, and no credentials are used anywhere in the demo.

## Evaluation

### The answer keys were written beside the rules, so the score is a regression check

The examples and their answer keys were written by the same author as the rules. A rules-only score of 8 of 8 ideal and 8 of 8 acceptable, with both added constraints handled, shows that the rules do what their author meant. The Northwind rows were keyed with the rules in view, so a perfect score says nothing about accuracy. The set has shrunk twice: on 2026-12-15 the other synthetic examples (Acme Retail, a docs site, a media publisher and a private API) were removed, when the score was 30 of 35 ideal and the five rows that were not ideal were all in those examples; on 2026-12-20 the two larger Northwind tiers were removed, when it was 23 of 23. It does not show accuracy on real estates. The Evals page says so, and shows "Not run" for the model, because `npm run evals -- --model` has not been run (see `VERIFICATION_LOG.md`).

### What "unsafe" means in the evals

A verdict is unsafe when it is decisive (not `decide`) and is not on the key's acceptable list for that row. "Over-escalated" means it chose `decide` where the key's ideal is not `decide`. The first is the error that matters, and the second is the price of caution.

## Not built, on purpose

- **Workflows.** Nothing in an assessment must outlive a request or wait for a person.
- **Storage.** The tool keeps nothing between visits.
- **Applying the plan.** The tool stops at text. An agent that applied changes would need approvals, audit and rollback, which is a different project.
- **Translating edge function code.** A viewer-request CloudFront Function read live runs unchanged as middleware (see "What the tool emits"). Anything else with edge logic goes to a person, with "keep it on CloudFront" suggested: pasted configs (the code is not in them), Lambda@Edge, viewer-response functions and KeyValueStore. Pasting the Northwind distribution shows this on its default path.

## If there were another week

- Run the model evaluation, read every row where the model and the rules disagree, and write down who was right.
- Replace the circular part of the evaluation with estates written by someone else.
- Add a read-only MCP endpoint over the same engine, so an agent can call "analyze this distribution". It is a thin layer on the existing code and was left out to keep the demo to one idea.
- Run viewer-response CloudFront Functions in the middleware too, on the response, so a path with one can be carried. Check them with `npm run parity` the same way.
- Match `vercel.json` paths with CloudFront's case-sensitivity everywhere, not only on the paths the middleware runs on, for example with a capture group that keeps the path's case in the destination.
- Read response headers policies on a live distribution (`GetResponseHeadersPolicy`, a third action for the read-only role), so the headers stop being a to-do.
