// What the "code reçu par SMS" steps say about the last request for a code.

import { fr } from "./strings.fr";

export interface CodeRequest {
  /** Masked number the last code went to, or null when this step has not sent any. */
  to: string | null;
  /** Masked second number, when two codes are asked for (organisation signup). */
  second?: string;
  /** The last request failed (limit reached, SMS unavailable, network). */
  refused: boolean;
}

/**
 * Never says a code was sent when the request failed. A code received earlier may still work, so
 * the text says until when. It depends only on what the person already sees, not on whether the
 * number has an account.
 */
export function codeNotice({ to, second, refused }: CodeRequest): string {
  if (to === null) return fr.auth.otp.notSentLogin;
  if (refused) return second ? fr.auth.otp.notResentBoth : fr.auth.otp.notResent;
  return second ? fr.auth.otp.sentToBoth(to, second) : fr.auth.otp.sentTo(to);
}
