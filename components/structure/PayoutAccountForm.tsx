"use client";

import { useMutation, useQuery } from "convex/react";
import { useState } from "react";

import { NumberCodeNotice } from "@/components/forms/NumberCodeNotice";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import { useNumberCode } from "@/hooks/useNumberCode";
import { toUiError } from "@/lib/errors";
import { fr } from "@/lib/strings.fr";
import { METHODS, type Method } from "@/lib/types";

function accountLine(account: { method: Method; maskedNumber: string; holderName: string }) {
  return fr.payoutChange.account(
    fr.methods[account.method],
    account.maskedNumber,
    account.holderName,
  );
}

/**
 * Lets a structure change its payout account (S10, DT-5): confirm the new number by SMS, then submit.
 * The change lands in `payoutPending` and a moderator must approve it before it takes effect.
 */
export function PayoutAccountForm() {
  const requestChange = useMutation(api.structures.requestPayoutChange);
  const payout = useQuery(api.structures.myPayout);

  const [method, setMethod] = useState<Method>("wave");
  const [number, setNumber] = useState("");
  const { send: sendCode, status: codeStatus } = useNumberCode(number);
  const [holder, setHolder] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const onSendCode = async () => {
    setBusy(true);
    setError(null);
    try {
      await sendCode();
    } catch (e) {
      setError(toUiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await requestChange({
        payout: { method, accountNumber: number.trim(), holderName: holder.trim() },
        otpCode: code.trim(),
      });
      if (!res.ok) {
        setError(res.error.message);
        return;
      }
      setDone(true);
    } catch (e) {
      setError(toUiError(e).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="flex flex-col gap-3 rounded-xl border border-[var(--line-warm)] bg-card p-4">
      <h2 className="font-heading text-lg font-bold text-brand-blue">{fr.payoutChange.heading}</h2>
      <p className="text-sm text-muted-foreground">{fr.payoutChange.intro}</p>

      {payout && (
        <dl className="flex flex-col gap-1 rounded-lg bg-background p-3 text-sm">
          <dt className="text-xs font-semibold uppercase text-muted-foreground">
            {fr.payoutChange.currentLabel}
          </dt>
          <dd className="font-semibold">
            {payout.active ? accountLine(payout.active) : fr.payoutChange.noAccount}
          </dd>
          {payout.pending && (
            <>
              <dt className="mt-2 text-xs font-semibold uppercase text-muted-foreground">
                {fr.payoutChange.pendingLabel}
              </dt>
              <dd className="font-semibold">{accountLine(payout.pending)}</dd>
            </>
          )}
        </dl>
      )}

      {payout?.pending && !done ? (
        <p role="status" className="rounded-lg bg-primary-soft p-3 text-sm font-semibold">
          {fr.payoutChange.pending}
        </p>
      ) : done ? (
        <p
          role="status"
          className="rounded-lg bg-success-soft p-3 text-sm font-semibold text-brand-green-strong"
        >
          {fr.payoutChange.submitted}
        </p>
      ) : (
        <>
          <label className="text-sm font-semibold" htmlFor="payout-method">
            {fr.payoutChange.methodLabel}
          </label>
          <select
            id="payout-method"
            value={method}
            onChange={(e) => setMethod(e.target.value as Method)}
            className="w-full rounded-lg border-[1.5px] border-input bg-card p-2.5 text-sm"
          >
            {METHODS.map((m) => (
              <option key={m} value={m}>
                {fr.methods[m]}
              </option>
            ))}
          </select>

          <label className="text-sm font-semibold" htmlFor="payout-number">
            {fr.payoutChange.numberLabel}
          </label>
          <div className="flex gap-2">
            <input
              id="payout-number"
              value={number}
              inputMode="tel"
              onChange={(e) => {
                setNumber(e.target.value);
                setError(null);
              }}
              className="w-full rounded-lg border-[1.5px] border-input bg-card p-2.5 text-sm"
            />
            <Button
              variant="outline"
              size="sm"
              disabled={busy || !number.trim()}
              onClick={onSendCode}
            >
              {fr.payoutChange.sendCode}
            </Button>
          </div>
          <NumberCodeNotice status={codeStatus} />

          <label className="text-sm font-semibold" htmlFor="payout-holder">
            {fr.payoutChange.holderLabel}
          </label>
          <input
            id="payout-holder"
            value={holder}
            onChange={(e) => setHolder(e.target.value)}
            className="w-full rounded-lg border-[1.5px] border-input bg-card p-2.5 text-sm"
          />

          <label className="text-sm font-semibold" htmlFor="payout-code">
            {fr.payoutChange.codeLabel}
          </label>
          <input
            id="payout-code"
            value={code}
            inputMode="numeric"
            onChange={(e) => setCode(e.target.value)}
            className="w-full rounded-lg border-[1.5px] border-input bg-card p-2.5 text-sm"
          />

          {error && (
            <p role="alert" className="text-sm font-semibold text-destructive">
              {error}
            </p>
          )}
          <Button
            variant="cta"
            size="sm"
            className="self-start"
            disabled={busy || !number.trim() || !holder.trim() || !code.trim()}
            onClick={onSubmit}
          >
            {fr.payoutChange.submit}
          </Button>
        </>
      )}
    </section>
  );
}
