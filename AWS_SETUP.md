# Live AWS mode (optional)

The tool can read a CloudFront distribution straight from an AWS account instead of from pasted JSON.
This is the part of the demo that crosses from Vercel into "the customer's existing world".

It is entirely optional. Without it, **Example** and **Paste JSON** work as usual, and the **Live AWS**
option is disabled with the note "Live AWS reads are not set up in this deployment."

## What this setup guarantees

| Property | How |
| --- | --- |
| No AWS access keys exist anywhere | The function exchanges its Vercel OIDC token for short-lived credentials (`sts:AssumeRoleWithWebIdentity`). Nothing is stored in the repository, in Vercel env vars, or in your browser. |
| Only one project can assume the role | The trust policy pins the OIDC subject to one team, one project and the production environment, with exact matches. |
| The role can only read, and only three things | `cloudfront:GetDistribution` on named distributions, `cloudfront:GetCachePolicy` and `cloudfront:GetResponseHeadersPolicy`. No list, no write, no wildcard action. |
| The app only reads distributions you name | Ids in `DEMO_DISTRIBUTION_IDS` (at most 5) are the whole allow-list, and each id is validated before it reaches the AWS SDK. |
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
| `DEMO_DISTRIBUTION_IDS` | The distribution id(s), comma-separated, at most 5 |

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

## If something fails

The app shows one of these fixed messages. Each points at a specific place to look.

| Message | Look at |
| --- | --- |
| "Could not assume the AWS role." | The provider URL and audience in step 2, the `sub` string in the trust policy (team slug, project name, `environment:production`), and `AWS_ROLE_ARN`. Remember previews are excluded. |
| "AWS denied the read." | The distribution id in the policy's `Resource` ARN, and that the account id in the ARN is the sandbox account. |
| "That distribution does not exist in the sandbox account." | `DEMO_DISTRIBUTION_IDS` has an id from another account or a typo. |
| "AWS did not answer in time." | Retry. Reads time out after 8 seconds. |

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
