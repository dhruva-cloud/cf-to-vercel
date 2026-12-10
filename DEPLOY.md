# Deploying to Vercel

Everything below was written from Vercel's documentation, read on 2026-12-10, and from running the app
locally. The build environment this repository was written in could not deploy to Vercel or reach AI
Gateway, so **the deployed path is the least-tested part of this project**. `VERIFICATION_LOG.md` lists what
was and was not checked.

## 1. Push the repository

The assignment asks for a public repository with its full history, so do not squash or rewrite it.

```bash
git remote add origin git@github.com:<you>/cf-to-vercel.git
git push -u origin main
```

Before pushing, read `git log` once and check that the commit messages say what you are prepared to explain
(see `DECISIONS.md`), and run the secret scan in `SUBMISSION_CHECKLIST.md`.

## 2. Create the project

In Vercel: **Add New > Project**, import the repository, leave the framework as **Next.js** and the build
settings at their defaults. This code was built and tested on Node 22. If a build misbehaves, check the
project's Node.js version setting first.

## 3. Environment variables

Nothing is required for the rules-only app. Set these in **Production** as needed:

| Name | Needed for | Notes |
| --- | --- | --- |
| `NEXT_PUBLIC_REPO_URL` | Repo links in the footer and on the Customer overview | Read at **build** time, so redeploy after changing it. |
| `AWS_ROLE_ARN`, `DEMO_DISTRIBUTION_IDS` | Live AWS reads | See `AWS_SETUP.md`. |
| `PICK_MODEL`, `CLASSIFY_MODEL`, `FALLBACK_MODELS` | Changing models | Plain `creator/model` ids. Defaults are `anthropic/claude-sonnet-5.5`, `anthropic/claude-haiku-5.5` and the Haiku as fallback; both ids were checked against AI Gateway's model pages on 2026-12-10. |
| `DEMO_MODEL_ENABLED` | A kill switch | `false` switches the model off and the app runs on rules alone. |

**You do not need `AI_GATEWAY_API_KEY` on Vercel.** When it is not set, the AI SDK authenticates deployed
code to AI Gateway with the project's OIDC token. Use a key only for local work (`.env.example`).

Cost: AI Gateway usage is billed to your team at the model's list price, and Vercel's model pages say teams
that have never paid get $5 of credit every 30 days (checked 2026-12-10). One assessment of the Acme example
is about 3,000 input tokens and probably around 1,000 output tokens, which is a cent or two with the default
model. That is an estimate: the input size was measured, the output size was not, because no real model could
be called from the build environment.

## 4. Deploy and check

1. Deploy. Open the **production domain** (not a per-deployment URL).
2. Open `/api/status`. Expect `{"model":{"enabled":true,...},"aws":{"configured":false}}`, or `true` for
   AWS once you have done `AWS_SETUP.md`. If `model.enabled` is `false`, the reason is in the response.
3. On the home page choose **Run assessment**. With the model working, rows say "Decided by the model" or
   "Decided by rules". If AI Gateway is unreachable, a banner says so and the rows stay rules-only; that is
   the designed failure mode, not a bug.
4. Check the request in AI Gateway's dashboard. Calls carry the tags `cf-to-vercel` and `assess` or
   `classify`, and the user id `public-demo`, so spend can be filtered.

## 5. Make it safe to share

A public URL that can spend money needs a ceiling. Do all three, and test them.

1. **Rate limit the endpoint.** Project > **Firewall** > **Configure** > **+ New Rule**. If: **Request Path**
   equals `/api/assess`. Then: **Rate Limit**, Fixed Window, for example 10 requests per 60 seconds, keyed on
   IP, with the default action (429). Start with **Log** to see what it would catch, then change the action,
   then **Review Changes** and **Publish**. Per Vercel's docs, rate limiting is available on every plan; Hobby
   gets one rate-limit rule per project and windows between 10 seconds and 10 minutes. Counters are kept per
   region, so treat the number as approximate.
2. **Set an AI Gateway budget.** A budget can cover the team, a project or an API key
   (`vercel ai-gateway budgets set project <name> --limit <dollars> --refresh-period monthly`, or the
   dashboard). It is a **soft cap**: the request that crosses the limit still completes. Which kind of
   request counts toward which scope depends on how it authenticates, and the docs say OIDC tokens never
   count toward a *user* budget. This was not verified for project budgets, so after your first run, look at
   the spend display and confirm it moves.
3. **Know the kill switch.** Set `DEMO_MODEL_ENABLED=false` and redeploy to make the app rules-only
   immediately. The public demo then still works.

When the rate limit trips, the page says "Too many assessments in a short time. Wait a minute, then run it
again."

## 6. Share the right URL

Vercel's Standard Protection covers every URL except production domains, so the production domain
(`<project>.vercel.app` or a custom domain) is public by default, while preview and per-deployment URLs
require a Vercel login. Give the interviewer the production domain, and open it in a private window before
you send it to confirm there is no login wall. Do not choose "All Deployments" protection for this demo.

The take-home asks for test credentials if authentication is used. This app has none, so there is nothing to
share.

## 7. Record the model results before the interview

The Evals page shows "Not run" for the model until you record a run. With a Gateway key in `.env.local`:

```bash
npm run evals -- --model
git add data/evals/model.json
git commit -m "evals: record the first real model run"
git push
```

It makes roughly a dozen model calls. Read the report before you commit it: if the model adds an unsafe
verdict or a forbidden phrase, the command exits with a failure and that is worth understanding, not hiding.
Output is not identical from run to run, and the report says how many runs it covers.
