# Deployment runbook

How to put SUNUSOCIAL into production, run it, and roll it back. Written for someone who has never worked on the project. What is still open before launch is in `PRODUCTION_LAUNCH.md`; the reasons behind the rules are in `DECISIONS.md`.

**⚠ Unverified** marks a step that nobody has run yet against the real service. Check it as you go, then remove the mark.

## 1. What runs where

| Piece | Service | Content |
|---|---|---|
| Backend | One Convex deployment | Database, files, functions, scheduled jobs, NabooPay webhook |
| Main site | Vercel project `sunusocial` | Visitors, donors, structures, hospitals |
| Moderation site | Vercel project `sunusocial-moderation` | Same repository, moderators only |
| Payments | NabooPay | Checkouts, and payouts from SUNUSOCIAL's merchant account |
| SMS | Orange SMS API | Sign-in codes, notifications, blood alerts |
| Email | Resend | Password links, organisation notifications |

Both sites talk to the same Convex deployment. Moderation is separated by host name (`proxy.ts`): a host starting with `moderation.`, or a deployment built with `MODERATION_ONLY=1`, serves the moderation app and nothing else. Every other host answers 404 for moderation pages.

## 2. Before any command: which deployment am I touching?

**The word "prod" is a trap.** In the team's current Convex project, the CLI calls the **test** deployment (`fortunate-barracuda-127`) "prod". It is not SUNUSOCIAL's production, but it holds live NabooPay keys. `peaceful-guineapig-563` is a developer's personal deployment. The real production is a **new** deployment, in a new project under the client's Convex team.

- Name the deployment in full: `--deployment <name>`, not `--prod`, for `convex env`, `run`, `data`, `logs` and `export`.
- `npx convex deploy` has no such option. With `CONVEX_DEPLOY_KEY` set, it goes to the deployment that the key belongs to, **without asking for confirmation**. Without a key, it goes to the default production deployment of the project in `CONVEX_DEPLOYMENT`, which in a developer's folder is the **test** one. For production, always use a key, as described in section 4.4, and start with `--dry-run`.
- Without an option, the other commands act on the deployment in `CONVEX_DEPLOYMENT` (`.env.local`), normally your personal dev one. In a fresh clone there is none, and they stop. **A deploy key left in the shell or in `.env.local` wins over that: every unnamed command, `npx convex dev` included, would then act on production.** Never write the key in a file, and unset it as soon as the deploy is done.
- `npx convex deployment select` refuses production deployments. Do not look for a way around it: name the deployment instead.
- `npx vercel` acts on the project linked in `.vercel/`. Read `projectName` in `.vercel/project.json` first.
- `npx convex env list --names-only` lists the variables without their values. Never paste values into a chat, a ticket or a commit.

**Folder.** Run the commands from a checkout of the repository where `npm ci` has been run, so that they use the Convex CLI version of the project.

**Shell.** In Git Bash, if a command that should ask a question seems to hang, it is reading its input as text: see 4.3 step 3. Type the commands of this document in Git Bash (Windows) or a macOS or Linux terminal. Windows PowerShell 5.1 removes the inner quotes of JSON arguments such as `'{"name": "…"}'`, and the command fails. If you must use it, write each inner quote as `\"`: `npx convex run f:g '{\"name\": \"…\"}'`.

## 3. Accounts to have first

All of them belong to SUNUSOCIAL (`PRODUCTION_LAUNCH.md` section 1b). Nothing from the test setup is reused.

| Account | What you need from it | Status of our knowledge |
|---|---|---|
| Domain `sunusocial.sn` | Access to its DNS records | ⚠ Not registered yet |
| Convex team | A new project and its production deployment | |
| Vercel team | Two projects | |
| NabooPay merchant | Verified account, two keys (one with the `checkout` scope, one with **both** `payout` and `read`), a webhook secret, a funded `main` account | Tested with the team's account only |
| Orange developer | SMS subscription for Senegal, client id and secret, an SMS bundle, the approved sender name | ⚠ No real SMS sent yet |
| Resend | A verified sending domain and an API key | ⚠ No real email sent yet |
| GitHub | Access to the repository, and who owns it | To confirm |

People to name before starting: who holds each account, who the first moderator is (name, email, mobile number), and who can approve a rollback.

## 4. Set up production

Work from a **clean checkout of the commit to release**, never from a working copy: a local change (a test amount, for example) would go live without anyone seeing it.

```bash
git clone <repo-url> sunusocial-release && cd sunusocial-release
git checkout <release commit> && git status --short     # must print nothing
npm ci
npm run lint && npm run typecheck && npm test
```

The order below matters: the first deploy starts the scheduled jobs, and with `APP_ENV=production` they fail until the payment, SMS and email settings exist.

### 4.1 Create the Convex project

1. In the client's Convex team, create a project in the dashboard. Note the team and project slugs (they are in the dashboard's address), and the name of its **production** deployment: `<PROD>` below.
2. Copy its two addresses from the dashboard, since they can include a region: `https://<PROD>…convex.cloud` (functions) and `https://<PROD>…convex.site` (webhook).

### 4.2 Collect the provider settings

Do this before the first deploy. Keep the values in a password manager until 4.3; do not write them in a file of the checkout.

**NabooPay**

1. Dashboard → Settings → Integration: create two keys.

   | Key | Scopes | Why |
   |---|---|---|
   | `NABOOPAY_CHECKOUT_KEY` | `checkout` | Create, read and cancel payments |
   | `NABOOPAY_PAYOUT_KEY` | `payout` **and** `read` | `payout` sends and reads payouts. The app also reads the account balance before every send, and `payout` alone does not allow it: **without `read`, no structure and no refund is ever paid** |

   ⚠ The scopes come from NabooPay's documentation. Step 4.6 checks them.
2. Register the webhook, version **v2**, on `https://<PROD>…convex.site/payments/naboopay/webhook`, and note its secret. The address only answers after 4.4.
3. Fund the `main` account: payouts leave from it.

An organisation that NabooPay has not verified is limited to 200,000 XOF per month. A payout above 2,000,000 XOF goes to their manual review.

**Orange SMS**

1. In the Orange developer portal, open the application ("MyApps") subscribed to the SMS API for Senegal, buy a bundle, and note the client id and secret.
2. Leave `ORANGE_SMS_SENDER_NAME` unset until Orange has approved the name: an unapproved name is refused.

There is no automatic alert when the bundle runs low. Look at the balance in the portal, and for `Orange SMS send answered 403` in the logs.

**Resend**

1. Add the sending domain and copy its DNS records exactly. Resend recommends a subdomain (for example `notifications.sunusocial.sn`); verification can take from minutes to 72 hours. Wait until the domain is verified.
2. Create an API key, and choose `EMAIL_FROM`. The address must belong to the verified domain: if only the subdomain is verified, send from the subdomain.

### 4.3 Set the Convex variables

Use your normal login here, not a deploy key: `echo ${CONVEX_DEPLOY_KEY:+set}` must print nothing. The clone does not need to be attached to a project, because every command names the deployment.

1. Log in with an account of the client's team that has access to its production: `npx convex login`. If this computer is logged in to another account, run `npx convex logout` first.
2. `npx convex env list --names-only --deployment <PROD>` must say "No environment variables set". If it lists any, you are on another deployment: stop.
3. Set `APP_ENV` to `production` first (see the warning in section 6), then every other required variable of section 5 that is marked "Convex", except `SITE_URL` and the sign-in keys (step 5). `npx convex env set NAME --deployment <PROD>` asks for the value, which keeps secrets out of the shell history. If Git Bash shows no question, paste the value, press Enter, then Ctrl+D.
4. `OTP_HASH_SECRET`: generate it with `openssl rand -hex 32`. Never copy it, or the sign-in keys, from another deployment.
5. Sign-in keys: `npx @convex-dev/auth --deployment-name <PROD> --web-server-url https://sunusocial.sn` (this tool only knows `--deployment-name`). It sets `SITE_URL`, `JWT_PRIVATE_KEY` and `JWKS`. It may then show code for files that already exist and ask "Ready to continue?": there is nothing to add. Check that `git status` is still clean. ⚠ Unverified on a new deployment.
6. List the names again and compare them with section 5. Check two values: `npx convex env get APP_ENV --deployment <PROD>` prints `production`, and `SITE_URL` is `https://sunusocial.sn`, without a trailing slash.

### 4.4 Deploy Convex

`npx convex deploy` reaches production with a **production deploy key**, set only in the shell that deploys. ⚠ Unverified: read in the source of the Convex CLI 1.52.0, not run yet on a new project.

1. In the Convex dashboard, open the production deployment, then its settings, and generate a production deploy key. Name it after the release. The key is a secret that gives control of production: keep it in the password manager, never in `.env.local`, a commit or a chat.
2. Put it in the shell without showing it or leaving it in the history. Type the first line alone, paste the key when it waits, and press Enter.

   Git Bash, macOS or Linux:

   ```bash
   read -rs CONVEX_DEPLOY_KEY
   export CONVEX_DEPLOY_KEY
   case "$CONVEX_DEPLOY_KEY" in prod:*"|"*) echo "${CONVEX_DEPLOY_KEY%%|*}";; *) echo "Not a production deploy key";; esac
   ```

   Windows PowerShell:

   ```powershell
   $secret = Read-Host "Deploy key" -AsSecureString
   $env:CONVEX_DEPLOY_KEY = [System.Net.NetworkCredential]::new("", $secret).Password
   if ($env:CONVEX_DEPLOY_KEY -like "prod:*|*") { $env:CONVEX_DEPLOY_KEY.Split("|")[0] } else { "Not a production deploy key" }
   ```

   The last line must print `prod:<PROD>`; it never shows the secret part. If it prints "Not a production deploy key" or another name, remove the key as in step 5, then paste the right one.

3. Try it without changing anything: `npx convex deploy --dry-run`. Under "Deploying code to deployment:", it must show `Production`, the client's team and project, and the address of `<PROD>`. It then says "Would have deployed Convex functions to" that address. If anything differs, go to step 5 and stop.
4. `npx convex deploy`. It shows the same target and starts at once: it never asks you to confirm the target. It only stops to ask about slow or destructive index and schema changes; if it does, answer no and ask the technical team.
5. Remove the key from the shell, even if the deploy failed, then close the window:

   ```bash
   unset CONVEX_DEPLOY_KEY
   ```

   ```powershell
   Remove-Item Env:CONVEX_DEPLOY_KEY; Remove-Variable secret
   ```

6. Back to the normal login: `npx convex data --deployment <PROD>` lists the tables. `npx convex logs --deployment <PROD> --history 50 --success` shows the scheduled jobs; without `--success`, runs that went well are not listed. A healthy result has a "Function executed" line for `payouts:drainNext` about every 30 seconds, and no error. It keeps following the logs until Ctrl+C.
7. The webhook refuses an unsigned call: `curl -i -X POST https://<PROD>…convex.site/payments/naboopay/webhook -d '{}'` answers `401`.

Delete the key in the dashboard when the release is finished, and create a new one for the next release.

Never run `seed:run` there. It is refused when `APP_ENV=production`.

### 4.5 Vercel

Create two projects from the repository, with the same framework preset (Next.js) and the default build command.

| | Main | Moderation |
|---|---|---|
| Domain | `sunusocial.sn` | `moderation.sunusocial.sn` |
| `NEXT_PUBLIC_CONVEX_URL` | production `.convex.cloud` address | same |
| `NEXT_PUBLIC_WHATSAPP_NUMBER` | if known | same |
| `MODERATION_ONLY` | **never** | `1` |

- Set the variables for the Production environment, in the project settings, **before** deploying: they are read when the site is **built**. After changing one, deploy again. Do not give previews the production Convex address.
- With a `moderation.` domain, the host name alone is enough. `MODERATION_ONLY=1` also covers the project's own `*.vercel.app` address, which would otherwise serve the main site.
- Vercel shows the DNS records to add for each domain (Settings → Domains). Copy them exactly.
- **The GitHub integration has only built previews so far.** Do not assume that a merge updates production: deploy from the clean checkout, once per project.

Log in first with `npx vercel login`, with an account of the client's team. If `link` offers to pull environment variables, answer no: the build uses the ones of the project.

```bash
npx vercel link            # choose the main project, then check projectName in .vercel/project.json
npx vercel deploy --prod
npx vercel link            # choose the moderation project, and check again
npx vercel deploy --prod
```

### 4.6 Check that payouts can work

Before any real donation, prove that the payout key can read the balance. This only reads; it sends nothing:

```bash
npx convex run payouts:dailyLedgerCheck '{}' --deployment <PROD>
```

- `balance` is the amount of the `main` account: the key is right.
- `balance: null`: the app cannot read it. Look at the logs for the reason. `403` means that the key lacks the `read` scope: create a new key with `payout` and `read`, set it, and run the check again. Do not go further before it passes.

If the balance becomes unreadable later, payouts wait in the queue, and moderators get one message after about 10 minutes of failed tries. The `payout` scope itself is only proven by the first real payout (4.8).

### 4.7 First moderator

```bash
npx convex run admin:createModerator '{"name": "<name>", "email": "<email>", "phone": "+221XXXXXXXXX"}' --deployment <PROD>
```

The person receives a link, valid 30 minutes, to choose a password. ⚠ Unverified: this is the first real email. Every login then sends a code to that phone, so a wrong number locks the account. There is no public moderator sign-up.

### 4.8 Smoke test (real money, small amounts)

Agree on the amounts and the phones first. Stop at the first failure.

1. `/`, `/causes` and `/don-de-sang` load without an account. `/profil`, `/sang`, `/structure` and `/hopital` ask for login. `/moderation` is a 404 on the main site.
2. On the moderation site, the moderator logs in with the SMS code. ⚠ Unverified: this is the first real SMS. Check on the phone that it arrives, with correct accents, as a single message, then look at what the Orange portal billed. `/causes` is not served there.
3. Donor sign-up with a real SMS code.
4. Structure sign-up, with its document: the upload only works from the exact `SITE_URL` address. Its payout number is a **Wave** number. The moderator approves it, then two causes that end when their goal is reached, with a goal just under the net of the minimum donation (for example 450 for 500 sent), so that one donation closes each, and a third one with a larger goal, for the refund.
5. A donation of the minimum amount: the payment page opens, the donation is confirmed, and the cause shows the net amount (475 for 500 sent).
6. The release that follows, within a minute or so, to the **Wave** number. Then change the structure's account to an **Orange Money** number different from the donor's, approve the change, and do a second donation and release. ⚠ Orange Money payouts are unverified: the only one tried stayed in review.
7. One refund: a donation to the third cause, which stays open, a refund request by the donor, and the moderator's approval.
8. `/versements` on the moderation site is empty, and the logs show no error.

Then remove the test cause and accounts, or keep them if the money must stay traceable.

## 5. Environment variables

Read from the code on 2026-12-23. "Convex" is set with `npx convex env set`, "Vercel" in the settings of the project named, and is fixed at build time.

### Required in production

| Variable | Where | Without it | Provided by |
|---|---|---|---|
| `APP_ENV` = `production` | Convex | Treated as `development`: see section 6 | Us |
| `PAYMENT_PROVIDER` = `naboopay` | Convex | Default `mock`, refused in production | Us |
| `NABOOPAY_CHECKOUT_KEY` | Convex | No donation can start | Client, NabooPay: scope `checkout` |
| `NABOOPAY_PAYOUT_KEY` | Convex | No payout or balance check. The same if it lacks `read` | Client, NabooPay: scopes `payout` and `read` |
| `NABOOPAY_WEBHOOK_SECRET` | Convex | Payment confirmations are refused | Client, NabooPay |
| `SMS_PROVIDER` = `orange` | Convex | Default `console`, refused in production | Us |
| `ORANGE_SMS_CLIENT_ID`, `ORANGE_SMS_CLIENT_SECRET` | Convex | No SMS, so no sign-up and no organisation login | Client, Orange |
| `RESEND_API_KEY`, `EMAIL_FROM` | Convex | Emails fail, including moderator invitations | Client, Resend |
| `SITE_URL` | Convex | No password link, no upload, no payment return page | Us, the main address, no trailing slash |
| `MODERATION_SITE_URL` | Convex | Falls back to `SITE_URL`: moderators get a dead link | Us, the moderation address |
| `JWT_PRIVATE_KEY`, `JWKS` | Convex | Nobody can sign in | Generated (4.3) |
| `OTP_HASH_SECRET` | Convex | Codes fail in production | Generated (4.3) |
| `NEXT_PUBLIC_CONVEX_URL` | Vercel, main and moderation, at build | The site has no backend | Convex dashboard |

### Optional

| Variable | Where | Default | Use |
|---|---|---|---|
| `MODERATION_ONLY` | Vercel, moderation only, at build | off | `1`: serves the moderation app on any host. Any other value is off |
| `NEXT_PUBLIC_CONVEX_SITE_URL` | Vercel, at build | Derived from `NEXT_PUBLIC_CONVEX_URL` | ⚠ Set it if an organisation's upload fails to find its address |
| `NEXT_PUBLIC_WHATSAPP_NUMBER` | Vercel, at build | WhatsApp buttons hidden | Provided by the board |
| `ORANGE_SMS_SENDER_NAME` | Convex | Orange's default sender | Once approved |
| `SMS_DAILY_CAP` | Convex | 1000 | Codes per 24 h to signed-out people (interim) |
| `MIN_DONATION` | Convex | 500 | Leave unset: see section 6 |
| `PLATFORM_FEE_RATE` | Convex | 0.02 | Leave unset, or equal to the default |
| `MAX_CAUSE_DURATION_DAYS`, `MAX_EXTENSION_DAYS`, `PROOF_DUE_DAYS`, `MIN_PROOF_ITEMS`, `SESSION_TOTAL_DAYS` | Convex | 30, 30, 7, 5, 7 | Product rules (`DECISIONS.md` §3) |
| `PAYOUT_REVIEW_ALERT_DAYS` | Convex | 3 | Days in NabooPay review before moderators are reminded (interim) |
| `REQUIRE_PHASE2_BEFORE_PAYOUT` | Convex | `false` | Read, but nothing uses it yet (DT-31) |

### Not for production

| Variable | Use |
|---|---|
| `CONVEX_DEPLOYMENT` | Read by the Convex CLI on a developer's machine, to choose the target. The app does not read it |
| `CONVEX_DEPLOY_KEY` | Secret of the person who deploys, read by the Convex CLI only. Set in the shell for the time of a deploy (4.4), never in a file, in Convex or in Vercel |
| `MOCK_PAYOUT_MODE`, `_BALANCE`, `_ORDERS`, `_GET_STATUS`, `_LIST_MODE`, `_RECONCILE_AMOUNT`, `_RECONCILE_STATUS`, `_RECONCILE_DECOY_AMOUNT` | Simulated payouts, read by the mock provider only |
| `E2E_DONOR_PHONE`, `E2E_DONOR_PASSWORD`, `E2E_CAUSE_ID`, `E2E_BROWSER_CHANNEL`, `CI` | Playwright tests |
| `CONVEX_SITE_URL`, `NODE_ENV` | Set by Convex and Next.js. Do not set them |

## 6. Things that have already caused trouble

- **Without `APP_ENV=production`, a missing setting is not refused.** The app silently falls back to simulated payments, prints SMS codes and emails in the logs instead of sending them, and uses a public development key for the codes. `seed:run` is also allowed. Nothing on screen says so. Check it after every environment change: `npx convex env get APP_ENV --deployment <PROD>`.
- **The browser only knows the default product rules.** It cannot read Convex variables, so a different `MIN_DONATION` or `PLATFORM_FEE_RATE` makes the form disagree with the server. To change a rule, change its default in `lib/config.ts` and release. Do not set these on Vercel: they would not reach the browser.
- **Organisation sign-up uploads only work from `SITE_URL`**, exactly. An alias of the site loads, but the upload is refused.
- **Order: Convex first, then Vercel.** A new site needs the new functions, and the old site must keep working with them for the few minutes in between.
- **Deploy while no payout is being sent.** On `/versements`, nothing should show "Envoi en cours". Otherwise wait a minute: a payout normally takes seconds.
- **Deploying to a deployment with live keys can move money.** The scheduled jobs start at once and send whatever is queued. Look at the payouts first: `npx convex data payouts --deployment <name>`.

## 7. Releasing a new version

1. The change is merged and CI is green. Production is released from `main`, which only the repository owner merges into.
2. Take a backup: `npx convex export --deployment <PROD> --include-file-storage --path <existing folder outside the repository>`. It holds personal and health data: store it encrypted and delete it when it is no longer needed.
3. Clean checkout (section 4), then look at the payouts (section 6).
4. Deploy Convex with a deploy key (all of 4.4, dry run and removal of the key included), then the main site, then the moderation site (4.5).
5. Check the public pages, one login on each site, `/versements`, and the logs for ten minutes (command in 4.4, step 6).

## 8. Rolling back

- **A site only:** `npx vercel link` to choose the project, then `npx vercel rollback <previous deployment URL>`. It is immediate, but it does not restore variables, and later deployments may no longer take the domain automatically until you promote one.
- **The functions:** check out the previous release in a clean folder, run `npm ci`, and deploy it as in 4.4, with a deploy key. ⚠ Unverified. Convex refuses a schema that no longer fits the stored data, so a release that added required fields cannot simply be undone: fix forward instead.
- **Never go back before commit `6b969c9`.** Older versions could send a payout twice after a timeout.
- **Money problem:** to stop payouts at once, remove `NABOOPAY_PAYOUT_KEY` in Convex. The worker can then no longer read the balance, so it sends nothing and queued payouts wait; moderators get the "solde illisible" message. A payout already being sent is not stopped, and payouts cannot be checked with NabooPay until the key is back. ⚠ Unverified as a procedure.
- **Data:** a restore replaces recent donations with older ones, while the money has really moved. Do not restore without comparing with NabooPay first.

## 9. A payout is stuck

**One rule before anything else: never send the money by hand from the NabooPay dashboard for a payout that exists in the app, whatever its status.** The app does not know about a manual send, so it can pay the same person a second time. A payout is only ever sent again with "Relancer". If "Relancer" is not available, the answer is to ask, not to pay.

Moderators see payouts on `/versements` and get a message when one needs them. The full rules are in `DECISIONS.md` DT-4.

| On screen | Meaning | What to do |
|---|---|---|
| En file d'attente | Not sent yet. It waits for its turn, for the balance, for an account change to be approved, or for NabooPay to answer | Nothing, or remove the cause: fund the `main` account, decide on the account change. If moderators got the "solde illisible" message, run the check of section 4.6 |
| Envoi en cours | A request is on its way | Wait. If it stays more than 25 minutes, read the logs |
| En vérification chez NabooPay | Their manual review | Wait. After 3 days moderators are reminded to contact NabooPay |
| Résultat inconnu | **The money may have left** | "Vérifier". If nothing changes, write to NabooPay support |
| Échoué, and "Relancer" can be used | Our records say that nothing was paid | Fix the cause (number, account), then "Relancer" with a reason. NabooPay is asked again before anything is sent |
| Échoué, and "Relancer" is locked | **Not proof that nothing was paid.** The line above the buttons says why | See the next table |
| Section "Signalés comme possibles doubles paiements" | Paid, and another send may have paid too | Write to NabooPay support with every reference of the history. The payout leaves the section by itself if the other send turns out dead |
| Message "n'a pas pu être enregistré" | A send whose result could not be written in our books | Read the Convex logs and fix the data. The next check concludes by itself |

Why "Relancer" is locked:

| Message on the card | What to do |
|---|---|
| "Relance possible 5 minutes après le dernier envoi" | Wait |
| "Un changement du compte de réception attend votre décision" | Approve or refuse the change first |
| "La dernière vérification n'a pas pu confirmer…" | "Vérifier" again. If it stays the same, write to NabooPay support |
| "Rien ne prouve que ce versement n'a pas été payé" | Write to NabooPay support, then record their answer (below) |
| "Les dons concernés ont changé" | The donations no longer add up to this amount. The technical team looks at the payout and its donations before anyone acts |

When NabooPay support has answered **in writing**, record it. This sends no money. `amount` and the last four digits of the number protect against a wrong id.

```bash
# They confirm that nothing was paid: a moderator can then use "Relancer"
npx convex run payouts:settleFromSupport '{"payoutId": "<payout id>", "amount": <amount>, "phoneEnding": "<last 4 digits>", "outcome": "not_paid", "reference": "<ticket>"}' --deployment <PROD>

# They confirm that it was paid, with their order id
npx convex run payouts:settleFromSupport '{"payoutId": "<payout id>", "amount": <amount>, "phoneEnding": "<last 4 digits>", "outcome": "paid", "orderId": "<order id>", "reference": "<ticket>"}' --deployment <PROD>
```

If NabooPay's API cannot show the order, the command refuses. Add `"unreadableOrder": true` only if support's answer names that exact order.

## 10. After launch

1. **Settle the test deployment first.** It holds real payouts, one of them in review at NabooPay since 19 November. Export it, and close every open payout and held donation before deleting anything.
2. Delete the test Convex deployment and the test Vercel projects. Deletion is permanent.
3. Revoke the test NabooPay keys and its webhook, and every credential the team has seen: NabooPay, Orange and Resend keys, Convex deploy keys (production ones included), Vercel tokens.
4. To rotate a production secret, create the new one, set it in Convex, test, then revoke the old one. A production deploy key is set nowhere: delete it in the dashboard after each release, and at once if it may have been seen. A new `NABOOPAY_WEBHOOK_SECRET` refuses payment confirmations until both sides match. A new `JWT_PRIVATE_KEY` and `JWKS` signs everyone out, and a new `OTP_HASH_SECRET` voids the codes already sent.
5. Give the client the list of accounts, their owners and the recovery contacts.

## Sources

Convex: [CLI](https://docs.convex.dev/cli), [backup and restore](https://docs.convex.dev/database/backup-restore), [Convex Auth manual setup](https://labs.convex.dev/auth/setup/manual). Vercel: [instant rollback](https://vercel.com/docs/instant-rollback), [custom domains](https://vercel.com/docs/domains/working-with-domains/add-a-domain). Resend: [add a domain](https://resend.com/docs/add-a-domain), [verification problems](https://resend.com/docs/knowledge-base/what-if-my-domain-is-not-verifying). NabooPay: `.claude/skills/naboopay` and `ARCHITECTURE.md` §3.4. Orange: `PRODUCTION_LAUNCH.md` section 3.
