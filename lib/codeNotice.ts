// What the "code reçu par SMS" steps say about the last request for a code.

import { fr } from "./strings.fr";
import { normalizePhone } from "./validation";

export interface CodeRequest {
  /** Masked number the last code went to, or null when this step has not sent any. */
  to: string | null;
  /** Masked second number, when two codes are asked for (organisation signup). */
  second?: string;
  /** The last request failed (limit reached, SMS unavailable, network). */
  refused: boolean;
}

/**
 * Never says a code was sent when the request failed. A code received earlier may still work, or may
 * have expired or been locked by wrong tries: the text suggests trying it and promises nothing. It
 * depends only on what the person already sees, not on whether the
 * number has an account.
 */
export function codeNotice({ to, second, refused }: CodeRequest): string {
  if (to === null) return fr.auth.otp.notSentLogin;
  if (refused) return second ? fr.auth.otp.notResentBoth : fr.auth.otp.notResent;
  return second ? fr.auth.otp.sentToBoth(to, second) : fr.auth.otp.sentTo(to);
}

/** The requests made from a form where the number can still be edited. */
export interface NumberRequests {
  /** The last code sent: the number as typed, and its masked form. */
  sent: { phone: string; to: string } | null;
  /** The number, as typed, whose last request failed. */
  refused: string | null;
}

export interface NumberCodeStatus {
  to: string;
  /** A newer request for the same number failed. */
  refused: boolean;
}

const sameNumber = (a: string, b: string) =>
  (normalizePhone(a) ?? a.trim()) === (normalizePhone(b) ?? b.trim());

/**
 * What to say about the number now in the field: null unless a code was sent to that very number,
 * because a code sent to another one is refused for it.
 */
export function numberCodeStatus(
  phone: string,
  { sent, refused }: NumberRequests,
): NumberCodeStatus | null {
  if (!sent || !sameNumber(sent.phone, phone)) return null;
  return { to: sent.to, refused: refused !== null && sameNumber(refused, phone) };
}
