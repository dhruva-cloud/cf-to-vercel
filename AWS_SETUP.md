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
| The role can only read, and only two things | `cloudfront:GetDistribution` on named distributions and `cloudfront:GetCachePolicy`. No list, no write, no wildcard action. |
| The app only reads distributions you name | Ids in `DEMO_DISTRIBUTION_IDS` (at most 5) are the whole allow-list, and each id is validated before it reaches the AWS SDK. |
| AWS error text never reaches the browser | It can contain account ids and ARNs, so errors are mapped to fixed messages. |
| Origin header values are never read | A distribution can carry secret headers on its origins. The tool looks at header names only. |

Use a **separate personal sandbox account** with nothing else in it, and synthetic distributions only.
Do not point this at an employer's or a customer's account.

`tests/aws-examples.test.ts` checks the example files in `aws/` for the properties above that can be
checked offline (narrow actions, exact subject match, a disabled sample that goes through the tool).
It cannot check anything against AWS itself; see "If something fails" below.

## 0. Before you start

1. **A new AWS account may be blocked from creating CloudFront distributions** until AWS verifies it. The
   error is "Your account must be verified before you can add new CloudFront resources". The fix on
   [AWS re:Post](https://repost.aws/questions/QU3K4B4vsHR4SHND9hyOPpVQ/cloudfront-verification) is a support
   case under "Account and billing", which is free. Some people report waiting days, so do this first
   if your account is new.
2. **Set a billing alarm.** Create a small monthly budget in AWS Budgets with an email alert. A disabled
   distribution that serves no traffic should cost nothing under pay-as-you-go pricing, but confirm that
   against the CloudFront pricing page for your account rather than taking this document's word for it.
3. Install and configure the AWS CLI for the **sandbox** account, with your own administrator credentials,
   on your own machine. Those credentials are only for this one-time setup. The app never sees them.

## 1. Create the sample distribution

`aws/sample-distribution.example.json` is a synthetic storefront: an S3 bucket behind Origin Access
Control (`/static/*`), an API Gateway origin (`/api/*`) and a load balancer (default). It is created
**disabled**, so it cannot serve traffic. Its origins are placeholders, because the tool only reads
configuration. CloudFront generally does not check that origins exist when a distribution is created, but
that is not tested here (see the note below).

```bash
# One Origin Access Control, so /static/* is the interesting case (a bucket only CloudFront can read).
OAC_ID=$(aws cloudfront create-origin-access-control \
  --origin-access-control-config Name=cf-to-vercel-sandbox,SigningProtocol=sigv4,SigningBehavior=always,OriginAccessControlOriginType=s3 \
  --query 'OriginAccessControl.Id' --output text)

sed "s/<OAC_ID>/$OAC_ID/" aws/sample-distribution.example.json > /tmp/cf-sample.json

aws cloudfront create-distribution --distribution-config file:///tmp/cf-sample.json \
  --query 'Distribution.[Id,DomainName]' --output text
```

Keep the distribution id it prints. You can create a second, different distribution the same way (change
`CallerReference` and the paths) and list both.

> **Not tested against AWS.** This file was written and checked offline. If the CLI rejects it, run
> `aws cloudfront create-distribution --generate-cli-skeleton` to see the shape your CLI version expects,
> or create any distribution in the console and read it with
> `aws cloudfront get-distribution-config --id <ID>`. Anything in that shape works in the tool.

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
cp aws/read-policy.example.json  /tmp/read-policy.json    # edit: account id, distribution id(s)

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
3. With the sample from step 1 and no context note you should see `/static/*` as **Needs a decision** (a
   bucket only its own distribution can read) and `/api/*` and the default path as **Proxied via Vercel**.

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
# The distribution must be disabled (the sample is) and its status must be "Deployed".
aws cloudfront get-distribution-config --id <ID> --query ETag --output text
aws cloudfront delete-distribution --id <ID> --if-match <ETAG>

aws cloudfront get-origin-access-control --id <OAC_ID> --query ETag --output text
aws cloudfront delete-origin-access-control --id <OAC_ID> --if-match <OAC_ETAG>

aws iam delete-role-policy --role-name cf-to-vercel-reader --policy-name read-demo-distributions
aws iam delete-role --role-name cf-to-vercel-reader
```

Then delete the identity provider in the IAM console, remove `AWS_ROLE_ARN` and `DEMO_DISTRIBUTION_IDS`
from Vercel, and check the AWS billing page the next day.
