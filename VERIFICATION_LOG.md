# Verification log

Everything here was done in the sandbox where the code was written: two CPU cores, Node 22.23.5, no AI Gateway access, no AWS account, no Vercel account. The first pass was on 2026-12-10. The three Northwind examples, origin-group failover, Origin Shield and response headers policies were added and checked on 2026-12-13, and each section says which date its numbers come from. This file says what was checked, how, and, more importantly, what was not.

## At a glance

| Area | Result | How it was checked |
| --- | --- | --- |
| Types | Pass | `npm run typecheck` |
| Lint | Pass | `npx eslint src tests scripts`, exit code 0 |
| Tests | 227 pass, 14 files | `npm test`, no network |
| Production build | Pass | `next build`. `/`, `/overview`, `/evals` are static; `/api/assess`, `/api/aws/distributions`, `/api/status` are dynamic |
| Pages and interactions | Pass | Chrome driven by Playwright against `next start`. 2026-12-10: every page and interaction at three widths. 2026-12-13: the three Northwind tiers, Customer overview and Evals at 390, 900 and 1280 px |
| Tests catch broken safety rules | 13 of 13 (12-10), 11 of 11 on the new logic (12-13) | Deliberate breakage, below |
| Rules-only evals | 30/35 ideal, 35/35 acceptable, 0 unsafe | `npm run evals`, run more than once with identical results |
| Model path | **Not run** | No credentials. Only mock models were used |
| Live AWS and OIDC | Pass (2026-12-19) | The deployed tool read a live distribution and its CloudFront Function's code over OIDC. See "CloudFront Functions as middleware" |
| Deployment on Vercel | Pass (2026-12-19) | The tool and the mirror project are deployed. `npm run parity` compared the mirror with CloudFront |

## What was run

### Tests

227 tests in 14 files cover the normalizer (origin groups, Origin Shield, response headers policies), the rules, verdict validation, the plan generator, the ten invariants, the pipeline, the AI picker with scripted mock models (`MockLanguageModelV4`), the API handlers with plain `Request` objects and fake dependencies, the bundled examples including the three Northwind tiers, the AWS example files, and the pre-submission scanner. None of them touches the network.

### CloudFront Functions as middleware (2026-12-19)

- 291 tests in 18 files pass. New ones: the function code check (`tests/function-code.test.ts`); the rules, plan, invariant 11 and the model's view of a carried function (`tests/cloudfront-functions.test.ts`); live reads and deploys with function code (`tests/api.test.ts`); and `tests/middleware.test.ts`. That last file writes the generated `middleware.js` and `package.json` to a temporary folder next to a stand-in for `@vercel/functions`, imports it, and runs requests through it.
- The Northwind function on tier 1's default behavior answers 30 recorded paths exactly as the sandbox CloudFront distribution did: status, `Location` and `x-nw-edge-rule`, including `//tents`, `/T%65nts`, `/?cat=tents&cat=boots`, `/?CAT=tents` and `/API/Health`. The one deliberate exception is `/Img/x.png`, which the middleware sends to the origin itself (see `DECISIONS.md`, "Path matching").
- A prototype of the adapter, run on the sandbox distribution's function with the real `@vercel/functions` 4.0.5, matched CloudFront on 28 of 29 paths. The 29th was `/HOME/../shop`, which the URL parser resolves before any code sees it.
- `npm run parity` was run against the live distribution and the mirror before any middleware was deployed: 9 same, 19 different. Each difference was a function redirect the mirror did not have yet, plus `/Img/x.png` and `//tents` (Vercel's own 308).
- After the first deploy, `npm run parity` (32 paths) found 30 answered as CloudFront answers them. That shows, on the deployment:
  - Vercel builds a root `middleware.js` in a project without a framework.
  - `vercel.json` rewrites still apply after the middleware's `next()`: `/` and `/img/x.png` answer 200.
  - A middleware rewrite to an external origin works: `/Img/x.png` now answers 404, as on CloudFront.
  - Paths reach the function undecoded: `/T%65nts` and `/%53hop`.
  - `/package.json` and `/middleware.js` are proxied, not served as files.
- The other two paths come from Vercel normalizing the URL before middleware runs. `//tents` gets Vercel's own 308. Percent-encoded letters in the query string are decoded: `?cat=%74ents`, `?cat=tent%73` and `?c%61t=tents` reach the function as `cat=tents`. Encoded `&`, `=` and `#` are not decoded, so parameters split the same way. The middleware never sees the raw query, so this stays a difference. `npm run parity` reports both as "near" after checking that CloudFront answers the normalized URL the same way.

### Browser

Chrome (the system build, driven by Playwright) against the production build:

- Assess, Customer overview and Evals were looked at at 1440, 900 and 390 pixels wide. At 390 there is no horizontal overflow, the tables stack into labelled rows, the diagrams scroll inside their own box, and the constraints panel is no longer clipped.
- Interactions on the real server (model off, because there are no credentials): the first view shows the expected five rows; toggling a constraint returns 200 and changes the rows it should, marked as changed; a choice made from a row's menu shows as "Chosen by you"; the output tabs work with the arrow, Home and End keys; invalid JSON gives a plain message; a free-text constraint with the model off says it was not understood and changes nothing.
- A canned model response was injected by intercepting the request, to look at the "Decided by the model" display. That is a mock, not a model result.
- A rate-limit response (429 with an HTML body) shows "Too many assessments in a short time. Wait a minute, then run it again." A 500 shows the generic message. The banner clears on the next success. The only console output was the browser's own network-failure lines for the two responses that were forced.

On 2026-12-13, after the Northwind tiers were added, Chrome against a fresh production build: the example list starts with the three tiers and tier 1 is the first view (six proxied rows, one catch-all `headers` entry, the country block as a firewall rule). Tiers 2 and 3 were selected and run with the model off. At 390, 900 and 1280 pixels wide, on the Assess page after each run, on its To-dos and risks tab, on Customer overview and on Evals, the page was never wider than the window, and there were no console or page errors. At 390 pixels the grouped risks read as one line per finding. This was not a repeat of the full 12-10 pass: the constraint toggles, the row menus and the keyboard checks were not run again on the new examples.

Chrome only. There was no screen-reader pass and no automated accessibility audit.

### Deliberate breakage

The safety rules were broken one at a time to see whether any test noticed. Each breakage was caught, and each file was restored and compared with the original afterwards.

1. The quote check always passes (4 tests fail).
2. The minimum quote length is removed (1).
3. The allowed-set check is removed from pick validation (1).
4. A deviation from the rules default no longer needs a quote (2).
5. The capability-id check is removed (1).
6. The `allowed` invariant is forced to pass (1).
7. The `grounding` invariant is forced to pass (1).
8. The `diff` invariant is forced to pass (1).
9. The `secrets` invariant is forced to pass (1).
10. The `coverage` invariant is forced to pass (1).
11. An origin's domain name is added to the facts the model sees (1).
12. The spent-budget message mapping is disabled (1).
13. The spent-budget mapping is moved behind the credentials check (1).

On 2026-12-13 the logic added for the Northwind tiers was broken the same way, one change at a time, with the whole suite run after each. The number is the count of failing tests.

14. The "no origin silently disappears" check also counts a failover secondary as kept when its row is proxied (1).
15. A failover row keeps its proxied default (2).
16. The failover risk sentence is dropped (5).
17. The Origin Shield risk is dropped (3).
18. The Origin Shield risk is added to a row that cannot be proxied (2).
19. Response header names are no longer validated (1).
20. Response header values may contain any character (1).
21. A proxied row's policy headers are never emitted (3).
22. Narrower header entries are no longer de-duplicated against the catch-all entry (2).
23. Origin Shield is read when it is switched off but a region remains. No test failed, so a test was added; the breakage now fails it (1).
24. An origin group that names an undefined origin is accepted (1).

Two results need explaining. Number 23 was a real gap in the tests, now closed. Number 16 was first reported as "not caught" because the breakage script made a syntax error and counted only failing tests, not files that failed; with a valid change it fails five tests. Each file was restored and compared with its backup afterwards.

### Evaluations

`npm run evals` scores the rules against hand-written answer keys for the three Northwind tiers and the prompt-injection fixture (23 rows, 6 curveballs). These are the 2026-12-15 numbers, after the other examples were removed and tier 2 gained the Lambda@Edge session check. On 2026-12-13, with eight examples, the result was 30 of 35 ideal, 35 of 35 acceptable and 3 of 35 over-escalated:

| Measure | Result |
| --- | --- |
| Verdict is the ideal one | 23 of 23 |
| Verdict is acceptable | 23 of 23 |
| Unsafe verdicts | 0 |
| Over-escalated to "decide" | 0 of 23 |
| Rows where the key names an ideal option and the verdict took it | 1 of 9 |
| Curveballs handled, with no collateral change | 6 of 6, 0 collateral changes |
| Forbidden phrases in generated text | 0 |
| Invariant failures | 0 |

Every row is ideal. The keys for the Northwind tiers were written with the rules in view, which is why they score perfectly; the five rows that were not ideal on 2026-12-13 were all in the removed examples. The low "ideal option" figure comes from rows where the rules suggest keeping a path on CloudFront and the key's ideal is to re-implement it in the app. That is the cautious direction, and the model is the part meant to move such rows.

Read these numbers carefully. The answer keys were written by the same author as the rules, so this is a regression check on the rules, not a measure of accuracy on real estates. `data/evals/model.json` holds a "not-run" placeholder, and the Evals page says so.

### The pre-submission check

`npm run check-submission` scans tracked files for unfilled author placeholders and secret-shaped strings. It reports the two placeholders that are meant to be filled in (the README and section 8 of the Customer overview). It also found a real defect in this repository: the scanner's own test contained secret-shaped fixtures, which failed the suite once the file was committed. They are now built from fragments.

### What the model is sent

For each Northwind tier and the prompt-injection fixture, the prompt was built and searched for every origin's domain name. None appears. This is a test. The new facts (Origin Shield region, failover members, response header names) carry no domain names and no header values.

## Facts checked against documentation

Read on 2026-12-10. The fetch tool sometimes returns a stored copy, so the page's own "last updated" date is given where there was one. Documentation moves; read it again before relying on it.

| Fact | Source | Page updated |
| --- | --- | --- |
| 24 platform claims in the capability matrix, each with its own source URL. 23 were read on 2026-12-10. One, Secure Compute for external rewrites, is marked not verified | `src/lib/vercel/capabilities.ts` | per entry |
| Trust policy and OIDC settings for AWS: team issuer, audience, subject format, `AWS_ROLE_ARN`. `AWS_REGION` is not reliable on Vercel, so the client is pinned to `us-east-1` | https://vercel.com/docs/oidc/aws | 2026-08-28 |
| `GetDistribution` and `GetCachePolicy` support resource-level permissions, on distribution and cache policy ARNs | https://docs.aws.amazon.com/service-authorization/latest/reference/list_amazoncloudfront.html | stored copy |
| WAF rate limiting is on all plans. Hobby gets one rate-limit rule, windows of 10 seconds to 10 minutes, keys IP and JA4, actions 429, Log, Deny and Challenge. Counters are per region | https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting | 2026-08-28 |
| Standard Protection protects every URL except production domains | https://vercel.com/docs/deployment-protection | 2026-09-15 |
| A project budget counts OIDC tokens of that project's deployments. Budgets are soft caps, checked at the start of a request. A spent budget gives HTTP 402, type `quota_for_entity_exceeded`. Key and user budgets never see OIDC spend | https://vercel.com/docs/ai-gateway/observability-and-spend/budgets | 2026-11-19 |
| `vercel.ts` is programmatic configuration that runs at build time. Use one configuration file per project. A `vercel.json` can be pasted into a `config` export | https://vercel.com/docs/project-configuration/vercel-ts | 2026-08-25 |
| Model ids `anthropic/claude-sonnet-5.5` (about $2 in, $10 out per million tokens) and `anthropic/claude-haiku-5.5` (about $0.10 in, $0.50 out) exist on AI Gateway. Free-tier teams get $5 of credit every 30 days | https://vercel.com/ai-gateway/models/claude-sonnet-5.5 and https://vercel.com/ai-gateway/models/claude-haiku-5.5 | n/a |
| New AWS accounts can be refused CloudFront resources until a support case clears the account | Reports on AWS re:Post. No official page was found | n/a |
| A rewrite in `vercel.json` takes one destination, with no fallback destination and no Origin Shield or regional cache property (the only cache property is `respectOriginCacheControl`). Read on 2026-12-13, the rewrite item only, in a stored copy of the schema | https://openapi.vercel.sh/vercel.json | n/a |
| The `headers` section of the `vercel.json` page does not say how overlapping header entries combine. A note in the generated output that claimed they are not first-match was removed on 2026-12-13 for that reason | https://vercel.com/docs/project-configuration/vercel-json | 2026-08-14 |

An earlier read of the Haiku 5.5 page said it ships with biology and cybersecurity safeguards and may decline some requests. A later fetch of the Markdown copy did not repeat that, so it is unconfirmed. The code treats a refusal as an invalid answer either way.

## Not verified

None of these has been seen working. Each line says what that means and the quickest way to find out.

1. **The real model path.** No model has ever run in this project. There is no evidence about accuracy, refusals, structured-output reliability through the Gateway, latency or cost. The cost figure in `DEPLOY.md` is an estimate: input tokens were approximated at 3.5 characters each, and output tokens were not measured. *Run `npm run evals -- --model` with a Gateway key, read every row where the model and the rules disagree, and commit the report.*
2. **Live AWS errors.** On 2026-12-19 the deployed tool read a live distribution and its function's code over OIDC (see "CloudFront Functions as middleware"), but none of the fixed messages for a denied, missing or slow read was seen. *Remove a permission from the role and read the message.*
3. **The Northwind sandbox script.** `npm run aws:northwind -- up` has never run against AWS. Whether CloudFront accepts the configs as written (the `.example` origin host, the Lambda@Edge runtime, the policy files) is not known; the configs are checked offline only. *`AWS_SETUP.md` step 1, then `status`, then `down`.*
4. **The deployed tool beyond the mirror flow.** The tool and the mirror are deployed and were checked with `npm run parity`, but Cache Components and partial prefetching in production and the footer link were not looked at. *Click through the five-minute path in the README.*
5. **The Firewall rate limit and the Gateway budget.** Both are documented in `DEPLOY.md`, and neither was exercised. The documents say a project budget counts this app's OIDC spend; that is from the docs, not from a deployment. *After the first model run, open the Budgets page and check that the project's spend moves.*
6. **A real 402 from the Gateway.** The message mapping is tested with mock errors shaped like the documented response. *Set a budget of the minimum, spend it, and read the banner.*
7. **Secure Compute for external rewrites, function `regions` against rewrites, and precedence between `routes` and rewrites.** The matrix says "not verified" for the first and the tool does not rely on any of them. *Ask Vercel, or test on a throwaway project.*
8. **Path matching.** Whether Vercel's `/api/:path*` matches `/api` was not tested. The tool says "test both". *Try it on a preview deployment.*
9. **Other Node versions and browsers.** Only Node 22 and Chrome were used.
10. **Accessibility beyond the keyboard.** No screen-reader pass and no automated audit.
11. **The Northwind tiers in AWS.** They have the shape of `get-distribution-config` output, and tests check their structure, but CloudFront was never asked to accept them. They are not meant to be created: the account id, certificate and key group are placeholders, and the two CloudFront Functions and the Lambda@Edge function they name do not exist.
12. **Anything inside a function, beyond running it.** A live read fetches a viewer-request CloudFront Function's published code and runs it unchanged as middleware (see "CloudFront Functions as middleware" above). Nothing reads Lambda@Edge code, and nothing translates code. Tier 2 keeps its page paths as decisions because they also run a viewer-response function.
13. **Settings the tool does not read.** A live read or pasted JSON does not fetch response headers policies, so their headers become a to-do (`GetResponseHeadersPolicy` is not in the read-only role). A managed policy id that is not supplied is treated the same way. Field-level encryption and the default root object are not read at all.
14. **Two warnings that are not in the capability matrix.** "A rewrite has one destination" and "Origin Shield has no counterpart in a rewrite" describe what the generated `vercel.json` can express. They rest on the rewrite schema (see the table above) and not on a dated entry in the matrix, so the check that rejects unknown capability ids does not cover them.
