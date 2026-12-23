"use client";

import { useAction, useQuery } from "convex/react";
import Link from "next/link";
import { useEffect, useState } from "react";

import { NoticeBanner, type Notice } from "@/components/blood/BloodShared";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/ConfirmDialog";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { formatDateTime } from "@/lib/dates";
import { toUiError } from "@/lib/errors";
import { formatFCFA } from "@/lib/money";
import { fr } from "@/lib/strings.fr";
import type { PayoutReviewItem, PayoutStatus } from "@/lib/types";
import { cn } from "@/lib/utils";

const t = fr.payoutReview;

const STATUS_STYLES: Record<PayoutStatus, string> = {
  failed: "bg-[var(--danger-soft)] text-destructive",
  unknown: "bg-[var(--danger-soft)] text-destructive",
  pending_review: "bg-primary-soft text-brand-blue",
  queued: "bg-primary-soft text-brand-blue",
  sending: "bg-primary-soft text-brand-blue",
  completed: "bg-success-soft text-brand-green-strong",
};

const recipientOf = (to: Pick<PayoutReviewItem, "recipient" | "method" | "phone">) =>
  t.recipient(to.recipient, fr.methods[to.method], to.phone);

/** Mod: payouts that failed, are unknown or under NabooPay review, and the worker's queue. */
export function PayoutReview() {
  const payouts = useQuery(api.payoutReview.list);
  const recheck = useAction(api.payoutReview.recheck);
  const retry = useAction(api.payoutReview.retry);
  const [busy, setBusy] = useState<{ id: Id<"payouts">; kind: "recheck" | "retry" } | null>(null);
  const [confirmingId, setConfirmingId] = useState<Id<"payouts"> | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const now = useNow(payouts?.toReview.some((p) => p.retryAt !== null) ?? false);

  // Always the live row: the dialog shows the recipient that would be paid now, and closes by itself
  // when the payout can no longer be retried.
  const confirming =
    payouts?.toReview.find((p) => p.id === confirmingId && p.status === "failed") ?? null;

  async function runRecheck(item: PayoutReviewItem) {
    setBusy({ id: item.id, kind: "recheck" });
    setNotice(null);
    try {
      const { verdict } = await recheck({ payoutId: item.id });
      const settled = verdict === "paid" || verdict === "pending" || verdict === "not_paid";
      setNotice({ kind: settled ? "success" : "error", text: t.verdict[verdict] });
    } catch (error) {
      setNotice({ kind: "error", text: toUiError(error).message });
    } finally {
      setBusy(null);
    }
  }

  async function runRetry(item: PayoutReviewItem, reason: string) {
    setConfirmingId(null);
    setBusy({ id: item.id, kind: "retry" });
    setNotice(null);
    try {
      const { retried, verdict } = await retry({
        payoutId: item.id,
        reason,
        target: item.target.version,
      });
      setNotice({
        kind: retried || verdict === "paid" ? "success" : "error",
        text: retried ? t.retried : t.verdict[verdict],
      });
    } catch (error) {
      setNotice({ kind: "error", text: toUiError(error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="font-heading text-3xl font-extrabold text-brand-blue">{t.title}</h1>
        <Link
          href="/file"
          className="text-sm font-semibold text-brand-blue underline-offset-4 hover:underline"
        >
          {fr.blood.moderation.back}
        </Link>
      </div>
      <p className="text-sm text-muted-foreground">{t.intro}</p>

      <NoticeBanner notice={notice} />

      {payouts === undefined ? (
        <p className="text-sm text-muted-foreground">{fr.moderation.loading}</p>
      ) : payouts.toReview.length === 0 ? (
        <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
          {t.empty}
        </p>
      ) : (
        <ul className="flex flex-col gap-3">
          {payouts.toReview.map((item) => {
            const waiting = item.retryAt !== null && now < item.retryAt;
            const blocker = item.retryBlocker === "too_soon" && !waiting ? null : item.retryBlocker;
            const running = busy?.id === item.id ? busy.kind : null;
            return (
              <PayoutCard key={item.id} item={item}>
                {item.status === "failed" && blocker && (
                  <p className="text-sm font-semibold">{t.blockers[blocker]}</p>
                )}
                <div className="flex flex-wrap gap-2" aria-busy={running !== null}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy !== null}
                    onClick={() => runRecheck(item)}
                  >
                    {running === "recheck" ? t.rechecking : t.recheck}
                  </Button>
                  {item.status === "failed" && (
                    <Button
                      variant="cta"
                      size="sm"
                      disabled={busy !== null || blocker !== null}
                      onClick={() => setConfirmingId(item.id)}
                    >
                      {running === "retry" ? t.retrying : t.retry}
                    </Button>
                  )}
                </div>
              </PayoutCard>
            );
          })}
        </ul>
      )}

      {payouts?.truncated && <p className="text-sm text-muted-foreground">{t.truncated}</p>}

      {payouts && payouts.inQueue.length > 0 && (
        <div className="flex flex-col gap-3">
          <h2 className="font-heading text-lg font-bold text-brand-blue">{t.queueTitle}</h2>
          <ul className="flex flex-col gap-3">
            {payouts.inQueue.map((item) => (
              <PayoutCard key={item.id} item={item} />
            ))}
          </ul>
        </div>
      )}

      {payouts && payouts.duplicates.length > 0 && (
        <div className="flex flex-col gap-3">
          <h2 className="font-heading text-lg font-bold text-brand-blue">{t.duplicatesTitle}</h2>
          <p className="text-sm text-muted-foreground">{t.duplicatesIntro}</p>
          <ul className="flex flex-col gap-3">
            {payouts.duplicates.map((item) => (
              <PayoutCard key={item.id} item={item} />
            ))}
          </ul>
        </div>
      )}

      {confirming && (
        <ConfirmDialog
          title={t.confirmTitle}
          body={t.confirmBody(formatFCFA(confirming.amount), recipientOf(confirming.target))}
          confirmLabel={t.confirmLabel}
          reasonLabel={t.reasonLabel}
          onConfirm={(reason) => runRetry(confirming, reason)}
          onCancel={() => setConfirmingId(null)}
        />
      )}
    </section>
  );
}

function PayoutCard({ item, children }: { item: PayoutReviewItem; children?: React.ReactNode }) {
  return (
    <li className="flex min-w-0 flex-col gap-2 rounded-xl border border-[var(--line-warm)] bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <strong className="font-heading text-lg text-brand-blue">{formatFCFA(item.amount)}</strong>
        <span
          className={cn("rounded-full px-3 py-1 text-xs font-semibold", STATUS_STYLES[item.status])}
        >
          {t.status[item.status]}
        </span>
      </div>
      <p className="text-sm font-semibold break-words">
        {t.kinds[item.kind]}
        {item.cause && ` · ${item.cause}`}
      </p>
      <p className="text-sm break-words">{recipientOf(item)}</p>
      {item.target.changed && (
        <p className="text-sm font-semibold break-words">
          {t.targetChanged(recipientOf(item.target))}
        </p>
      )}
      {item.structureSuspended && <p className="text-sm font-semibold">{t.suspended}</p>}
      <p className="text-xs text-muted-foreground">{t.createdAt(formatDateTime(item.createdAt))}</p>
      {item.orderId && (
        <p className="text-xs break-all text-muted-foreground">{t.reference(item.orderId)}</p>
      )}
      {item.strayOrderId && (
        <p className="text-xs break-all text-muted-foreground">
          {t.strayReference(item.strayOrderId)}
        </p>
      )}
      {item.lastCheck && (
        <p className="text-xs text-muted-foreground">
          {t.lastCheck(formatDateTime(item.lastCheck.at), t.verdictShort[item.lastCheck.verdict])}
        </p>
      )}
      {item.attempts.length > 0 && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer font-semibold">
            {t.attemptsTitle(item.attempts.length)}
          </summary>
          <ul className="mt-1 flex flex-col gap-1">
            {item.attempts.map((a) => (
              <li key={a.number} className="break-all">
                {t.attempt(
                  a.number,
                  formatDateTime(a.at),
                  t.wallet(fr.methods[a.method], a.phone),
                  t.outcomes[a.outcome],
                )}
                {a.orderId && ` · ${t.reference(a.orderId)}`}
              </li>
            ))}
          </ul>
        </details>
      )}
      {children}
    </li>
  );
}

/** The current time, refreshed every 5 s while `active`, to unlock "Relancer" on its own. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 5_000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}
