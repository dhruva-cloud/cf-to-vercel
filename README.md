# CloudFront to Vercel: route assessment

When a site that runs behind Amazon CloudFront moves to Vercel, the first question is what happens to each path. This tool answers it one path at a time. For every CloudFront behavior it says whether the path **moves** to Vercel, is **proxied** by Vercel to its AWS origin, **stays** in AWS, or needs a person to **decide**, and it says why.

Give it a distribution, read live from an AWS account (or, optionally, pasted as JSON), and an optional note about the estate. You get a verdict for each path, a generated `vercel.json`, firewall rules to create, a list of what stays in AWS, risks and a rollout plan.

It never decides alone and never executes anything. Rules limit what a model may propose, the model picks within those limits, a person confirms or overrides, and plain code writes the output.

The deployed demo is linked from this repository's About box. The customer-facing write-up is the **Customer overview** page of the app.

## What it does and what it does not do

It does:

- read one CloudFront distribution, read-only, or take pasted JSON;
- give each behavior a verdict, the facts behind it, and a source and date for every platform claim it relies on;
- let you override any verdict from a menu of options, and apply constraints ("origins must not be reachable from the public internet", "edge logic stays in AWS", "S3 content stays in AWS") that change only the rows they affect;
- generate `vercel.json` (rewrites, redirects, headers), firewall rule specifications, caching notes, to-dos, risks and a rollout plan;
- on a live read, fetch the published code of a viewer-request CloudFront Function and, when it can run on Vercel as it is, generate `middleware.js` that runs it unchanged, so its path can be proxied instead of waiting for a decision;
- run up to eleven checks on every result before showing it (ten on a first run; one compares with an earlier result).

It does not:

- change anything in AWS. In Vercel it changes one thing, and only when asked: **Deploy to Vercel** publishes the generated `vercel.json` (with `middleware.js` when a function is carried over) to a separate mirror project (see below);
- see LambdaEdge code, or any function code in pasted JSON. A CloudFront configuration holds only a function's name and event type. Function code is never sent to the model;
- judge cost, performance or compliance for you.

## Try it in five minutes

1. Open **Assess**. It opens on **Live AWS**: it lists the CloudFront distributions the read-only role can see and assesses the first one from the rules alone, with no model. The `vercel.json` and firewall tabs are ready to copy.
2. Pick another distribution, or type a context note and press *Run assessment* to add the model's picks. Every run reads the distribution again, so a change made in CloudFront shows on the next run. Two notes to try, one at a time:
   - *The team wants Vercel in front first, with the origin staying where it is for now.* This gives the model no reason to change anything, so every path should keep the rules' verdict.
   - *We are rebuilding the product and category pages as a Next.js app on Vercel this quarter. The API and images stay on the Lambda function for now.* The model may now move `/product/*` and `/category/*` to *Moves to Vercel*. Any path it moves shows the sentence it quoted, and the API and images should stay proxied. With the model off, nothing changes and the page says so.
3. Tick *Origins must not be reachable from the public internet*. The paths that were going to be proxied to a public endpoint become decisions. Only those rows change, and they are marked.
4. Open a row's *Facts, sources and options*, pick an option, and watch the `vercel.json` tab and the lists update.
5. Press **Deploy to Vercel** to publish this distribution's `vercel.json` to the mirror project, then open its address. Change the distribution in CloudFront, deploy again, and the mirror shows the change. `npm run parity` compares the two path by path.
6. Open **Customer overview** for the eight-section write-up, and **Evals** for how the rules score against hand-written answer keys.

*Paste JSON (optional)* takes the output of `aws cloudfront get-distribution-config` instead. A pasted config names its cache and response headers policies but does not contain them, so a live read is more complete.

With model access, *Run assessment* adds the model's picks. Without it the page says "Rules only" and still works.

## The mirror project: see a CloudFront change on a Vercel URL

**Deploy to Vercel** reads the distribution live, generates `vercel.json` from the rules alone (never the model, so the result depends only on CloudFront), and deploys it to production in a second Vercel project, `cloudfront-mirror` by default. That project has no build of its own: its rewrites proxy to the same origins CloudFront uses. If production already serves the same files, nothing is deployed, so pressing it again is harmless. Paths that need a decision are left out and listed. If the default path `*` needs one, nothing is deployed at all, because the mirror would answer 404 for most paths. Setup: `AWS_SETUP.md`, step 5.

## CloudFront Functions as Vercel middleware

A viewer-request CloudFront Function (redirects, path clean-up, header rules) does not have to wait for a decision. On a live read the tool fetches the code CloudFront has published and checks that it can run as it is: a `handler`, no module beyond `crypto` and `querystring`, no KeyValueStore, valid code, no credential in it. If it can, the path is judged by its origin like any other, and the output gains `middleware.js` and `package.json`: Vercel Routing Middleware that gives the function the event CloudFront would give it and turns its answer into a Vercel response, on the paths whose CloudFront behavior runs it. **Deploy to Vercel** sends them with `vercel.json`. Publish a change to the function in CloudFront, deploy again, and the mirror follows.

```bash
npm run parity -- --cloudfront https://<id>.cloudfront.net --vercel https://cloudfront-mirror.vercel.app --header x-nw-edge-rule
```

`npm run parity` requests the same paths from both, follows no redirect, and compares status, `Location` and the headers you name. The known differences, and the permission the read needs (`cloudfront:GetFunction`), are in `AWS_SETUP.md`, step 6. Why the code runs unchanged instead of being translated is in `DECISIONS.md`.

## The Northwind storefront: the saved distribution

The app does not offer bundled examples: it reads your distributions. One saved copy of the distribution it was built against stays in `data/scenarios/northwind.json`, for the tests, the evals and the Customer overview page. It describes Northwind Outfitters, a fictional storefront, in the shape of `aws cloudfront get-distribution-config` output, with the policies and the function code a live read would fetch.

| What is in the configuration | What the tool does with it |
| --- | --- |
| Six path behaviors on one Lambda function URL origin, a country block, cache policies and a security headers policy. No custom domain: visitors use the cloudfront.net name. A viewer-request CloudFront Function, `nw-viewer-request`, on the default behavior: it redirects retired paths and old `?cat=` links, and gives every page one lowercase address. | All six paths are proxied, and the function runs unchanged in `middleware.js`. The headers become one `headers` entry and the country block becomes a firewall rule. The plan notes that the cloudfront.net name cannot move, so the site takes the domain added on Vercel. |

The same configuration and function run in the author's sandbox AWS account; the copy has a placeholder account id (`111122223333`), a made-up Lambda function URL and placeholder policy ids. `tests/helpers.ts` records what that CloudFront distribution answered for 30 paths, and `tests/middleware.test.ts` checks the generated middleware against those answers. Next to it, `data/scenarios/injection.json` is a hostile configuration for the prompt-injection tests; it is never offered in the app.

## How it works

The principle: **rules narrow, the model picks, a human confirms, code builds.**

| Treatment | Meaning |
| --- | --- |
| `moves` | The content or logic is served by the Vercel project itself. |
| `proxied` | Vercel's CDN is the front door and rewrites the path to the AWS origin. |
| `stays` | Served from CloudFront or AWS, usually on its own hostname. |
| `decide` | A person must choose. The tool lists the options and suggests one. |

The pipeline, in order:

1. **Normalize.** Parse the CloudFront configuration, classify each origin (S3 with or without access control, S3 website endpoint, load balancer, API Gateway, Lambda function URL, VPC origin, or other) and read the cache policies, origin groups (failover) and Origin Shield settings. A response headers policy becomes plain headers only when its contents come with the configuration, as they do on a live read and in the saved Northwind distribution. Otherwise the tool says the policy was not read. Custom origin header values are never read, because they are usually shared secrets.
2. **Rules.** For each behavior, compute the facts, the default treatment, the set of treatments that are allowed, and the menu of options.
3. **Model picks (optional).** The AI SDK asks a model, through AI Gateway, to pick one allowed treatment for each row that is not locked or reused.
4. **Validate.** Every pick is checked against the row. Invalid picks get one repair attempt; after that the row falls back to the rules default.
5. **Human choices.** A person can override any row. Choices are replayed if they are still on the row's menu.
6. **Generate.** Plain code builds `vercel.json`, `middleware.js` for a carried CloudFront Function, the firewall rules, caching notes, to-dos and the rollout.
7. **Invariants.** Eleven checks run on the result: coverage, allowed set, grounding, capability ids, constraints, TTLs, origins, schema, diff discipline, secrets, and that no edge function is dropped from a path Vercel serves.

What the model sees: a summary of each behavior (path pattern, origin id and kind, region, origin path, protocol, TTLs, methods, edge function names, Origin Shield region, failover members, response header names, custom header names), the user's note, the active constraints and the capability list. It never sees an origin's domain name, a header value, function code or the distribution comment.

What the model may do: choose one treatment from the row's `allowed` list. It may always choose `decide`. It may choose another non-default treatment only by copying a verbatim snippet (at least 12 characters) of the user's note. It cites capability ids from a fixed list. A quote shows the model did not invent the user's words; it does not show the inference is right, which is why a person confirms.

## Vercel primitives

| Primitive | Where | Why |
| --- | --- | --- |
| Next.js 16 on Vercel Functions, with Cache Components | The app. `/`, `/overview` and `/evals` are prerendered; the three API routes run as functions. | The first screen needs no server work. Only the assessment is dynamic. |
| AI SDK 7 | `src/lib/ai/pick.ts`: `generateText` with a structured output schema, a repair call, and a small classifier for free-text constraints. | Typed output, and a mock model for tests. |
| AI Gateway | Model ids are plain strings such as `anthropic/claude-sonnet-5.5`. Fallbacks and tags are set on each call. No provider key is in the app. | Swapping a model is an environment variable. Budgets and spend by tag live in one place. |
| Vercel OIDC to AWS | `src/lib/aws/reader.ts`: the function exchanges its OIDC token for a role that can only read named distributions. | No AWS keys are stored anywhere. |
| Vercel Firewall rate limit | Configured on `/api/assess` at deploy time (`DEPLOY.md`). | The model path costs money, so the request rate is capped. Documented, not exercised from the build sandbox. |
| Rewrites (in the generated output) | The tool emits `vercel.json` rewrites so Vercel's CDN fronts the AWS origins that stay. | This is the "connect" half of the story. |

Not used, and why:

- **Workflows.** An assessment finishes in one request, and nothing has to survive a restart or wait for a person. Workflows would fit if the tool later applied changes in steps with approvals.
- **Storage (Blob, Edge Config, databases).** Nothing is stored, by design. The browser returns its previous result with each request, and the server re-validates it before reusing anything.

## What stays outside Vercel

- The customer's AWS origins (S3, load balancers, API Gateway) and everything behind them.
- CloudFront distributions that must stay, such as ones with edge functions or S3-hosted content under a constraint, served on their own hostname.
- Model providers, which are reached through AI Gateway.
- The sandbox AWS account the demo reads from, and the source code on GitHub.

## Safety

- **Read-only AWS.** The role has four actions: `GetDistribution` on named distributions, `GetCachePolicy`, `GetResponseHeadersPolicy`, and `GetFunction` to read a CloudFront Function's published code. A fifth, `ListDistributions`, is needed only when no allowlist is set. Distribution ids come from an allowlist of at most five, or from that listing, and are validated before they reach the SDK. AWS error text is never sent to the browser, because it can contain account ids and ARNs. See `AWS_SETUP.md`.
- **The configuration is treated as hostile text.** Control characters are stripped, strings are capped, and everything is wrapped as untrusted data in the prompt. A test fixture contains prompt-injection text to check that; it runs in the tests and the evals but is not offered in the app.
- **The model is boxed in** by the allowed set, the quote rule, capability-id checks and length limits. A refusal or an invalid answer becomes the rules default for that row, not an error.
- **The output is checked.** The generated `vercel.json` must match a strict schema of the three constructs the tool emits. No secret-shaped string may appear in the output.
- **A public demo costs money.** `DEPLOY.md` covers the rate limit, an AI Gateway budget (a soft cap) and the `DEMO_MODEL_ENABLED=false` switch.

## Run it locally

```bash
npm install
cp .env.example .env.local      # optional: only needed for model runs
npm run dev                     # http://localhost:3000
npm test                        # no network
npm run typecheck
npm run lint
npm run evals                   # score the rules against the answer keys (no network)
npm run evals -- --model        # add the model; needs AI Gateway access
npm run check-submission        # fails on unfilled placeholders and secret-shaped strings
npm run parity -- --cloudfront <url> --vercel <url>   # compare CloudFront and the mirror, path by path
```

Without credentials the app runs in rules-only mode. Environment variables:

| Variable | Purpose |
| --- | --- |
| `AI_GATEWAY_API_KEY` | Local runs only. On Vercel the AI SDK uses the project's OIDC token, so a deployment needs no key. |
| `PICK_MODEL`, `CLASSIFY_MODEL`, `FALLBACK_MODELS` | Gateway model ids. Defaults are `anthropic/claude-sonnet-5.5`, `anthropic/claude-haiku-5.5` and `anthropic/claude-haiku-5.5`. |
| `DEMO_MODEL_ENABLED` | Set to `false` to switch the model off for a deployment. |
| `AWS_ROLE_ARN` | Enables *Live AWS* reads. See `AWS_SETUP.md`. |
| `DEMO_DISTRIBUTION_IDS` | Optional allowlist of up to 5 distribution ids. Without it, the tool lists what the role can see (needs `cloudfront:ListDistributions`). |
| `MIRROR_VERCEL_TOKEN`, `MIRROR_VERCEL_TEAM`, `MIRROR_PROJECT` | Enable *Deploy to Vercel*. See `AWS_SETUP.md`, step 5. |
| `NEXT_PUBLIC_REPO_URL` | Optional. Replaces the repository link in the footer and on the Customer overview, which defaults to this repository. |

## Where things are

```
src/app/             pages (Assess, Customer overview, Evals) and the API routes
src/components/      workbench, route table, output tabs, diagrams
src/lib/cloudfront/  configuration types, normalizer, managed cache policy table, function code check
src/lib/engine/      rules, verdict validation, plan generator, middleware generator, invariants, pipeline
src/lib/ai/          AI SDK picker, prompts, schemas, model routing
src/lib/aws/         read-only CloudFront reader over Vercel OIDC
src/lib/api/         request handling, testable without a server
src/lib/vercel/      the mirror deployer (Vercel REST API)
src/lib/evals/       scoring
src/lib/submission/  the pre-submission scanner
data/scenarios/      the saved Northwind distribution and the prompt-injection config, for tests and evals
data/keys/           hand-written answer keys for the evals
data/evals/          committed eval reports
aws/                 read and trust policies for the read-only role
scripts/             evals runner, submission check, parity check
tests/               vitest
```

## Documents

| File | What it is |
| --- | --- |
| `DEPLOY.md` | From a pushed repo to a production URL, and how to keep it cheap and safe. |
| `AWS_SETUP.md` | Live AWS: the OIDC provider, the read-only role, the mirror project and CloudFront Functions as middleware. |
| `DECISIONS.md` | Why it is built this way, and what each choice costs. |
| `VERIFICATION_LOG.md` | What was checked, how, and what was not. |
| `SUBMISSION_CHECKLIST.md` | The steps between this repository and a submission. |
| `FEEDBACK.md` | Platform feedback, to be written from your own experience. |

## What was verified and what was not

Checked in the build environment: types, lint, the test suite, the production build, every page and interaction in a real browser against the production build, a mutation check that the tests catch broken safety rules, and the rules-only evals. Details are in `VERIFICATION_LOG.md`.

Not checked: the real model path (the build environment had no model credentials, so only mock models were used). The log lists it, and the page at `/evals` says "Not run" for the model until `npm run evals -- --model` has been run.

Checked on the deployment, on 2026-12-19: the tool read a live distribution over OIDC and deployed the mirror with the generated middleware. `npm run parity` found 30 of 32 paths answered as CloudFront answers them. The other two come from Vercel normalizing the URL before middleware runs: its own 308 for `//tents`, and decoding `%74` to `t` in the query string.

## How this was built

Claude (Anthropic) was used as a coding assistant to draft most of the code, tests and documents in a sandbox that could not deploy to Vercel or reach AI Gateway. The commits are authored as Claude, and the history was assembled in logical chunks late in the work, not committed as it went. After this initial code, I plan to make changes.
