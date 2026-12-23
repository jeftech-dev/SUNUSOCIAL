# SUNUSOCIAL — Database Schema

| | |
|---|---|
| **Database** | Convex (document database). The shapes below are the logical model; the authoritative source is `convex/schema.ts` |
| **Naming convention** | Tables: plural `camelCase` (`causes`, `bloodAlerts`). Fields: `camelCase`. IDs: Convex `Id<"table">`. Amounts: integer **FCFA**. Timestamps: epoch ms (`number`) |
| **Last Updated** | 31 October 2026 (rev. 3: `donations.lateRefundFlaggedAt` and the `donation_late_refund` notification, DB-18). Reflects `DECISIONS.md`: NabooPay API v2 with funds held in the app ledger, SMS codes, payout worker, extensions, activity log |

> Convex documents are typed through `defineSchema` / `defineTable` with `v.*` validators. The "Type / Constraints" columns describe those validators. Foreign keys are `v.id("table")` references. There is no SQL-level cascade: deletes and state transitions are handled in mutations.

> **Auth tables.** Convex Auth (`@convex-dev/auth`) adds its own tables through `...authTables` (`authAccounts`, `authSessions`, `authRefreshTokens`, `authVerificationCodes`, …). Password hashes live in `authAccounts.secret`, managed by the library, and **never** on `users`. The `users` table below *extends* the Convex Auth users table.

## Tables

### users
The base account. Data specific to structures and hospitals lives in `structures`; donor preferences live in `donorProfiles`.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `_id` | Id<"users"> | PK | Convex id |
| `role` | string | `donor`\|`structure`\|`hospital`\|`moderator` | Account type. Set server-side only |
| `name` | string | required | Full name (donor) or the responsible person's name |
| `phone` | string | E.164; unique for donors | Donor login identifier; the responsible's phone for organisations |
| `email` | string | unique when present | Login identifier for organisations, hospitals and moderators |
| `structureId` | Id<"structures"> | optional | Set for `structure`/`hospital` accounts |
| `phoneVerifiedAt` | number | required for donors, structures and hospitals | Set when the signup SMS code to `phone` is verified (DB-7, DT-33) |
| `disabled` | boolean | default false | Account blocked by a moderator |
| `createdAt` | number | required | Epoch ms |

### otpCodes
SMS one-time codes (DT-2).

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `purpose` | string | `donor_signup`\|`org_contact`\|`login_2fa`\|`password_reset`\|`payout_number` | |
| `phone` | string | E.164 | Where the code was sent |
| `userId` | Id<"users"> | optional | Set for `login_2fa` only: signup codes come before the account |
| `sessionId` | Id<"authSessions"> | optional | For `login_2fa`: the session the code unlocks |
| `codeHash` | string | required | HMAC-SHA256 of purpose, phone and code, keyed with `OTP_HASH_SECRET`. The plaintext is never stored |
| `attempts` | number | max 5 | Failed attempts so far |
| `expiresAt` | number | now + 10 min | |
| `usedAt` | number | optional | |
| `sendFailedAt` | number | optional | The SMS did not go out: this code cannot be used, the previous one still can (DT-2) |

`authSessions` is extended with `mfaVerifiedAt?: number`. `requireRole()` rejects sessions of structures, hospitals and moderators until it is set. Sessions last at most 7 days (DB-8).

### passwordResets
Single-use email reset tokens for **organisations** (DT-15). Donors reset with an SMS code (`otpCodes`, purpose `password_reset`).

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `userId` | Id<"users"> | FK | |
| `tokenHash` | string | required | |
| `expiresAt` | number | now + 30 min | |
| `usedAt` | number | optional | |

### donorProfiles
Donor-only preferences, including the **opt-in** blood profile (health data, off by default).

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `userId` | Id<"users"> | FK, unique | Owner |
| `bloodOptIn` | boolean | default false | Whether the donor receives blood alerts |
| `bloodType` | string | optional; `A+`…`O-` or `unknown` | Blood group |
| `region` | string | optional; from `lib/geo.ts` | Senegalese region |
| `commune` | string | optional; from `lib/geo.ts` | Commune within the region |
| `smsOptIn` | boolean | default false | SMS preference (used once SMS is enabled) |
| `updatedAt` | number | required | Last edit |

### structures
Organisations and hospitals. A hospital is a structure whose `type` is "Hôpital (don de sang)".

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `name` | string | required | Organisation name |
| `type` | string | enum | Orphelinat\|Pouponnière\|Foyer\|Centre pour handicapés\|Prison pour femmes\|Hôpital (don de sang)\|Autre |
| `region` | string | from `lib/geo.ts` | |
| `commune` | string | from `lib/geo.ts` | |
| `contactName` | string | required | Responsible person |
| `phone` | string | E.164 | Responsible's phone |
| `email` | string | required | Professional email |
| `receiptNo` | string | optional | Récépissé or agrément number |
| `receiptFileId` | Id<"_storage"> | required | Uploaded document. **Moderators only** |
| `payout` | object | required for structures; absent for hospitals | `{ method: "orange_money"\|"wave", accountNumber (E.164), holderName (the responsible), phoneVerifiedAt, verifiedAt?, verifiedBy? }`. The number is verified by SMS code (DT-5) |
| `payoutPending` | object | optional | A requested change to the payout account, waiting for moderator review. While it is set, payouts are blocked |
| `status` | string | `pending`\|`approved`\|`refused` | Validation state (documents + payout account, DB-3) |
| `refusalReason` | string | optional | Shown to the structure if refused |
| `suspendedAt` | number | optional | Set by an auto-suspension (missed proof deadline); cleared by a moderator |
| `onboardingPhase` | number | `1`\|`2`, default 1 | Phase 2 collects the full structure profile (fields pending the board, DT-31) |
| `profileCompletedAt` | number | optional | When phase 2 was completed and validated |
| `createdAt` | number | required | |

### causes
| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `structureId` | Id<"structures"> | FK | Owner |
| `title` | string | required | |
| `description` | string | required | |
| `category` | string | `Santé`\|`Alimentation`\|`Matériel` | |
| `bannerFileId` | Id<"_storage"> | required | Banner image |
| `endType` | string | `date`\|`goal` | Kind of end condition |
| `goalAmount` | number | integer > 0 | Target in FCFA, compared with `raised` (net received) |
| `deadline` | number | **required for every cause**; ≤ submission + 30 days | Release happens at the goal or this date, whichever comes first (DB-5, DB-11). Moved only by an approved extension |
| `extensionCount` | number | default 0 | Approved extensions so far |
| `urgency` | string | `normal`\|`urgent` | |
| `raised` | number | default 0 | FCFA received by the structure, i.e. the sum of `net` (denormalised from held/released donations) |
| `donorCount` | number | default 0 | Distinct donors, incremented only on a donor's first confirmed gift |
| `status` | string | `pending_review`\|`active`\|`refused`\|`withdrawn`\|`closed`\|`deleted` | Lifecycle (DT-8) |
| `refusalReason` | string | optional | Shown to the structure |
| `featuredAt` | number | optional | Set when a moderator picks the cause as "Coup de cœur" (DB-6). At most one active cause has it set |
| `submittedAt` | number | required | The "Soumise" step on the timeline |
| `approvedAt` | number | optional | |
| `closedAt` | number | optional | |
| `fundsReleasedAt` | number | optional | Set once, when the lump-sum payout is made (idempotency guard) |
| `releasePayoutId` | Id<"payouts"> | optional | The lump-sum release payout |

### donations
| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `causeId` | Id<"causes"> | FK | |
| `donorId` | Id<"users"> | FK | Tied to a known phone number |
| `amount` | number | integer ≥ `MIN_DONATION` | Gross FCFA |
| `fee` | number | NabooPay's actual `fees` once paid (3% estimate before) | NabooPay fee |
| `platformFee` | number | default 0 | SUNUSOCIAL commission: `round(amount × PLATFORM_FEE_RATE)`, 2 % (board 15/12/2026) |
| `net` | number | `amount − fee − platformFee` | What the structure receives |
| `method` | string | `orange_money`\|`wave` | No card |
| `provider` | string | `naboopay`\|`mock` | |
| `providerTxnId` | string | optional; unique once set | The NabooPay `order_id`, stored **before** the redirect. The donation row is created first (its id builds `success_url`), then the `order_id` is set. Idempotency key for webhooks and status checks |
| `paidMethod` | string | optional | NabooPay `selected_payment_method`. A refund is sent back on this method |
| `status` | string | `pending`\|`held`\|`released`\|`refunded`\|`failed` | `failed`: NabooPay refused the checkout, or the payment was abandoned and cancelled after 2 h |
| `lateRefundFlaggedAt` | number | optional | Set when the payment was confirmed after its cause stopped being `active` (DB-18, DT-7). The donation is not counted in the cause's `raised`/`donorCount`; it stays `held` until the payout worker (Sprint 6) refunds its `net` automatically |
| `refundQueuedAt` | number | optional | Set when a refund payout of this donation is queued (moderator approval, deletion with refund, late payment). The donation stays `held` until the payout lands, so every release sum and completion skips it: the same money is never refunded and released |
| `createdAt` | number | required | |

### refundRequests
Possible while the donation is `held`.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `donationId` | Id<"donations"> | FK, unique | |
| `donorId` | Id<"users"> | FK | |
| `reason` | string | required, ≥ 5 chars | The donor's reason |
| `status` | string | `pending`\|`refunded`\|`rejected` | Moderator decision (final) |
| `receivingPhone` | string | E.164 | Defaults to the donor's verified phone |
| `refundAmount` | number | optional | The donation's **net** amount (DB-13) |
| `payoutId` | Id<"payouts"> | optional | The refund payout |
| `decidedBy` | Id<"users"> | optional | Moderator |
| `createdAt` | number | required | |

### proofs
The reception dossier: at least 5 items, plus a report and a spend breakdown.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `causeId` | Id<"causes"> | FK, unique | One dossier per cause |
| `structureId` | Id<"structures"> | FK | |
| `report` | string | required, ≥ 10 chars | Written "compte rendu" |
| `spend` | array | required | `[{ label, amount }]` breakdown of how the funds were used |
| `status` | string | `submitted`\|`validated`\|`escalated` | Moderation state |
| `dossierFlags` | array<string> | default [] | Flags on the whole dossier, e.g. spend total vs. net received |
| `validatedAt` | number | optional | |
| `createdAt` | number | required | |

### proofDeadlines
Created whenever funds reach a structure: on release (DT-25) and on a deletion payout.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `causeId` | Id<"causes"> | FK, unique | |
| `structureId` | Id<"structures"> | FK | |
| `reason` | string | `release`\|`deletion_payout` | |
| `dueAt` | number | + 7 days | Moved only by an approved delay (sursis) |
| `enforced` | boolean | always `true` | Every funded cause owes a proof (DB-12) |
| `metAt` | number | optional | Set when the proof is validated |

### proofItems
Individual items in a dossier, stored separately so each can be flagged on its own.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `proofId` | Id<"proofs"> | FK | |
| `kind` | string | `photo`\|`video`\|`invoice`\|`delivery_note` | |
| `fileId` | Id<"_storage"> | required | Images and PDFs ≤ 5 MB; video ≤ 50 MB / 90 s |
| `caption` | string | optional | |
| `supplier` | string | optional | For invoices and delivery notes |
| `ref` | string | optional | Document reference (checked for reuse) |
| `lines` | array | optional | `[{ label, amount }]` for invoices |
| `durationSec` | number | optional | For video |
| `phash` | string | optional | 64-bit dHash, hex-encoded (photos only) |
| `exifTakenAt` | number | optional | EXIF `DateTimeOriginal` |
| `flagged` | boolean | default false | Auto-flagged as suspicious (DT-13) |
| `flagReason` | string | optional | Why it was flagged (in French) |

### deletionRequests
| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `causeId` | Id<"causes"> | FK | |
| `structureReason` | string | required, ≥ 5 chars | The structure's motivation |
| `status` | string | `pending`\|`approved`\|`maintained` | Moderator decision |
| `fundOutcome` | string | optional; `refund`\|`payout` | What happens to the funds collected |
| `moderatorReason` | string | optional, ≥ 10 chars | Shown to the structure and the donors |
| `decidedBy` | Id<"users"> | optional | |
| `createdAt` | number | required | |

### payouts
Every outgoing transfer (structure releases and donor refunds), processed **one at a time** by the payout worker (DT-4).

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `kind` | string | `release`\|`refund` | |
| `targetId` | string | required | Cause id (release) or refund-request id (refund) |
| `amount` | number | integer > 10 | Net amount sent |
| `method` | string | `orange_money`\|`wave` | |
| `phone` | string | E.164 | Recipient wallet |
| `name` | string | required | Recipient name |
| `status` | string | `queued`\|`sending`\|`completed`\|`pending_review`\|`unknown`\|`failed` | `pending_review`: over 2,000,000 XOF, under NabooPay review. `unknown`: timeout or 5xx, must be reconciled and never resent blindly |
| `providerOrderId` | string | optional | NabooPay payout `order_id` |
| `attempts` | number | default 0 | `409` answers in a row; back to 0 on a moderator's retry |
| `error` | string | optional | Last NabooPay error message |
| `createdAt` / `completedAt` | number | | |
| `claimedAt` | number | optional | When the worker last took the row |
| `lastCheckAt` / `lastCheckVerdict` | number / string | optional | Last check with NabooPay: `paid`\|`pending`\|`not_paid`\|`unproven`\|`unreadable` |
| `unresolvedAlertAt` | number | optional | The moderators were told that nobody can conclude about it |
| `unreadableSince` | number | optional | Since when NabooPay cannot be read about it |
| `notBefore` | number | optional | A queued retry waits until then |
| `following` / `followUntil` | true / number | optional | Settled, but its other attempts are still checked (30 days) |
| `strayOrderId` | string | optional | An unexplained paid order already reported |
| `reviewAlertAt` | number | optional | The moderators were reminded that the NabooPay review drags on |
| `duplicateAt` | number | optional | Last reported as a possible double payment. Cleared when every other attempt is proven unpaid |

### payoutAttempts
One row per request sent to NabooPay, never deleted (DT-4). Payouts older than this table get a `legacy` row the first time they are checked or retried.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `payoutId` | Id<"payouts"> | FK | |
| `number` | number | 1, 2, 3… | Order within the payout |
| `amount` / `method` / `phone` | | | What was sent, and where |
| `startedAt` / `endedAt` | number | | |
| `outcome` | string | `sending`\|`completed`\|`pending`\|`failed`\|`refused`\|`conflict`\|`unknown`\|`not_paid` | `refused`: 400, 401, 403 or 429. `not_paid`: confirmed by NabooPay support |
| `orderId` | string | optional | NabooPay `order_id` |
| `checkedAt` | number | optional | When NabooPay was asked for the recorded outcome |
| `error`, `legacy`, `supportReference` | | optional | |

### extensionRequests
Cause-deadline extensions (DB-11) and proof delays, or sursis (DB-12). Each is decided by a moderator (DT-30).

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `kind` | string | `cause_deadline`\|`proof_deadline` | |
| `targetId` | string | required | Cause id, or proofDeadline id |
| `structureId` | Id<"structures"> | FK | |
| `requestedUntil` | number | ≤ current date + 30 days | |
| `reason` | string | required, ≥ 10 chars | The structure's reason |
| `status` | string | `pending`\|`approved`\|`refused` | |
| `moderatorReason` | string | required on refuse | |
| `decidedBy` | Id<"users"> | optional | |
| `createdAt` | number | required | |

### signupUploads
Récépissés / agréments uploaded during an organisation signup, until `registerOrganization` attaches them (DT-33). Rows older than 24 h are abandoned signups: a daily cron deletes them and their files.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `storageId` | Id<"_storage"> | unique | The uploaded file |
| `phone` | string | E.164 | The responsible's phone whose `org_contact` code authorised the upload |
| `createdAt` | number | required | |

### smsQueue
Notification SMS waiting to be sent, one at a time, by `notify.drainSms` (DT-29). A row is deleted just before its send. Sign-in codes never go through it.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `to` | string | E.164 | |
| `text` | string | required | |
| `priority` | number | lowest first | 0 notification, then blood alerts: 1 vitale, 2 urgente, 3 normale |
| `alertId` | Id<"bloodAlerts"> | optional | Blood-alert call: dropped once the alert ends |
| `queuedAt` | number | required | A notification over 1 hour late is dropped |

Indexes: `by_priority`, `by_alert`.

### smsWorker
At most one row, `jobId` (Id<"_scheduled_functions">): the job now sending `smsQueue`.

### rateLimits
Fixed-window counters for rate limits (DT-19): signup uploads per phone, email reset requests, the daily SMS cap.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `key` | string | unique | e.g. `upload:<phone>`, `reset:<email>`, `sms:anonymous` |
| `windowStart` | number | required | Start of the current window |
| `count` | number | required | Hits in the current window |

### notifications
In-app notifications (DT-17).

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `userId` | Id<"users"> | FK | Recipient |
| `kind` | string | enum | `donation_confirmed`\|`donation_late_refund`\|`proof_published`\|`cause_decision`\|`deletion_decision`\|`refund_decision`\|`blood_alert`\|`blood_thanks`\|`account_suspended`\|… |
| `title` | string | required | French |
| `body` | string | required | French |
| `link` | string | optional | Deep link |
| `readAt` | number | optional | |
| `createdAt` | number | required | |

### auditLog
Append-only record of sensitive actions **and donor activity** (DB-9, DT-18). Rows are never edited or deleted; donor login events are purged after 12 months.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `actorId` | Id<"users"> | optional | `null` means a system job (cron, webhook) |
| `action` | string | required | e.g. `auth.signup`, `auth.login`, `donation.create`, `donation.paid`, `profile.update`, `refund.request`, `structure.approve`, `cause.refuse`, `extension.decide`, `funds.release`, `payout.sent`, `payout.change`, `featured.set` |
| `targetTable` | string | required | |
| `targetId` | string | required | |
| `details` | object | optional | Amounts, reasons, before/after values |
| `ip` / `userAgent` | string | optional | When available |
| `createdAt` | number | required | |

### bloodAlerts
| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `hospitalId` | Id<"structures"> | FK | |
| `bloodTypes` | array<string> | ≥ 1 | Groups needed |
| `level` | string | `vitale`\|`urgente`\|`normale` | Urgency |
| `unitsNeeded` | number | required | Target number of blood bags |
| `unitsCollected` | number | default 0 | Confirmed donations |
| `targetCommunes` | array<string> | ≥ 1; within the hospital's region | Targeting |
| `estimatedRecipients` | number | required | Preview: "X donneurs notifiés" |
| `channels` | object | `{ inApp, sms }` | SMS is sent to opted-in donors with `smsOptIn` |
| `closed` | boolean | default false | |
| `thanksMessage` | string | optional | The hospital's thank-you |
| `createdBy` | Id<"users"> | required | The hospital user (DB-10) |
| `closedBy` | Id<"users"> | optional | Hospital, or a moderator who closed or disabled it |
| `createdAt` | number | required | |
| `anyType` | boolean | optional | Interim (G16): "Tous groupes", reaches every opted-in donor including unknown groups; `bloodTypes` is then empty |
| `deadlineAt` | number | optional | Expiry from the level (vitale 24 h, urgente 72 h, normale 14 days); an hourly cron closes expired alerts |
| `closedAt` | number | optional | |
| `closeReason` | string | optional | Interim (G13): required when a moderator closes the alert; shown to the hospital |
| `closedByModerator` | boolean | optional | |
| `thanksSentAt` | number | optional | The thank-you goes out once |
| `notifiedCount` | number | optional | Donors reached by the fan-out so far |
| `pendingResponders` | number | optional | Active responses not yet confirmed, kept in step by `respond` / `cancelResponse` / `confirmDonation`, so donor and moderator lists never scan responses |

### bloodResponses
| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `alertId` | Id<"bloodAlerts"> | FK | |
| `donorId` | Id<"users"> | FK | |
| `bloodType` | string | required | Snapshot of the donor's group |
| `commune` | string | required | The donor's commune (an address is never shared) |
| `slot` | string | required | Confirmed visit window |
| `donated` | boolean | default false | Confirmed on site by the hospital (stock +1) |
| `createdAt` | number | required | |
| `slotStart` / `slotEnd` | number | optional | The 2-hour window the donor picked (UTC = Dakar); drives the reminder 2 h before |
| `cancelledAt` | number | optional | Interim (G14): the donor cancelled; they may answer again later |
| `confirmedAt` / `confirmedBy` | number / Id<"users"> | optional | Set when the hospital confirms the donation |
| `donatedType` | string | optional | The group found on site, required when the snapshot is `unknown` |
| `reminderJobId` | Id<"_scheduled_functions"> | optional | The scheduled SMS reminder, cancelled on cancel/close/confirm |

### bloodReach
Opted-in donors per (blood group, commune), kept in step with `donorProfiles` on every insert or update (`adjustBloodReach`). The alert composer's reach estimate reads one row per combination. `blood:rebuildReach` backfills it on a deployment with older profiles.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `bloodType` | string | required | Group (including `unknown`) |
| `commune` | string | required | |
| `count` | number | ≥ 0 | Opted-in donors with this group and commune |

### bloodStock
Each hospital's reserves by blood group.

| Column | Type | Constraints | Description |
|--------|------|-------------|-------------|
| `hospitalId` | Id<"structures"> | FK | |
| `bloodType` | string | required | Group |
| `units` | number | default 0 | Bags in stock |
| `updatedAt` | number | required | |

### Reference data — regions and communes
These are **not a table**. Regions and communes are a static list in `lib/geo.ts`, imported by both Next.js and Convex (DT-22). Validators check every `region`/`commune` value against it. Interim data is the prototype's 8 regions; the official list of all 14 is pending (`BOARD_QUESTIONS.md` Q3).

## Indexes

```sql
-- Convex indexes are declared in schema.ts via .index(name, [fields]).
-- Shown here in SQL-equivalent form for review. Names match convex/schema.ts.
-- `email`, `phone` and `userId` keep Convex Auth's own index names: the library queries them by name.

CREATE INDEX email                     ON users (email);
CREATE INDEX phone                     ON users (phone);
CREATE INDEX userId                    ON authSessions (userId);
CREATE INDEX by_phone_purpose          ON otpCodes (phone, purpose);
CREATE INDEX by_session                ON otpCodes (sessionId);
CREATE INDEX by_token                  ON passwordResets (tokenHash);
CREATE INDEX by_user                   ON passwordResets (userId);           -- one live link per account
CREATE INDEX by_user                   ON donorProfiles (userId);
CREATE INDEX by_optin_type_commune     ON donorProfiles (bloodOptIn, bloodType, commune); -- blood alert targeting
CREATE INDEX by_status                 ON structures (status);
CREATE INDEX by_status_deadline        ON causes (status, deadline);       -- feed (default order) + release cron
CREATE INDEX by_status_category_deadline ON causes (status, category, deadline); -- feed by category
CREATE INDEX by_status_approved        ON causes (status, approvedAt);     -- feed "Récent"
CREATE INDEX by_status_category_approved ON causes (status, category, approvedAt); -- "Récent" by category
CREATE INDEX by_structure              ON causes (structureId);            -- org dashboard
CREATE INDEX by_featured               ON causes (featuredAt);             -- Coup de cœur
-- Search index search_title ON causes (title), filter fields status, category, urgency: feed search
CREATE INDEX by_cause                  ON donations (causeId);
CREATE INDEX by_cause_donor            ON donations (causeId, donorId);    -- distinct donorCount
CREATE INDEX by_donor                  ON donations (donorId);
CREATE INDEX by_txn                    ON donations (providerTxnId);       -- webhook idempotency (uniqueness enforced in mutation)
CREATE INDEX by_status_created         ON donations (status, createdAt);   -- pending re-check cron
CREATE INDEX by_late_refund            ON donations (lateRefundFlaggedAt); -- late payments to refund automatically (DB-18)
CREATE INDEX by_status                 ON refundRequests (status);
CREATE INDEX by_donation               ON refundRequests (donationId);
CREATE INDEX by_status_created         ON payouts (status, createdAt);     -- worker + reconciliation
CREATE INDEX by_status_checked         ON payouts (status, lastCheckAt);    -- cron: checked longest ago first
CREATE INDEX by_following_checked      ON payouts (following, lastCheckAt);
CREATE INDEX by_duplicate              ON payouts (duplicateAt);           -- possible double payments, latest first
CREATE INDEX by_payout                 ON payoutAttempts (payoutId, number);
CREATE INDEX by_order                  ON payoutAttempts (orderId);        -- which NabooPay orders are ours
CREATE INDEX by_phone                  ON payoutAttempts (phone);          -- identical payouts to one number
CREATE INDEX by_cause                  ON proofs (causeId);
CREATE INDEX by_status                 ON proofs (status);
CREATE INDEX by_proof                  ON proofItems (proofId);
CREATE INDEX by_supplier_ref           ON proofItems (supplier, ref);      -- reused invoice detection
CREATE INDEX by_cause                  ON proofDeadlines (causeId);        -- one deadline per cause
CREATE INDEX by_met_due                ON proofDeadlines (metAt, dueAt);   -- suspension cron
CREATE INDEX by_status                 ON deletionRequests (status);
CREATE INDEX by_cause                  ON deletionRequests (causeId);      -- one active request per cause
CREATE INDEX by_status                 ON extensionRequests (status);
CREATE INDEX by_structure              ON extensionRequests (structureId);
CREATE INDEX by_user_read              ON notifications (userId, readAt);
CREATE INDEX by_actor                  ON auditLog (actorId, createdAt);
CREATE INDEX by_target                 ON auditLog (targetTable, targetId);
CREATE INDEX by_action_created         ON auditLog (action, createdAt);    -- 12-month purge of donor logins
CREATE INDEX by_hospital_closed        ON bloodAlerts (hospitalId, closed);
CREATE INDEX by_closed                 ON bloodAlerts (closed);
CREATE INDEX by_closed_deadline        ON bloodAlerts (closed, deadlineAt);  -- hourly expiry cron
CREATE INDEX by_alert                  ON bloodResponses (alertId);
CREATE INDEX by_alert_donor            ON bloodResponses (alertId, donorId); -- one response per donor and alert
CREATE INDEX by_donor                  ON bloodResponses (donorId, createdAt);
CREATE INDEX by_hospital_type          ON bloodStock (hospitalId, bloodType);
CREATE INDEX by_type_commune           ON bloodReach (bloodType, commune);   -- one counter per combination
CREATE INDEX by_storage                ON signupUploads (storageId);
CREATE INDEX by_created                ON signupUploads (createdAt);
CREATE INDEX by_key                    ON rateLimits (key);
```

> Convex has no unique constraints. Every field marked "unique" is enforced inside the writing mutation, by looking the value up through its index first. Mutations are serialisable, so this check is race-free.
>
> Duplicate-image detection compares a new `phash` against the existing ones within Hamming distance. At MVP volumes, a scan over photo items is acceptable. Revisit (e.g. bucketing by hash prefix) past roughly 50k photos.

## Relationships

- **users 1—1 donorProfiles**: each donor has one profile (the blood opt-in lives there).
- **users 1—1 structures** for `structure`/`hospital` accounts, through `users.structureId`.
- **structures 1—N causes**.
- **causes 1—N donations**. `raised`/`donorCount` are denormalised onto the cause.
- **users (donor) 1—N donations**.
- **donations 1—0..1 refundRequests**.
- **causes 1—0..1 proofs**, and **causes 1—0..1 proofDeadlines**.
- **proofs 1—N proofItems**: a dossier has at least 5 items, each flagged independently.
- **causes 1—N deletionRequests**: normally one active request per cause.
- **users 1—N notifications**.
- **structures (hospital) 1—N bloodAlerts**, and **bloodAlerts 1—N bloodResponses**.
- **structures (hospital) 1—N bloodStock**: one row per blood group per hospital.
- **causes 1—0..1 payouts** (release) and **refundRequests 1—0..1 payouts** (refund).
- **causes / proofDeadlines 1—N extensionRequests**.
- **auditLog** points to any table through `targetTable` + `targetId`.

## Access Control

Convex has no SQL row-level security. Authorisation is enforced in every query, mutation and action through `requireRole()` / `requireOwner()`. The rules below are the policy those functions implement.

```sql
-- Pseudo-policy (enforced in Convex function code, not SQL)

-- Donors read only active causes and validated proofs, plus their own donations.
POLICY causes_read_donor      ON causes          USING (status IN ('active','closed'));
POLICY donations_read_owner   ON donations       USING (donorId = auth.userId());
POLICY proofs_read_public     ON proofs          USING (status = 'validated');

-- Payouts are written only by internal functions (release, refund decision, worker).

-- Structures read/write only their own rows; a suspended structure cannot create causes.
POLICY causes_write_owner     ON causes          USING (structureId = auth.structureId() AND structure.suspendedAt IS NULL);
POLICY proofs_write_owner     ON proofs          USING (structureId = auth.structureId());
-- Payout account: owner may *request* a change (payoutPending); only a moderator applies it.

-- Récépissés/agréments: moderators only.
POLICY receipt_read_mod       ON _storage(receiptFileId) USING (auth.role() = 'moderator');

-- Hospitals manage only their own alerts and stock; creating alerts also requires the self-serve flag.
POLICY alerts_write_owner     ON bloodAlerts     USING (hospitalId = auth.structureId() AND auth.role() = 'hospital');
POLICY alerts_close_mod       ON bloodAlerts     USING (auth.role() = 'moderator');   -- close/disable only
POLICY stock_write_owner      ON bloodStock      USING (hospitalId = auth.structureId());

-- Donor blood data is health data: owner only; hospitals see first name, group, commune and slot via bloodResponses.
POLICY donor_blood_private    ON donorProfiles   USING (userId = auth.userId());

-- Moderators (separate subdomain, MFA-verified) read all queues and write decisions.
POLICY moderation_all         ON (structures, causes, proofs, deletionRequests, refundRequests, extensionRequests, payouts)
                              USING (auth.role() = 'moderator' AND session.mfaVerifiedAt IS NOT NULL);

-- Audit log: insert-only from server code; readable by moderators.
POLICY audit_read_mod         ON auditLog        USING (auth.role() = 'moderator');
```

## Migrations & seeds

Convex applies schema changes on deploy (`npx convex deploy`), so there are no numbered migration files (DT-21).

- **Data backfills**: run with `@convex-dev/migrations`, in `convex/migrations.ts`.
- **Seeds**: `convex/seed.ts` (internal mutations). Demo structures, causes and donations for development and preview deploys, mirroring the prototype's content.
- **First moderator**: `npx convex run admin:createModerator '{"name": "…", "email": "…"}'` (DT-20).
