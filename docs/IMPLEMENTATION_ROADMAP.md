# SUNUSOCIAL — Implementation Roadmap

| | |
|---|---|
| **Version** | 1.0 |
| **Last Updated** | 29 October 2026 |
| **Total Sprints** | 8 |
| **Sprint Length** | 1 week |

The feature-by-feature sprint plan: what gets built, in what order, with a visible deliverable at the end of each sprint. It follows the Build Order in `TECHNICAL_ROADMAP.md` §7 and the P0/P1/P2 features in `PRD.md`.

> **Branching:** Sprints 1–7 and Sprint 8 tasks 1–6 are built on the temporary `integration` branch (PRs into `integration`). It merges into `dev` once the MVP passes the exit checklist in `CONTRIBUTING.md` ("Integration Phase"); the board decisions are then applied on `dev`, and Sprint 8 task 7 (production deploy) follows the `dev` → `main` release.

## Status Legend

| Symbol | Meaning |
|--------|---------|
| ✅ | Done |
| 🔄 | In Progress |
| 📋 | Planned |
| ⏸ | Blocked |

---

#### Sprint 1 — Foundations
**Goal:** a running app wired to Convex with the full data model and reference data in place.
**Deliverable:** the app boots, Convex schema is live, and region→commune lists load.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 1 | Scaffold Next.js (App Router, TS strict) + Convex + Tailwind/shadcn + lint/format + Vitest + CI | `infra` | `app/`, `convex/`, `tsconfig.json`, `package.json`, `.github/workflows/ci.yml` | ✅ |
| 2 | Define all tables + indexes | `feat` | `convex/schema.ts` | ✅ |
| 3 | Shared types | `feat` | `lib/types.ts` | ✅ |
| 4 | Fee math + FCFA formatting + invariant tests; product flags | `feat` | `lib/money.ts`, `lib/config.ts` | ✅ |
| 5 | Geo reference data (8 regions interim → 14) + dev seed | `feat` | `lib/geo.ts`, `convex/seed.ts` | ✅ |
| 6 | Centralized French copy | `chore` | `lib/strings.fr.ts` | ✅ |
| 7 | Root layout, fonts (Montserrat/Inter), Convex provider, charte theme with accessible tokens (DT-11) | `feat` | `app/layout.tsx`, `app/globals.css` | ✅ |

**Definition of Done:**
- [x] `npx convex dev` and `npm run dev` both run clean. *(Verified against the team's Convex dev deployment: MVP exit run, 16–17 Nov 2026, dev deployment.)*
- [x] Schema deploys; `geo` seeded; `lint` + `typecheck` pass. *(Schema and seed deployed to the dev deployment; `lint`, `typecheck` and `test` pass.)*
- [x] Brand colors/fonts match the charte (navy #174a7c, orange #de7d28, green #529e3b); white-on-orange buttons use #a9561a.
- [x] CI runs lint, typecheck, test and `npm audit` on PRs.

**To finish Sprint 1 on a machine with Convex access:** `npx convex dev` (link or create the project; it writes `.env.local` and regenerates `convex/_generated`), then `npx convex run seed:run`. Commit `convex/_generated` if it changed.

---

#### Sprint 2 — Authentication
**Goal:** all four account types can register and log in with the right rules.
**Deliverable:** donor signup with SMS phone verification and phone + password login; structure/hospital/moderator login with SMS code; moderator login on its own subdomain; password reset; activity log.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 1 | Convex Auth setup (7-day sessions); donor register (SMS code) + login (phone + password) | `feat` | `convex/auth.ts`, `app/(auth)/*` | ✅ |
| 2 | Structure/hospital register (responsible's phone confirmed by SMS code; récépissé/agrément upload through `POST /signup/receipt`; payout account + SMS check for structures only) → pending | `feat` | `convex/auth.ts`, `convex/files.ts`, `app/(auth)/inscription` | ✅ |
| 3 | `otp` module (signup / 2FA / reset; per-number daily cap and global `SMS_DAILY_CAP`) + SMS adapter (`console` provider until the real one is chosen) | `feat` | `convex/otp.ts`, `lib/sms/*` | ✅ |
| 3b | Cron: delete receipts of signups abandoned for 24 h | `feat` | `convex/crons.ts`, `convex/files.ts` | ✅ |
| 4 | Role resolution + server guards + route guards | `feat` | `convex/lib/guards.ts`, `lib/authz.ts`, route-group layouts | ✅ |
| 4b | Password reset: SMS code (donors) + email link (orgs) | `feat` | `convex/passwordReset.ts`, `app/(auth)/mot-de-passe` | ✅ |
| 4c | Activity/audit log (donor signup, logins, profile changes) | `feat` | `convex/audit.ts` | ✅ |
| 5 | Blood opt-in profile fields at signup | `feat` | `convex/auth.ts`, signup form | ✅ |
| 6 | Moderation subdomain (middleware host routing) + moderator login + `admin.createModerator` | `feat` | `proxy.ts` (Next 16 name for middleware), `app/moderation/*`, `convex/admin.ts` | ✅ |

**Definition of Done:**
- [x] A donor account only exists once its phone is verified by SMS code; login is phone + password; a donor must be logged in to reach the feed.
- [x] Sessions expire after 7 days; logins are in the activity log.
- [x] New structures/hospitals land in `pending` and cannot publish. *(`causes.create` must check `status === "approved"` in Sprint 5.)*
- [x] The moderation subdomain rejects non-moderator and non-MFA sessions; the main host 404s `/moderation/*`.
- [x] Passwords hashed; no secrets in client bundle.

*Verified with `convex-test` (auth flows, OTP limits, guards, resets, moderator creation, receipt upload and cleanup) and in the browser at 375px; the end-to-end run against a real Convex deployment is still to do.*

---

#### Sprint 3 — Causes feed + detail (donor read path)
> Since DB-19 (15/12/2026), the feed and the cause pages are public and live in `app/(public)/`; only donating needs a donor account. The sprint text below, and the Sprint 2 line about reaching the feed, describe what was built at the time.

**Goal:** a logged-in donor can browse and open causes.
**Deliverable:** the causes feed with categories, filters, featured slot, and a full cause detail page.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 1 | `causes.list` with category + Urgent/Presque atteint/Récent filters + title search (DT-34) | `feat` | `convex/causes.ts`, `convex/lib/causeViews.ts`, `convex/schema.ts` (feed indexes) | ✅ |
| 2 | Feed page + `CauseCard` + `ProgressBar` + `VerifiedBadge` | `feat` | `app/(donor)/causes/page.tsx`, `components/cause/*`, `hooks/useCauses.ts` | ✅ |
| 3 | Weekly featured ("Coup de cœur") display + `moderation.setFeatured` | `feat` | `convex/causes.ts`, `convex/moderation.ts`, feed page | ✅ |
| 3b | Coup de cœur picker on the moderation host *(pulled forward from Sprint 5)* | `feat` | `app/moderation/coup-de-coeur`, `components/moderation/FeaturedPicker.tsx` | ✅ |
| 4 | `causes.get` + detail page (end condition, similar causes, WhatsApp) | `feat` | `convex/causes.ts`, `app/(donor)/causes/[id]/page.tsx` | ✅ |
| 5 | Empty/loading states | `feat` | feed + detail pages | ✅ |

**Definition of Done:**
- [x] Only approved causes from verified structures show. *(Suspended structures are hidden too: DB-17, DT-34.)*
- [x] Filters and categories narrow the list; empty state renders.
- [x] Progress and donor count reflect live data. *(Live Convex queries; donations start moving them in Sprint 4.)*

*Verified with `convex-test` (visibility, filters, order, search, pagination, detail, Coup de cœur, guards and audit), `lint`, `typecheck` and `next build`. Not yet checked in a browser against a running backend: this environment could not download the local Convex backend. "Faire un don" is shown disabled until Sprint 4. The WhatsApp buttons appear once `NEXT_PUBLIC_WHATSAPP_NUMBER` is set.*

---

#### Sprint 4 — Donation flow (payments)
**Goal:** a donor can donate end-to-end with transparent fees.
**Deliverable:** donation modal with live fee/net, Orange Money/Wave checkout, success state, and live progress increment.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 0 | Spike: NabooPay API (checkout, signature, hold, payout, refund) — confirm against docs | `chore` | notes in `docs/ARCHITECTURE.md` §3.4 | ✅ |
| 1 | Payment adapter interface + NabooPay + mock modules | `feat` | `lib/providers/*` | ✅ |
| 2 | `donations.createCheckout` (server fee math, min donation, provider redirect) | `feat` | `convex/donations.ts` | ✅ |
| 3 | Webhook `httpAction` + `payments.recordPayment` (signature, idempotent, progress, close at goal) + late-payment flag (DB-18) + pending re-check cron | `feat` | `convex/http.ts`, `convex/payments.ts`, `convex/crons.ts` | ✅ |
| 3b | Mock payment simulator *(the in-app stand-in for NabooPay's checkout page)* | `feat` | `app/(donor)/paiement/simulation/[donationId]`, `components/cause/PaymentSimulator.tsx` | ✅ |
| 4 | `DonationModal` (presets, custom, live fee line, net, provider note) + success page | `feat` | `components/cause/DonationModal.tsx`, `components/cause/DonationResult.tsx`, `hooks/useDonation.ts`, `app/(donor)/dons/[donationId]` | ✅ |
| 5 | Donor dashboard: history + cumulative impact | `feat` | `app/(donor)/profil/page.tsx`, `components/donor/DonorProfile.tsx`, `convex/donations.ts` | ✅ |

**Definition of Done:**
- [x] Only Orange Money + Wave offered; fee/net recompute live and match the server. *(The modal shows a preview; `createCheckout` recomputes with `computeFee` and ignores client numbers.)*
- [x] Webhook is idempotent on `providerTxnId`; no double-counting. *(A duplicate delivery is a no-op; `donorCount` moves only on a donor's first confirmed gift.)*
- [x] Success increments progress and records the donation in history.
- [x] Provider note says funds are held until the cause ends.
- [x] A payment confirmed after the cause closed is flagged and not counted; the donor is told it will be refunded (DB-18). *(The net refund payout itself is Sprint 6.)*
- [x] A goal cause closes when its goal is reached, accepting the last donation in full.

*Verified with `convex-test` (checkout guards, webhook signature/idempotency/amount-match, first-gift donor count, goal close, late-payment flag, simulator, donor views — `convex/payments.test.ts`) plus `lib/providers` unit tests, and `lint` / `typecheck` / `next build`. Not yet run against a real Convex deployment or in a browser: this environment has no Convex backend. The real NabooPay adapter is unit-tested with `fetch` mocked; the first live call waits on SUNUSOCIAL's keys (`BOARD_QUESTIONS.md` E1). Development uses `PAYMENT_PROVIDER=mock` through the in-app simulator.*

---

#### Sprint 5 — Organization loop + proofs
**Goal:** a structure can publish a cause and prove reception.
**Deliverable:** create-cause wizard, status timeline, and proof dossier submission with auto-flagging; moderation of structures/causes/proofs.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 1 | `causes.create/update/withdraw` + org dashboard + status timeline | `feat` | `convex/causes.ts`, `app/(structure)/structure/*` | ✅ |
| 2 | Create-cause wizard (banner, end condition w/ mandatory deadline, urgency) | `feat` | `app/(structure)/structure/causes/nouvelle` | ✅ |
| 3 | `proofs.submit` (≥5 items + report + spend) + auto-flag checks | `feat` | `convex/proofs.ts`, `convex/proofChecks.ts` | ✅ |
| 4 | Proof submission UI + `ProofGallery` | `feat` | `app/(structure)/structure/preuve/[causeId]`, `components/proof/*` | ✅ |
| 5 | Moderation queues + decide structure (documents + payout account)/cause/proof (reason on refuse) + audit log + notifications | `feat` | `convex/moderation.ts`, `convex/audit.ts`, `convex/notify.ts`, `app/moderation/*` | ✅ |
| 6 | Validated proofs → donor dashboard + public feed | `feat` | `convex/proofs.ts`, `app/(donor)/profil`, landing | ✅ |

**Definition of Done:**
- [x] Cause lifecycle Soumise→En modération→Approuvée/Refusée→Active→Clôturée works; refusal reason shown. *(MVP exit run, 16–17 Nov 2026, dev deployment.)*
- [x] Proof blocked under 5 items / short report; flagged items routed to moderator. *(Run live: the spend-mismatch flag reaches the moderator. The image and invoice-reuse flags are covered by `convex-test` only.)*
- [x] Moderator sees the exact donor-facing dossier; validated dossiers appear to donors. *(Run live: donor profile and public proof feed.)*

---

#### Sprint 6 — Deletions, refunds & fund rules (P1)
**Goal:** the money-control rules and arbitration are complete.
**Deliverable:** deletion requests, refund requests, moderator arbitration with fund fate, and automatic fund release.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 1 | `causes.requestDeletion` + `moderation.decideDeletion` (refund/payout, reason) | `feat` | `convex/causes.ts`, `convex/moderation.ts`, `app/moderation/*` | ✅ |
| 2 | `donations.requestRefund` + `moderation.decideRefund` (while held, final, net amount paid out to the donor) | `feat` | `convex/donations.ts`, `convex/moderation.ts` | ✅ |
| 2b | Payout worker (single-flight, 409 retry, no auto-resend on timeout, reconciliation, balance check) | `infra` | `convex/payouts.ts` | ✅ |
| 2c | Extension requests (cause deadline, proof delay) + moderation queue | `feat` | `convex/extensions.ts`, `app/moderation/*` | ✅ |
| 3 | Payout-account change flow (`requestPayoutChange` → `decidePayoutAccount`, payouts blocked meanwhile) | `feat` | `convex/structures.ts`, `convex/moderation.ts` | ✅ |
| 4 | Release: `releaseCause` (goal, scheduled) + deadline cron + proof deadlines + suspension cron | `infra` | `convex/crons.ts`, `convex/payments.ts` | ✅ |
| 5 | Donor dashboard: deleted-cause notice, refund status | `feat` | `app/(donor)/profil` | ✅ |

**Definition of Done:**
- [x] Deletion arbitration records a reason visible to structure + donors; payout triggers a 7-day proof deadline + auto-suspend. *(Run live. The structure dashboard shows the moderator's reason and the proof deadline of a deleted cause only once PR #20 (`fix/mvp-exit-findings`) is merged.)*
- [x] Refund only while held; decision is final; the net amount is paid out to the donor's verified phone. *(Run live: approve, reject, and another number proved by SMS code.)*
- [ ] Payouts never run in parallel and are never resent automatically after a timeout. *(Covered by `convex-test`; the timeout, 409 and pending-review branches were not exercised on the dev deployment.)*
- [x] Every cause releases in one payout at goal or deadline, whichever comes first; release is idempotent and blocked while a payout change is pending. *(Run live: one release payout per cause, equal to the sum of the nets; the deadline release waited for the payout-change decision.)*

---

#### Sprint 7 — Blood-donation module (P1/P2)
**Goal:** hospitals and donors complete the blood-alert loop.
**Deliverable:** alerts targeted by type + commune, donor responses, stock management, and thank-you messages.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 1 | `blood.createAlert` (types, units, communes, estimate) from the hospital dashboard; moderator view/close | `feat` | `convex/blood.ts`, `app/(hospital)/hopital/alerte`, `app/moderation/alertes` | ✅ |
| 2 | Donor `/sang`: matching alerts, opt-in profile, respond to slot | `feat` | `app/(donor)/sang/page.tsx`, `components/blood/*` | ✅ |
| 3 | Hospital dashboard + stock edit + confirm attendee (stock +1) | `feat` | `app/(hospital)/hopital/page.tsx`, `convex/blood.ts` | ✅ |
| 4 | Close alert + thank-you message (P2) | `feat` | `app/(hospital)/hopital/alerte`, `convex/blood.ts` | ✅ |
| 5 | In-app + SMS fan-out (batched; real SMS once the provider is chosen) | `feat` | `convex/blood.ts`, `convex/notify.ts` | ✅ |

**Definition of Done:**
- [x] Alerts reach only compatible, opted-in donors in targeted communes; addresses never shared.
- [x] Donor can confirm a slot; hospital confirms attendees and stock updates.
- [x] SMS fan-out works with the console provider and is ready for the real one.

*Verified with `convex-test` (guards, targeting, fan-out batching, responses, slots, reminders, cancellation, attendance and stock, privacy of responders, closing, thanks, expiry, moderator close, notifications — `convex/blood.test.ts`), `lib/bloodSlots` unit tests, and `lint` / `typecheck` / `next build`. The files differ slightly from the table: functions are `blood.*`, `moderation.alerts` / `moderation.closeAlert` and `notifications.*`; SMS fan-out uses `notify.sendSmsBatch`. Interim answers for G13, G14 and G16 are in `DECISIONS.md` §3. Not yet run against a Convex deployment or in a browser.*

---

#### Sprint 8 — Polish, security review & deploy
**Goal:** production-ready.
**Deliverable:** hardened, responsive, accessible app deployed to Vercel.

| # | Task | Type | Files Involved | Status |
|---|------|------|----------------|--------|
| 1 | Error/loading/empty states across all screens | `feat` | all pages | ✅ |
| 2 | Responsive pass (375px → desktop) + bottom nav on mobile | `feat` | all pages | ✅ |
| 3 | Accessibility: focus states, labels, contrast | `chore` | components | ✅ |
| 4 | Security review (auth, webhook, authz, PII, secrets) | `chore` | `convex/*`, `lib/*` | ✅ |
| 5 | French copy review with marketing | `chore` | `lib/strings.fr.ts` | 🔄 |
| 6 | Playwright e2e on the donate flow (mock provider) | `chore` | `tests/e2e` | ✅ |
| 7 | Vercel production deploy (app + moderation subdomain) + env config + NabooPay sandbox→live | `infra` | Vercel project, env | 📋 |

**Definition of Done:**
- [x] Security review checklist (SECURITY.md) passes: see `SECURITY.md` §8.
- [x] No horizontal scroll at 375px; all interactive elements have focus states. *(Every screen of the exit run was checked for sideways scroll at 375px and 1280px; focus states come from task 3.)*
- [ ] Production deploy live; env vars set; NabooPay live keys configured; `PAYMENT_PROVIDER` is not `mock`.

*Sprint 8, tasks 1–6 (integration phase). Done: route-level loading/error/not-found screens (`loading.tsx`, `error.tsx`, `not-found.tsx`, `global-error.tsx`); mobile bottom navigation for the donor space; `useDialogFocus` (Escape, focus restore, Tab trap) for the two modals, plus an audit of labels, focus ring and WCAG AA colour pairs; the security review (one fix, F1, and two residual risks, in `SECURITY.md` §8); French typography (non-breaking space before `: ? ! ;` and inside « ») and the payout alert strings moved into `fr.notifications`; and `tests/e2e/donate.spec.ts` (`npm run test:e2e`). Verified: lint, format, typecheck, 271 `convex-test`/unit tests, `next build`, and the six account-free Playwright checks (login redirect, not-found, no sideways scroll on the public pages) at 375px and desktop. **Not verified:** the signed-in screens at 375px and the bottom navigation (no test account on a test deployment yet), and the donation Playwright test, which needs `E2E_DONOR_PHONE` / `E2E_DONOR_PASSWORD` for a donor created by hand because signup needs an SMS code. Both were covered by the manual exit run of 16–17 Nov 2026 (task 2 is done). Task 5 stays in progress: the typography pass is done, but marketing has not reviewed the copy yet. Task 7 (deploy) waits for the `dev` → `main` release.*

---

## Full Feature Checklist

- [x] Donor account (SMS-verified phone + password) — Sprint 2
- [x] Structure/hospital signup + récépissé upload + pending validation — Sprint 2
- [x] One-time code for org/hospital/moderator — Sprint 2 (SMS; console provider until the real one is chosen)
- [x] Password reset (SMS for donors / email for orgs) — Sprint 2
- [x] Activity log — Sprint 2
- [x] Extension requests (cause deadline, proof delay) — Sprint 6
- [x] Moderator separate-platform login — Sprint 2
- [x] Causes feed with categories + filters — Sprint 3
- [x] Weekly "Coup de cœur" featured — Sprint 3 (picker included)
- [x] Cause detail (end condition, similar, WhatsApp) — Sprint 3
- [x] Donation modal with live fee + net (Orange Money/Wave) — Sprint 4
- [x] Donor dashboard (history + cumulative impact) — Sprint 4
- [x] Create/edit/withdraw cause + status timeline — Sprint 5
- [x] Proof dossier (≥5 items + report + spend) + auto-flag — Sprint 5
- [x] Moderation queues: structures, causes, proofs — Sprint 5
- [x] Validated proofs in donor dashboard + public feed — Sprint 5
- [x] Deletion requests + moderator arbitration (fund fate) — Sprint 6
- [x] Refund requests + arbitration — Sprint 6
- [x] Payout-account verification + change review — Sprints 5–6
- [x] Automatic fund release (goal or deadline) — Sprint 6
- [x] Proof-deadline auto-suspension — Sprint 6
- [x] Blood opt-in profile (type + commune) — Sprint 7
- [x] Blood alert creation + targeting — Sprint 7
- [x] Donor alert response (visit slot) — Sprint 7
- [x] Hospital stock + confirm attendee — Sprint 7
- [x] Hospital thank-you message — Sprint 7
- [x] WhatsApp contact fallback — Sprint 3 (cause detail + footer; hidden until the board provides the number)
