# Platform feedback

Repository: https://github.com/dhruva-cloud/cf-to-vercel

## What worked well

- OIDC from Vercel to AWS: no AWS keys anywhere. The function swaps its OIDC token for short-lived credentials, trust policy pinned to one team, project, and environment.
- Branch previews: every pull request got its own preview; promoting to production was one click.
- Deployments API: three generated files deploy to a project with no Git repo and no build, in one call. Deployment meta let me skip deploys when nothing changed.
- Routing Middleware without a framework: root `middleware.js` plus `"type": "module"` built first try, and `vercel.json` rewrites still applied after `next()`.

## What got in the way

- No "default TTL when the origin sends none" for external rewrites. CloudFront has min/default/max; on Vercel, origin Cache-Control is honored by default only for projects created on/after 2026-04-06, and disabling caching is a header (`x-vercel-enable-rewrite-caching: 0`). A defaultTTL option would close the migration gap.
- `vercel.json` path matching ignores case; CloudFront's doesn't. Side-by-side: `/Img/x.png` hit the `/img/*` rewrite on Vercel, the default behavior on CloudFront. Document it, or offer a case-sensitive flag for migration parity.
- URL normalization before middleware: Vercel 308s `//tents` itself and decodes `?cat=%74ents` to `cat=tents` before middleware runs, so middleware never sees the raw URL. Two of my 32 parity checks differ for this reason alone.
- Deployment protection: the per-deployment URL asked for login while the production domain didn't, so the deploy first looked broken. A clearer "this URL is protected; production is public" state would have saved a debugging loop.
- Private repo + AI-authored commits on Hobby: deploys were blocked because the commit author wasn't a team member; I made the repo public.
- OIDC trust policy examples pin one environment, so my preview deployments couldn't read AWS and I could only test the live path after promoting. A multi-environment trust-policy example in the docs would help.
