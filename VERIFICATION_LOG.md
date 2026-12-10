# Verification log

Everything here was done on 2026-12-10 in the sandbox where the code was written: two CPU cores, Node 22.23.5, no AI Gateway access, no AWS account, no Vercel account. This file says what was checked, how, and, more importantly, what was not.

## At a glance

| Area | Result | How it was checked |
| --- | --- | --- |
| Types | Pass | `npm run typecheck` |
| Lint | Pass | `npx eslint src tests scripts`, exit code 0 |
| Tests | 188 pass, 12 files | `npm test`, no network |
| Production build | Pass | `next build`. `/`, `/overview`, `/evals` are static; `/api/assess`, `/api/aws/distributions`, `/api/status` are dynamic |
| Pages and interactions | Pass | Chrome driven by Playwright against `next start` |
| Tests catch broken safety rules | 13 of 13 | Deliberate breakage, below |
| Rules-only evals | 10/15 ideal, 15/15 acceptable, 0 unsafe | `npm run evals`, run twice with identical results |
| Model path | **Not run** | No credentials. Only mock models were used |
| Live AWS and OIDC | **Not run** | Only a fake CloudFront client was used |
| Deployment on Vercel | **Not run** | Nothing was deployed |

## What was run

### Tests

188 tests in 12 files cover the normalizer, the rules, verdict validation, the plan generator, the ten invariants, the pipeline, the AI picker with scripted mock models (`MockLanguageModelV4`), the API handlers with plain `Request` objects and fake dependencies, the bundled examples, the AWS example files, and the pre-submission scanner. None of them touches the network.

### Browser

Chrome (the system build, driven by Playwright) against the production build:

- Assess, Customer overview and Evals were looked at at 1440, 900 and 390 pixels wide. At 390 there is no horizontal overflow, the tables stack into labelled rows, the diagrams scroll inside their own box, and the constraints panel is no longer clipped.
- Interactions on the real server (model off, because there are no credentials): the first view shows the expected five rows; toggling a constraint returns 200 and changes the rows it should, marked as changed; a choice made from a row's menu shows as "Chosen by you"; the output tabs work with the arrow, Home and End keys; invalid JSON gives a plain message; a free-text constraint with the model off says it was not understood and changes nothing.
- A canned model response was injected by intercepting the request, to look at the "Decided by the model" display. That is a mock, not a model result.
- A rate-limit response (429 with an HTML body) shows "Too many assessments in a short time. Wait a minute, then run it again." A 500 shows the generic message. The banner clears on the next success. The only console output was the browser's own network-failure lines for the two responses that were forced.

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

### Evaluations

`npm run evals` scores the rules against hand-written answer keys for five synthetic examples (15 rows, 5 curveballs):

| Measure | Result |
| --- | --- |
| Verdict is the ideal one | 10 of 15 |
| Verdict is acceptable | 15 of 15 |
| Unsafe verdicts | 0 |
| Over-escalated to "decide" | 3 of 15 |
| Rows where the key names an ideal option and the verdict took it | 0 of 2 |
| Curveballs handled, with no collateral change | 5 of 5, 0 collateral changes |
| Forbidden phrases in generated text | 0 |
| Invariant failures | 0 |

A second run later in the day gave the same scores; only the timestamp in the report changed.

Read these numbers carefully. The answer keys were written by the same author as the rules, so this is a regression check on the rules, not a measure of accuracy on real estates. `data/evals/model.json` holds a "not-run" placeholder, and the Evals page says so.

### The pre-submission check

`npm run check-submission` scans tracked files for unfilled author placeholders and secret-shaped strings. It reports the two placeholders that are meant to be filled in (the README and section 8 of the Customer overview). It also found a real defect in this repository: the scanner's own test contained secret-shaped fixtures, which failed the suite once the file was committed. They are now built from fragments.

### What the model is sent

For each of the five examples the prompt was built and searched for every origin's domain name. None appears. This is now a test.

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

An earlier read of the Haiku 5.5 page said it ships with biology and cybersecurity safeguards and may decline some requests. A later fetch of the Markdown copy did not repeat that, so it is unconfirmed. The code treats a refusal as an invalid answer either way.

## Not verified

None of these has been seen working. Each line says what that means and the quickest way to find out.

1. **The real model path.** No model has ever run in this project. There is no evidence about accuracy, refusals, structured-output reliability through the Gateway, latency or cost. The cost figure in `DEPLOY.md` is an estimate: input tokens were approximated at 3.5 characters each, and output tokens were not measured. *Run `npm run evals -- --model` with a Gateway key, read every row where the model and the rules disagree, and commit the report.*
2. **Live AWS reads and the OIDC exchange.** Only a fake client was used. The call shapes follow the SDK's types and the docs. *Follow `AWS_SETUP.md`, then open `/api/status` on the deployment.*
3. **The sample distribution.** `aws/sample-distribution.example.json` has never been created in an AWS account. Whether CloudFront accepts it as written, including origin domain names that do not exist, is not known. *`AWS_SETUP.md` step 1, with the fallback it describes.*
4. **Any Vercel deployment.** Nothing has been deployed, so Cache Components and partial prefetching in production, environment variable handling and the footer link are untested. *Deploy and click through the five-minute path in the README.*
5. **The Firewall rate limit and the Gateway budget.** Both are documented in `DEPLOY.md`, and neither was exercised. The documents say a project budget counts this app's OIDC spend; that is from the docs, not from a deployment. *After the first model run, open the Budgets page and check that the project's spend moves.*
6. **A real 402 from the Gateway.** The message mapping is tested with mock errors shaped like the documented response. *Set a budget of the minimum, spend it, and read the banner.*
7. **Secure Compute for external rewrites, function `regions` against rewrites, and precedence between `routes` and rewrites.** The matrix says "not verified" for the first and the tool does not rely on any of them. *Ask Vercel, or test on a throwaway project.*
8. **Path matching.** Whether Vercel's `/api/:path*` matches `/api` was not tested. The tool says "test both". *Try it on a preview deployment.*
9. **Other Node versions and browsers.** Only Node 22 and Chrome were used.
10. **Accessibility beyond the keyboard.** No screen-reader pass and no automated audit.
