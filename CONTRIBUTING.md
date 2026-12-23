# Contributing to SUNUSOCIAL

Thanks for building SUNUSOCIAL. This is a small team (JefTech: lead/CTO, Bachir as second developer, Ndeye Mareme on marketing). Keep the workflow light but disciplined — the product handles donors' money, so correctness and traceability matter more than speed.

## Branch Strategy

```text
main          # production: always deployable, protected; only the repository owner merges into it
dev           # integration line: every PR lands here once CI is green and the review is clean
feat/<slug>   # one branch per feature            e.g. feat/donation-modal
fix/<slug>    # bug fixes                          e.g. fix/progress-bar-rounding
chore/<slug>  # tooling, deps, config             e.g. chore/convex-upgrade
infra/<slug>  # deployment / env / CI             e.g. infra/vercel-preview
```

- Branch off an up-to-date `dev` and open your PR into `dev`.
- `dev` → `main` is a release PR. The repository owner (3am.mouha) reviews and merges it.
- Never commit directly to `main` or `dev`: every change goes through a PR.
- Merging a PR does not deploy production: the GitHub integration has only built previews so far. Releases follow `docs/DEPLOYMENT.md`.

## Commit Convention

Conventional Commits. Scope is optional but encouraged (use a domain area: `cause`, `donation`, `proof`, `blood`, `moderation`, `auth`, `payment`).

```text
feat(donation): live fee line and net amount in the donation modal
fix(cause): round progress percentage to avoid 101% display
chore(deps): bump convex to latest
infra(vercel): add preview deployments for feat/* branches
docs(security): document payout-account change review
refactor(proof): extract dossier gallery into a shared component
test(payment): cover webhook signature verification
```

Keep user-facing strings in **French**; keep code, comments, and commit messages in **English**.

### AI agents (Claude Code)

AI agents follow this file and `CLAUDE.md`. Their commits are authored and committed as `3am.mouha <157067756+mouha18@users.noreply.github.com>`, with no AI attribution anywhere in git history or pull requests: no `Co-Authored-By` or `Claude-Session` trailers, and no "Generated with …" footers or session links in PR descriptions. Agents open PRs into `dev`. By the repository owner's authorization of 2026-12-22, recorded in `CLAUDE.md`, the assistant may merge PRs into `dev`, and only into `dev`, once CI is green and the review agent has no open findings, with a normal merge commit authored as 3am.mouha. It never merges into `main`.

## Development Workflow

1. Pick or open a task (see `docs/IMPLEMENTATION_ROADMAP.md` for the current sprint).
2. Create a branch off `dev`: `git fetch && git checkout -b feat/<slug> origin/dev`.
3. Run the app locally — `npx convex dev` in one terminal, `npm run dev` in another (`PAYMENT_PROVIDER=mock`). Moderation is at `http://moderation.localhost:3000`.
4. Build the feature. Keep changes scoped to one concern per PR.
5. Validate: `npm run lint`, `npm run typecheck`, and any tests for the area you touched.
6. Verify French copy renders correctly and the screen is responsive (test at 375px and desktop).
7. Push and open a PR into `dev` with a short description and screenshots/GIFs for UI changes.
8. Address review. PRs into `dev` are merged by the repository owner (3am.mouha), or by the assistant under the authorization above.
9. Releases: open `dev` → `main`, then deploy with `docs/DEPLOYMENT.md`.

## Code Standards

- **TypeScript strict** — `strict: true`; no implicit `any`.
- **No `any`** — model Convex documents and API payloads with explicit types (see `docs/TECHNICAL_ROADMAP.md` §2).
- **Validate all input** at the Convex function boundary (use Convex validators `v.*`); never trust client-supplied amounts, statuses, or IDs.
- **Money math in the smallest unit** — amounts are integers of FCFA; never use floats. Use `lib/money.ts` for every fee/net computation (`fee + platformFee + net === amount`).
- **No secrets in the repo** — everything sensitive goes through environment variables; `.env.local` is git-ignored.
- **Authorization on every mutation** — re-check the caller's role and ownership server-side; the moderation surface is a separate app and must never be reachable with a donor/structure session.
- **Lint & format** — ESLint + Prettier must pass before merge; CI blocks otherwise.
- **Accessibility** — every interactive element has a visible focus state; respect the design system's `:focus-visible` ring.
- **Keep the French copy out of logic** — centralize user-facing strings so marketing can review them.

## Questions

- Technical: ask the lead developer / CTO.
- Decisions already taken are in `docs/DECISIONS.md` — it wins over any other doc.
- Open product questions are in `docs/BOARD_QUESTIONS.md`: they need a SUNUSOCIAL board decision. Raise new ones with the client via the project owner; in code, use the interim default from `DECISIONS.md` §3 behind its config value, don't invent a rule.
- Marketing / copy: Ndeye Mareme.
