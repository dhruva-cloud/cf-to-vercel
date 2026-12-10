# Platform feedback

TODO(author): this page is yours to write, from what you actually saw while deploying and using Vercel for this project. Write it, then delete this line and the notes in italics. Candid feedback is specific: what you tried, what happened, what it cost you, and what you would change. Do not pad it with praise, and do not include anything confidential.

## What worked well

*After you deploy: two or three things that were faster or clearer than you expected, and why.*

## What got in the way

*Things that cost you time. For each one: what you were trying to do, what happened, how you got past it, and how long it took.*

## What I could not find in the docs

*Questions you could not answer from the documentation. The list below was written while reading the docs for this build and may not match your experience; keep only what you hit yourself.*

## What I would change first, and why

*One or two changes, each with the reader's cost today and a concrete proposal.*

---

## Starting points from building this (not experience, and not yet checked on a deployment)

These came up while reading documentation for the build. They are prompts for you to check, not findings.

- **Secure Compute and external rewrites.** A migration often has an origin that only accepts requests from known addresses. The documentation says Vercel uses dynamic IP addresses by default. I did not find a statement about whether a CDN rewrite to an external origin can use Secure Compute, so the capability matrix marks it "not verified". A short answer in the rewrites documentation would unblock a common question.
- **Function regions and rewrites.** It was not clear to me whether setting function `regions` changes where a rewrite to an external origin is made, or whether rewrites are unaffected by it.
- **Path patterns side by side.** CloudFront's `/api/*` does not match `/api`. Vercel's `/api/:path*` likely does. I could not find a page that compares the two, and a mismatch is an easy way to break a path at cutover.
- **Model ids and budget flags.** AI Gateway ids use a dotted version (`anthropic/claude-sonnet-5.5`), while the provider's own API uses a hyphenated one (`claude-sonnet-5-5`). The budgets page shows `--amount` for the CLI limit while the CLI reference and an earlier changelog show `--limit`. Both are small, and both are the kind of thing that costs a few minutes each time.
- **Which budget sees which request.** The budgets page explains this well once you find the table of authentication types. A deployment that uses only its OIDC token is seen by project and team budgets and not by key or user budgets, and that took a careful read to work out.
