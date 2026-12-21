"use client";

import { useAction } from "convex/react";
import { useState } from "react";

import { api } from "@/convex/_generated/api";
import { config } from "@/lib/config";
import { toUiError } from "@/lib/errors";
import { computeFee, grossFromNet } from "@/lib/money";
import type { FeeBreakdown, Method } from "@/lib/types";

/** Quick-fill amounts for the "sent" field (PARCOURS S18). */
export const DONATION_PRESETS = [500, 1000, 5000] as const;

/** Longest amount typed, so the integer maths stays far from the safe-integer limit. */
const MAX_DIGITS = 9;

export type DonationState = "idle" | "loading" | "error";

const digitsOf = (raw: string) => raw.replace(/[^\d]/g, "").slice(0, MAX_DIGITS);
const sentToReceived = (sent: string) =>
  sent === "" ? "" : String(computeFee(Number(sent), "naboopay").net);
const receivedToSent = (received: string) =>
  received === "" ? "" : String(grossFromNet(Number(received), "naboopay"));

/**
 * Donation modal state: two linked amounts (sent and received by the structure, as in Wave),
 * method, the live fee preview, and `confirm`, which creates the checkout and sends the browser
 * to the provider. Only the amount sent is submitted; the server recomputes the fee and net
 * authoritatively (DT-6).
 */
export function useDonation(cause: { id: string }) {
  const createCheckout = useAction(api.donations.createCheckout);
  const [sent, setSentText] = useState<string>(String(DONATION_PRESETS[1]));
  const [received, setReceivedText] = useState<string>(() =>
    sentToReceived(String(DONATION_PRESETS[1])),
  );
  const [method, setMethod] = useState<Method>("wave");
  const [state, setState] = useState<DonationState>("idle");
  const [error, setError] = useState<string | null>(null);

  // The field being typed in is kept as typed; only the other one is derived from it.
  const setSent = (raw: string) => {
    const digits = digitsOf(raw);
    setSentText(digits);
    setReceivedText(sentToReceived(digits));
  };
  const setReceived = (raw: string) => {
    const digits = digitsOf(raw);
    setReceivedText(digits);
    setSentText(receivedToSent(digits));
  };

  const amount = sent === "" ? NaN : Number(sent);
  const valid = Number.isSafeInteger(amount) && amount >= config.minDonation;
  // The fee line is deducted from a valid amount; show zeros until the amount is valid.
  const breakdown: FeeBreakdown = computeFee(valid ? amount : 0, "naboopay");

  async function confirm() {
    if (!valid || state === "loading") return;
    setState("loading");
    setError(null);
    try {
      const result = await createCheckout({ causeId: cause.id, amount, method });
      // Leaving the app for the provider (mock: the in-app simulator).
      window.location.assign(result.checkoutUrl);
    } catch (e) {
      setError(toUiError(e).message);
      setState("error");
    }
  }

  return {
    amount,
    sent,
    setSent,
    received,
    setReceived,
    method,
    setMethod,
    breakdown,
    valid,
    minDonation: config.minDonation,
    state,
    error,
    confirm,
  };
}
