# Live AWS mode (optional)

The tool can read a CloudFront distribution straight from an AWS account instead of from pasted JSON.
This is the part of the demo that crosses from Vercel into "the customer's existing world".

The app opens on **Live AWS**. Without this setup, Live AWS is disabled with the note "Live AWS reads are
not set up in this deployment", and the app falls back to **Paste JSON**.

## What this setup guarantees

| Property | How |
| --- | --- |
| No AWS access keys exist anywhere | The function exchanges its Vercel OIDC token for short-lived credentials (`sts:AssumeRoleWithWebIdentity`). Nothing is stored in the repository, in Vercel env vars, or in your browser. |
| Only one project can assume the role | The trust policy pins the OIDC subject to one team, one project and the production environment, with exact matches. |
| The role can only read, and only three things | `cloudfront:GetDistribution` on named distributions, `cloudfront:GetCachePolicy` and `cloudfront:GetResponseHeadersPolicy`. No list, no write, no wildcard action. |
| The app only reads distributions you name, if you name them | With `DEMO_DISTRIBUTION_IDS` set (at most 5), those ids are the whole allow-list. Without it, the app lists what the role can see, which needs the optional `cloudfront:ListDistributions` permission (step 4). Either way each id is validated before it reaches the AWS SDK. |
| AWS error text never reaches the browser | It can contain account ids and ARNs, so errors are mapped to fixed messages. |
| Origin header values are never read | A distribution can carry secret headers on its origins. The tool looks at header names only. |

Use a **separate personal sandbox account** with nothing else in it, and synthetic distributions only.
Do not point this at an employer's or a customer's account.

`tests/aws-examples.test.ts` checks the policy files in `aws/` for the properties above that can be
checked offline (narrow actions, exact subject match), and `tests/aws-northwind.test.ts` checks the
Northwind sandbox configs (disabled, no placeholders left, same verdicts as the bundled tiers). Neither
can check anything against AWS itself; see "If something fails" below.

## 0. Before you start

1. **A new AWS account may be blocked from creating CloudFront distributions** until AWS verifies it. The
   error is "Your account must be verified before you can add new CloudFront resources". The fix on
   [AWS re:Post](https://repost.aws/questions/QU3K4B4vsHR4SHND9hyOPpVQ/cloudfront-verification) is a support
   case under "Account and billing", which is free. Some people report waiting days, so do this first
   if your account is new.
2. **Set a billing alarm.** Create a small monthly budget in AWS Budgets with an email alert. A disabled
   distribution that serves no traffic should cost nothing under pay-as-you-go pricing, but confirm that
   against the CloudFront pricing page for your account rather than taking this document's word for it.
3. Install and configure the AWS CLI (version 2) for the **sandbox** account, with your own administrator credentials,
   on your own machine. Those credentials are only for this one-time setup. The app never sees them.

## 1. Create the Northwind tiers in AWS

`scripts/aws-northwind.ts` creates the three Northwind tiers as real CloudFront distributions in the sandbox
account, built from the same files the app bundles, so a live read of a tier gives the same verdicts as the
bundled one (`tests/aws-northwind.test.ts` checks that offline). Everything it creates costs nothing at rest:

| Resource | For |
| --- | --- |
| 3 CloudFront distributions, **disabled** | `northwind-tier-1`, `-2` and `-3`. They serve no traffic. |
| 2 cache policies, 1 origin request policy, 1 response headers policy | `nw-html-5m`, `nw-html-cohort-keyed`, `nw-pages-origin`, `nw-security-headers` (`aws/northwind/policies/`) |
| 2 CloudFront Functions | `nw-edge-request`, `nw-edge-response` on the page paths of tiers 2 and 3 (`aws/northwind/functions/`) |
| 2 Lambda@Edge functions and their IAM role `nw-lambda-edge` | `nw-session-check` on `/account/*` (tiers 2 and 3) and `nw-lookbook-watermark` on `/lookbook/*` (tier 3) (`aws/northwind/lambda/`) |
| 2 empty private S3 buckets, 2 origin access controls | The failover snapshot and the lookbook files of tier 3. Each bucket admits only tier 3's distribution. |
| 1 public key and key group | The signed lookbook URLs of tier 3. Only the public half is uploaded; the private half is never written anywhere. |

What the sandbox copies leave out, compared with the bundled tiers:

- **Custom domain names.** The aliases need a certificate for a domain you own, so the copies use their
  `*.cloudfront.net` names.
- **The WAF web ACL on tier 3.** A web ACL is charged monthly even with no traffic. The bundled tier 3 still
  has it, so the app shows the WAF rows there and not in the live read.
- **Real edge logic.** The function code is synthetic, and the watermark function passes requests through.
  The tool reads configuration, never code.

```bash
npm run aws:northwind -- plan     # optional: print the three configs it will create; no AWS calls
npm run aws:northwind -- up       # create them (takes a few minutes; safe to re-run if it stops)
npm run aws:northwind -- status   # print the distribution ids and DEMO_DISTRIBUTION_IDS
```

It uses the AWS CLI with your own sandbox credentials (`AWS_PROFILE` is honored) and `zip`, and records the
ids of what it created in `.aws-northwind.json`, which is gitignored. `down` (see "Clean up") deletes exactly
those resources and nothing else. A policy or a tier's distribution that already exists, such as a tier
you made by hand, is found by its name or comment, used as it is, and never deleted.

The app origin is a placeholder host: a made-up Lambda function URL in tier 1, and
`origin.northwind-outfitters.example` in tiers 2 and 3. To use a host you own instead, such as your own
Lambda function URL, add `--origin-domain <host>`; it replaces both. Nothing is ever sent to the origin,
because the distributions are disabled.

> **Not tested against AWS.** The script and its configs were written and checked offline. If a call is
> rejected, the script stops with AWS's message and keeps what it made so far; fix the cause and run `up`
> again. The likeliest rejections are a new account that CloudFront has not verified yet (step 0), the
> placeholder origin host (use `--origin-domain`), and the Lambda runtime (`nodejs22.x`, set in the script).

## 2. Create the OIDC identity provider

Follow [Vercel's guide](https://vercel.com/docs/oidc/aws) (checked 2026-12-10). In the AWS console, open
**IAM > Identity providers > Add provider > OpenID Connect**, then enter:

- **Provider URL:** `https://oidc.vercel.com/<TEAM_SLUG>` for Team issuer mode (the files here assume this).
  Global issuer mode uses `https://oidc.vercel.com`, and the condition keys in the trust policy change to
  match. Check which mode your team uses in your team's settings.
- **Audience:** `https://vercel.com/<TEAM_SLUG>`

`<TEAM_SLUG>` is the path segment of your Vercel team URL. Vercel documents OIDC federation to AWS as
available on all plans.

## 3. Create the role

Copy the two example policies, replace every `<PLACEHOLDER>`, and keep the copies out of version control
(they contain your account id).

```bash
cp aws/trust-policy.example.json /tmp/trust-policy.json   # edit: account id, team slug, project name
cp aws/read-policy.example.json  /tmp/read-policy.json    # edit: account id, the three distribution ids from step 1

aws iam create-role --role-name cf-to-vercel-reader \
  --assume-role-policy-document file:///tmp/trust-policy.json

aws iam put-role-policy --role-name cf-to-vercel-reader \
  --policy-name read-demo-distributions \
  --policy-document file:///tmp/read-policy.json

aws iam get-role --role-name cf-to-vercel-reader --query Role.Arn --output text
```

The last command prints the role ARN you need next.

Two details that matter:

- **The subject must match your project and environment exactly.** It has the form
  `owner:<TEAM_SLUG>:project:<PROJECT_NAME>:environment:production`. A typo here is the most common reason
  the role cannot be assumed. The example allows **production only**, so Live AWS will not work on preview
  deployments. That is deliberate for a public demo. To allow previews you would add a second subject
  value; do not widen it to a wildcard.
- The `ResourceTag` condition on `GetDistribution` is not used here. The policy names the distributions
  instead, which is simpler and stricter.

## 4. Configure the Vercel project

In the project's Environment Variables, for **Production**:

| Name | Value |
| --- | --- |
| `AWS_ROLE_ARN` | The role ARN from step 3 |
| `DEMO_DISTRIBUTION_IDS` | Optional. The distribution id(s), comma-separated, at most 5 |

Without `DEMO_DISTRIBUTION_IDS`, the app lists the distributions in the account. That needs one more
statement in the role's policy. `ListDistributions` cannot be limited to named distributions, so the role
can then see every distribution in the account (still read-only):

```json
{ "Sid": "ListDistributions", "Effect": "Allow", "Action": "cloudfront:ListDistributions", "Resource": "*" }
```

`GetDistribution` must then cover the distributions too: name each one, or use
`arn:aws:cloudfront::<AWS_ACCOUNT_ID>:distribution/*`.

Then redeploy, because new values only apply to new deployments. This app does not use `AWS_REGION`:
the CloudFront client is pinned to `us-east-1`, so the instability Vercel documents for that variable does
not affect it.

## 5. Check it

1. Open `/api/status`. It should report `"aws":{"configured":true}`.
2. In the app, choose **Live AWS** and pick a distribution.
3. Each Northwind distribution should give the same verdicts as the bundled tier of the same number: tier 1
   all **Proxied via Vercel**, tier 2 with the three page paths and `/account/*` as **Needs a decision**, and
   tier 3 with five paths as **Needs a decision**. The one difference is tier 3's firewall tab, which has no
   WAF rule, because the sandbox copy has no web ACL.

## 6. The mirror project: deploy vercel.json to a second Vercel project

**Deploy to Vercel** turns the live distribution into `vercel.json` and deploys it to production in a second
project, which proxies to the same origins. Change the distribution in CloudFront, press it again, and the
mirror's address shows the change. It needs a Vercel access token in the tool's project. The token stays on the
server; the browser never sees it.

1. In Vercel, **Account Settings → Tokens → Create**. Scope it to the team the mirror should live in
   (newbee7) and give it an expiry.
2. In the **tool's** project (cf-to-vercel), add these Environment Variables for **Production**:

   | Name | Value |
   | --- | --- |
   | `MIRROR_VERCEL_TOKEN` | The token |
   | `MIRROR_VERCEL_TEAM` | The team slug (`newbee7`) or its `team_…` id |
   | `MIRROR_PROJECT` | Optional. The mirror project's name; default `cloudfront-mirror`. Use a name no other project has: each deploy replaces that project's production. The tool refuses to deploy over its own project. |

3. Redeploy the tool. `/api/status` should report `"mirror":{"configured":true,...}`.
4. In the app, choose a distribution and press **Deploy to Vercel**. The first press creates the project
   (no Git repository, no build). The answer links the production address, normally
   `https://cloudfront-mirror.vercel.app`.

What to expect:

- The deployment holds `vercel.json` only, generated by the rules, never by the model. A path that needs a
  decision is left out and listed in the answer.
- If production already serves the same `vercel.json`, nothing is deployed. Changes that do not affect
  `vercel.json`, such as a TTL that becomes a note rather than a header, deploy nothing.
- Open the production address, not the deployment's own URL: Vercel's standard deployment protection asks
  for a login on deployment URLs, not on the production domain.
- The button is on a public page. Anyone who opens the tool can press it, but all it can do is publish what
  CloudFront already says. Remove `MIRROR_VERCEL_TOKEN` to switch it off.

## If something fails

The app shows one of these fixed messages. Each points at a specific place to look.

| Message | Look at |
| --- | --- |
| "Could not assume the AWS role." | The provider URL and audience in step 2, the `sub` string in the trust policy (team slug, project name, `environment:production`), and `AWS_ROLE_ARN`. Remember previews are excluded. |
| "AWS denied the read." | The distribution id in the policy's `Resource` ARN, and that the account id in the ARN is the sandbox account. |
| "That distribution does not exist in the sandbox account." | `DEMO_DISTRIBUTION_IDS` has an id from another account or a typo. |
| "AWS did not answer in time." | Retry. Reads time out after 8 seconds. |
| "AWS denied the listing." | Add the `ListDistributions` statement from step 4, or set `DEMO_DISTRIBUTION_IDS`. |
| "Vercel refused the token…" | `MIRROR_VERCEL_TOKEN` is expired, or not scoped to the team in `MIRROR_VERCEL_TEAM`. |

## Clean up when you are done

```bash
npm run aws:northwind -- down     # deletes everything step 1 created, in reverse order

aws iam delete-role-policy --role-name cf-to-vercel-reader --policy-name read-demo-distributions
aws iam delete-role --role-name cf-to-vercel-reader
```

`down` first waits for each distribution to finish deploying, because CloudFront refuses to delete one
before that. AWS removes Lambda@Edge replicas some time after their distribution is gone, and refuses to
delete the functions until then; `down` says so and keeps their ids, so run it again a few hours later to
finish (it then deletes the functions and their role).

Then delete the identity provider in the IAM console, remove `AWS_ROLE_ARN` and `DEMO_DISTRIBUTION_IDS`
from Vercel, and check the AWS billing page the next day.
