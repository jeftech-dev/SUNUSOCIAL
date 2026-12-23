# Production launch plan

Status as of 2026-12-23. Written after the board answered the open questions (15/12/2026). `DECISIONS.md` stays authoritative for decisions; this file is the checklist to reach production, and `DEPLOYMENT.md` is the step-by-step runbook.

## 0. Where we are

**Done:** PR1 to PR5 are merged into `dev` and run on the test deployment. PR6 (`infra/prod-deploy-docs`) brings the moderation-only mode, the runbook and this update.

| Gate | State |
|---|---|
| 1 Donation form | Closed |
| 2 Commission 2 % | PR merged. Open: the real payment, postponed by the owner to the end |
| 3 Orange SMS | PR merged. Open: one real SMS |
| 4 Visitor access | Closed |
| 5 Payout retry | PR merged. Open: one real Orange Money payout, to a number other than the donor's |
| 6 Infra and docs | Closes when PR6 is merged. The default minimum is 500 and no TEMP code is left |

**Open before launch:**
- a real SMS and a real email;
- a real Orange Money payout, and the one that has been in NabooPay review since 19 November;
- NabooPay's answers: are `failed` and `cancelled` final, and how soon is a payout listed;
- the handover of the client's accounts (section 1b), including the domain;
- the home page, still temporary, with its "Version de développement" badge;
- the board's validation of the `/don-de-sang` wording (`BOARD_QUESTIONS.md` Q10).

## 1. Decisions taken

| Topic | Decision |
|---|---|
| Payment provider | NabooPay, for the website only (the board's decision does not cover other channels) |
| Platform commission | **2 %** (`PLATFORM_FEE_RATE=0.02`) on top of NabooPay's 3 %. 100 sent → 3 NabooPay + 2 SUNUSOCIAL + **95 received** by the cause |
| Goal progress | Counts what the structure receives (net, after both fees). Already implemented (commit `eafc033`) |
| Donation form | Two linked fields, "Montant envoyé" and "Montant reçu par la structure" (Wave-style). Only the amount sent is submitted; the server recomputes fee and net |
| Test data | Deleted before launch: production is a **brand-new deployment** (new Convex prod, new Vercel projects, new keys), not the current test one |
| SMS provider | **Orange SMS API Senegal** (https://developer.orange.com/apis/sms-sn). Our choice, the board left it to us |
| Email provider | **Resend** (the adapter already exists in `lib/email/index.ts`; needs `RESEND_API_KEY` and `EMAIL_FROM`) |
| Domain | `sunusocial.sn` (free at the NIC Sénégal registry on 2026-12-19; `.com.sn` and `sunu-social.sn` also free). `.com` looked unregistered (no DNS) but was not confirmed with a registrar. Moderation host: `moderation.sunusocial.sn` |
| Visitor access | Causes feed and cause pages open to visitors without login (read-only). Donating still needs a donor account. The blood module stays private; a public page explains the programme with a "Devenir donneur" button. Live alerts are never public |

Not answered by the board: a moderator "retry" action for failed payouts. A minimal one is built (section 4, DT-4); whether the structure is told about a failed payout stays open (PARCOURS G10).

## 1b. Test accounts versus the client's accounts (credentials handover)

Everything running today uses the **team's own accounts and credentials**: the personal Vercel account, the Convex deployment, the NabooPay account and keys used for the live tests, the test phone numbers, the console SMS provider. None of this is the client's. **Before launch, every external service must be set up under the client's ownership and the client's credentials must be given to us** (or the client creates the accounts and enters the secrets themselves). Nothing from the test setup is reused in production.

| Service | Today (test) | Needed for production, from the client |
|---|---|---|
| NabooPay | team's account and keys | the client's live account: checkout key (scope `checkout`), payout key (scopes `payout` and `read`), webhook secret; the webhook registered on the production URL; payout balance funded; payout recipients are the structures' real numbers |
| Orange SMS API | not used yet (console provider) | the client's Orange developer account (or a company account), subscription, bundle, sender name `SUNUSOCIAL`; Client ID and secret |
| Resend (email) | not used yet (console provider) | the client's Resend account, API key, and the verified sender domain |
| Domain `sunusocial.sn` | not registered | registered in the client's name (registrant contact and billing); DNS access for Vercel and Resend records |
| Vercel | personal account of the team | the client's team/account owns the production projects (main site and moderation host), or an agreed transfer |
| Convex | team's account, deployment `fortunate-barracuda-127` | a new production deployment under the client's Convex team (or an agreed transfer), with fresh keys |
| GitHub repository | `jeftech-dev` organisation | confirm who owns the repository and the deployment integrations |
| Moderator and admin accounts | test moderator `modo@modo.com` | real moderator identities created with `admin:createModerator` on the production deployment |

Rules for the handover:
- Secrets are never sent in chat, WhatsApp or commits. They are entered by the client (or a team member with the client present) straight into `npx convex env set NAME --deployment <production>` and the Vercel project settings, or shared through a password manager.
- Use one account owner per service and record who it is. Keep a short list of recovery contacts.
- After launch, rotate any credential the team ever saw, and delete the test deployment together with the test keys.
- Because the test keys are the team's, a live test payment during the campaign moves the team's money, not the client's. Production must be re-tested with the client's keys (smoke test in section 5).

## 2. Actions for the team (slow, external, do first)

1. **Register `sunusocial.sn`** (and `.com` if wanted); confirm with the board who pays.
2. **Orange developer account.** Create the app, request the SMS Senegal subscription (approved by Orange's local team), buy a bundle (25 SMS starter for 25 F; 100 SMS = 2 000 F; 5 000 SMS = 50 000 F). Request the custom sender name `SUNUSOCIAL` (whitelist, stated delay up to 10 working days; until then the default sender name applies). Ask whether a business verification applies. Client ID and secret come from "MyApps".
3. **Resend account.** Add the SPF/DKIM DNS records once the domain exists.
4. **NabooPay live account.** Confirm the live keys, fund the payout balance, register the webhook on the new production Convex URL.

## 3. Code work

Items 1 to 6 and 8 are written; what each still needs outside the code is in section 0.

1. Commission 2 %: set `PLATFORM_FEE_RATE`, make the donation panel show both fee lines (NabooPay 3 %, SUNUSOCIAL 2 %), check the client-side config reads the rate, update `DECISIONS.md`, `PARCOURS.md` and the tests that assume `platformFee = 0`. `grossFromNet` already handles a platform rate (100 received → 105 sent at 5 %).
2. **Orange SMS provider** in `lib/sms/` (written, with mocked tests; behaviour in `DECISIONS.md` DT-29. Still to do: one real send, gate 3):
   - Token: `POST https://api.orange.com/oauth/v3/token`, `Authorization: Basic …`, body `grant_type=client_credentials`; the token lasts 3 600 s, cache it with a margin and refetch on a 401 code 42.
   - Send: `POST https://api.orange.com/smsmessaging/v1/outbound/tel%3A%2B2210000/requests` with `Authorization: Bearer …` and body `{"outboundSMSMessageRequest":{"address":"tel:+221…","senderAddress":"tel:+2210000","senderName":"…","outboundSMSTextMessage":{"message":"…"}}}`; success is 201 with a `Location` header. `senderName` is optional until the sender name is approved.
   - Limits: 5 SMS per second, 160 characters per the Swagger. Errors: 400 invalid input or unapproved sender name, 401 token, 403 policy (probably also an empty bundle, unconfirmed), 429/503 retry with backoff (504 on the token request only: a send answered 504 may have gone out). Never retry a 400 or 401 blindly.
   - Optional: delivery receipts through a callback URL; balance via `GET https://api.orange.com/sms/admin/v1/contracts`.
   - These facts come from Orange's Africa and Middle East guide, not a Senegal-specific page, so confirm with a real send.
   - Remove the production refusal of non-console providers in `lib/config.ts` only for the implemented provider.
3. **Public visitor pages** (written; `DECISIONS.md` DB-19 and DT-34): `/causes` and `/causes/[id]` work without a session, `/profil`, `/sang`, `/structure`, `/hopital` stay protected, and `/don-de-sang` is the public blood information page. Still to do: the board validates the wording of that page (`BOARD_QUESTIONS.md` Q10), and `/` is still the temporary landing page ("Version de développement" badge), to replace before launch.
4. *(Done.)* The default `minDonation` is 500 in `lib/config.ts`. Leave `MIN_DONATION` unset on the new deployment.
5. *(Done, PR6.)* `MODERATION_ONLY` in `proxy.ts`, `.vercel` in `.gitignore`.
6. PRs go into `dev`. By the repository owner's authorization of 2026-12-22, the assistant may merge PRs into `dev`, and only into `dev`, once CI is green and the review agent has no open findings; never into `main`. Merges are normal merge commits authored as `3am.mouha`, with no AI attribution.
7. Finish the live test campaign with the new fee model (see `PARCOURS.md`): new form, goal closing on the net, proof flow, refunds, the remaining blood branches, forged webhook (401), abandoned payment, 375 px layout.
8. *(Done, PR6.)* Deployment runbook and environment variable table: `DEPLOYMENT.md`.

## 4. Risks to close before launch

- **Orange Money payouts are unverified.** In the test deployment an Orange release payout stayed `pending_review` (the cause was never determined: Orange-side, or the same number as the donor). Wave payouts worked. Before launch, run an Orange Money payout to a number different from the donor's.
- **Payouts with an unknown outcome need NabooPay support.** Moderators can re-check any stuck payout and retry a failed one from `/versements` (DT-4), but only when NabooPay proves that nothing was paid. After a timeout or a 5xx that NabooPay does not list, ask support in writing, then record the answer with `payouts:settleFromSupport` (`DEPLOYMENT.md` section 9). To ask NabooPay before launch: are `failed` and `cancelled` final, and how soon is a payout listed?
- Bundle exhaustion: blood-alert fan-out uses the most SMS. There is no automatic check: the balance API's answer format is not confirmed. Until it is, watch the balance in the Orange portal, and look for `Orange SMS send answered 403` in the Convex logs.
- `/connexion` does not redirect signed-in users (minor).

## 5. Launch day

Summary; every step is detailed in `DEPLOYMENT.md`.

1. Create the Convex production project, then collect the NabooPay, Orange and Resend settings. The NabooPay payout key needs the `payout` **and** `read` scopes, or no payout ever leaves. Register the webhook on `https://<new deployment>.convex.site/payments/naboopay/webhook`.
2. Set every variable, with fresh `JWT_PRIVATE_KEY`, `JWKS` and `OTP_HASH_SECRET`, then deploy Convex with a production deploy key, set only in the shell that deploys (`DEPLOYMENT.md` 4.4).
3. Create the Vercel projects (main site and moderation host), attach `sunusocial.sn` and `moderation.sunusocial.sn`, deploy from the merged commit (not from a working copy).
4. Check that the app can read the NabooPay balance (`DEPLOYMENT.md` 4.6).
5. Create the real moderator with `admin:createModerator`; check the invitation email arrives.
6. Smoke test with real money: signup with a real SMS code, one donation, the webhook, a payout (Wave and Orange Money), the moderator email.
7. Keep the old test deployment untouched until the smoke test passes, then delete it.

## 6. Production environment (names only, never commit values)

The complete table, checked against the code, is in `DEPLOYMENT.md` section 5. Points to remember:

- `APP_ENV=production` comes first: without it, simulated payments and console SMS are accepted.
- Leave `MIN_DONATION` and `PLATFORM_FEE_RATE` unset. The browser only knows the defaults (500 and 2 %).
- `JWT_PRIVATE_KEY`, `JWKS` and `OTP_HASH_SECRET` are generated for production, never copied from the test deployment.

## 7. Roadmap (diagrams: open in a Markdown preview with Mermaid, or paste into mermaid.live)

Assumptions: one developer, working days only (Dec 25 and Jan 1 excluded), start Monday 2026-12-21. PRs go into `dev` and are merged under the rule of section 3, item 6 (confirmed 2026-12-20: the `integration` branch no longer exists, `dev` is the test deployment's line, and the team is one developer plus the assistant). A step starts only when the previous gate is closed.

### 7.1 Steps and gates

```mermaid
flowchart TB
  START(["Today: test deployment works,<br/>board answers received"])

  subgraph BIZ["BUSINESS TRACK (client and team accounts)"]
    direction TB
    B1["B1 Register sunusocial.sn<br/>in the client's name"]
    B2["B2 Orange developer account:<br/>subscription, bundle, sender name SUNUSOCIAL"]
    B2W["B2b Wait for Orange approval<br/>(local team, up to 10 working days)"]
    B3["B3 Resend account +<br/>DNS records verified"]
    B4["B4 Client hands over accounts:<br/>NabooPay live, Vercel, Convex, repo owner"]
    B1 --> B3
    B2 --> B2W
  end

  subgraph CODE["CODE TRACK (one branch = one PR = one gate)"]
    direction TB
    C1["C1 feat/donor-pays-fees<br/>two fields + net goals + docs"]
    G1{{"GATE 1: PR merged,<br/>lint, typecheck, tests, build green"}}
    C2["C2 feat/platform-fee-2pct<br/>2 % commission, both fee lines in the form"]
    G2{{"GATE 2: PR merged, real payment<br/>of 100 shows 95 received"}}
    C3["C3 feat/sms-orange<br/>Orange provider, mocked tests"]
    G3{{"GATE 3: PR merged, one real SMS<br/>delivered on a test Orange account"}}
    C4["C4 feat/public-visitor-access<br/>public causes, public blood info page"]
    G4{{"GATE 4: PR merged, visitor can browse,<br/>blood alerts still need login"}}
    C5["C5 feat/payout-retry<br/>moderator re-check or retry, never resend after timeout"]
    G5{{"GATE 5: PR merged, Orange Money<br/>payout verified to another number"}}
    C6["C6 infra/prod-deploy-docs<br/>MODERATION_ONLY, runbook, env table"]
    G6{{"GATE 6: PR merged, minDonation back to 500,<br/>no TEMP code left"}}
    C1 --> G1 --> C2 --> G2 --> C3 --> G3 --> C4 --> G4 --> C5 --> G5 --> C6 --> G6
  end

  TEST["T1 Live test campaign on the test deployment<br/>waves A to D (see section 7.3)"]
  READY{{"GATE 7: all gates closed, Orange approved,<br/>domain and Resend verified, client accounts handed over"}}
  PROD["P1 New Convex production + Vercel projects<br/>with the client's keys, APP_ENV=production"]
  SMOKE["P2 Real-money smoke test:<br/>signup SMS, donation, webhook, Wave and Orange payouts, moderator email"]
  CLEAN["P3 Delete test deployment and test keys,<br/>rotate any credential the team saw"]
  REL["P4 Release PR dev to main,<br/>merged by the owner, tag v1.0"]
  LIVE(["GO LIVE"])

  START --> B1
  START --> B2
  START --> B4
  START --> C1
  G2 --> TEST
  G4 --> TEST
  TEST --> G5
  G6 --> READY
  B3 --> READY
  B2W --> READY
  B4 --> READY
  READY --> PROD --> SMOKE --> CLEAN --> REL --> LIVE
```

### 7.2 Branches and PRs

```mermaid
gitGraph
  commit id: "main: current release"
  branch dev
  checkout dev
  commit id: "dev: MVP merged"
  branch "feat/donor-pays-fees"
  checkout "feat/donor-pays-fees"
  commit id: "two fields + net goals"
  commit id: "production plan docs"
  checkout dev
  merge "feat/donor-pays-fees" id: "PR1 merged"
  branch "feat/platform-fee-2pct"
  checkout "feat/platform-fee-2pct"
  commit id: "2 % commission + fee lines"
  checkout dev
  merge "feat/platform-fee-2pct" id: "PR2 merged"
  branch "feat/sms-orange"
  checkout "feat/sms-orange"
  commit id: "Orange provider"
  commit id: "token cache + errors"
  checkout dev
  merge "feat/sms-orange" id: "PR3 merged"
  branch "feat/public-visitor-access"
  checkout "feat/public-visitor-access"
  commit id: "public causes + blood info page"
  checkout dev
  merge "feat/public-visitor-access" id: "PR4 merged"
  branch "feat/payout-retry"
  checkout "feat/payout-retry"
  commit id: "moderator payout re-check"
  checkout dev
  merge "feat/payout-retry" id: "PR5 merged"
  branch "infra/prod-deploy-docs"
  checkout "infra/prod-deploy-docs"
  commit id: "MODERATION_ONLY + runbook"
  checkout dev
  merge "infra/prod-deploy-docs" id: "PR6 merged"
  checkout main
  merge dev id: "PR7 release, owner merges" tag: "v1.0"
```

Rules for every PR: author `3am.mouha`, no AI attribution, Conventional Commits, `npm run lint`, `typecheck`, `test` and `build` green. The assistant may merge into `dev`, and only into `dev`, once CI is green and the review agent has no open findings; the release into `main` is merged by the repository owner only.

### 7.3 Timeline

```mermaid
gantt
  title SUNUSOCIAL to production (working days)
  dateFormat YYYY-MM-DD
  axisFormat %d %b
  excludes weekends, 2026-12-25, 2027-01-01

  section Business
  B1 Register sunusocial.sn            :b1, 2026-12-21, 3d
  B2 Orange account and subscription   :b2, 2026-12-21, 2d
  B2b Orange approval and sender name  :crit, b2b, after b2, 8d
  B3 Resend and DNS verified           :b3, after b1, 2d
  B4 Client hands over accounts        :crit, b4, 2026-12-21, 10d

  section Code
  C1 PR1 donor-pays-fees               :c1, 2026-12-21, 1d
  C2 PR2 2 percent commission          :c2, after c1, 1d
  C3 PR3 Orange SMS provider           :c3, after c2, 3d
  C4 PR4 public visitor access         :c4, after c3, 3d
  C5 PR5 payout retry                  :c5, after c4, 2d
  C6 PR6 infra and runbook             :c6, after c5, 1d

  section Tests
  T1 Live test campaign waves A to D   :t1, after c4, 4d
  Orange Money payout check            :t2, after c5, 1d

  section Production
  P1 Production deployment             :crit, p1, after c6 b2b b4 b3 t1 t2, 2d
  P2 Real-money smoke test             :crit, p2, after p1, 1d
  P3 Cleanup and client acceptance     :p3, after p2, 1d
  P4 Release PR and go live            :milestone, m1, after p3, 0d
```

Reading it: the code is about 11 working days; the critical path is **Orange approval and the client's account handover**, not the code. Optimal go-live is about three weeks out (around 2027-01-11). A realistic window is 2027-01-11 to 2027-01-22 if the client takes longer than ten working days to hand over accounts or Orange's approval slips. Every day the domain registration or the client's answers are late moves the go-live by a day.
