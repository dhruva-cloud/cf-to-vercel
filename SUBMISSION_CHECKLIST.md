# Submission checklist

The steps between this repository and a submission. Nothing in this file is private, so keep it or delete it (and its row in the README) before the final push.

`npm run check-submission` is the last gate: it exits with an error while an author placeholder or a secret-shaped string is left.

## 1. Write what only you can write

- [ ] **README, "How this was built".** Replace the marked paragraph with your own account of what you reviewed, changed, deployed and ran.
- [ ] **Customer overview, section 8, "How it was built".** The same, in `src/app/overview/page.tsx` (the paragraph marked as an author placeholder). Keep it consistent with the README.
- [ ] **`FEEDBACK.md`.** Candid platform feedback from your own experience of deploying this. The page has prompts and a few starting points; keep only what you hit.

## 2. Make it real

- [ ] Follow `AWS_SETUP.md` (open the CloudFront account-verification case early if the AWS account is new), then `DEPLOY.md`.
- [ ] Set `NEXT_PUBLIC_REPO_URL`. If it is unset, section 4 of the Customer overview shows an "Add the public GitHub URL" placeholder, so look at the deployed page.
- [ ] Run `npm run evals -- --model` with a Gateway key and read the report. Look at every row where the model and the rules disagree. Commit `data/evals/model.json`. Until you do, the Evals page says the model was not run.
- [ ] Set the Firewall rate limit and the Gateway project budget, and check both (`DEPLOY.md` section 5). Switch the model off with `DEMO_MODEL_ENABLED=false` once, to see the rules-only demo.
- [ ] Work through "Not verified" in `VERIFICATION_LOG.md` and write down what you observe. Several items there are things an interviewer could ask about.

## 3. Test it the way a reviewer will

- [ ] Open the production domain (not a per-deployment URL) in a private window. There must be no login wall.
- [ ] Run the five-minute path from the README on the deployed site: first view, the three Northwind tiers, a constraint, a row's menu, the output tabs, Customer overview, Evals. Rehearse the tier switch before the live session, so that the demo never depends on AWS.
- [ ] Paste a distribution of your own as JSON. Try one with no behaviors beyond the default, and one that is not valid.
- [ ] Try *Live AWS* with each Northwind distribution from `npm run aws:northwind -- up`. Confirm the rows match the bundled tier of the same number (tier 3 has no WAF rule live).
- [ ] Try it on a phone-width window.

## 4. The eight sections

| Section the assignment asks for | Where it is |
| --- | --- |
| 1. Problem statement | Customer overview, section 1 |
| 2. Current and target architecture | Customer overview, section 2 (two diagrams) |
| 3. Vercel choices with trade-offs | Customer overview, section 3; `DECISIONS.md` |
| 4. Demo URL and repository | Customer overview, section 4; this repository |
| 5. Rollout plan | Customer overview, section 5; the Rollout tab of any assessment |
| 6. Success measures | Customer overview, section 6 |
| 7. Limitations and risks | Customer overview, section 7; `VERIFICATION_LOG.md` |
| 8. Dev tooling and how the AI was validated | Customer overview, section 8; the Evals page |

- [ ] The assignment also asks for a customer-facing presentation (a deck, a PDF, a document or a one-page site). The Customer overview page can be the one-page site. If you want a PDF as well, print that page to PDF and look at every page of it.

## 5. Timing and recipients

- [ ] The assignment text is not consistent about lead time (two or three business days in one place, 48 hours in the email) or about session length (45 or 60 minutes). Plan to the strictest and confirm with the recruiter in writing.
- [ ] Send the repository URL and the production URL to everyone the email names, including the person who sent the assignment.
- [ ] Ask whether a team plan or credits are provided. A Hobby plan is for non-commercial use, and the Gateway free credit is small.
- [ ] Check the assignment's stated policy on AI assistance, and keep to it.

## 6. Say how it was made

- [ ] The commits are authored as Claude, and the history was assembled in logical chunks late in the build instead of being committed as the work went. Say so in section 8 and in the README, and be ready to explain it.
- [ ] You must be able to explain every file. Read `DECISIONS.md` until each entry is something you would defend.
- [ ] Confirm that nothing from an employer or a customer is in the repository, the slides or the screenshots. The examples are synthetic, and the demo uses no credentials of yours.

## 7. Practice

- [ ] Ten to fifteen minutes on the problem, the choices and the demo. Do not tour every page.
- [ ] A curveball will change a constraint. Rehearse: tick *Origins must not be reachable from the public internet* live and explain which rows moved and why; tick *Edge logic stays in AWS*; switch the model off and show that the tool still works; type a constraint the tool has no preset for and say what it does ("not understood, nothing changes") and why that is the right behavior.
- [ ] Be ready for "why not X": Workflows, a database, `vercel.ts`, an MCP server, letting the model decide alone. The answers are in `DECISIONS.md` and the README.
- [ ] Know the unverified items by heart. Saying "I did not verify that, and here is how I would" is a good answer.

## 8. Before the final push

- [ ] `npm run check-submission` exits cleanly.
- [ ] `npm test`, `npm run typecheck`, `npm run lint` and `npm run build` pass on the final commit.
- [ ] `.env.local` is not committed. The repository is public, the default branch has the full history, and the About box links to the production URL.
- [ ] Open the repository in a private window and read the README as a stranger would.
