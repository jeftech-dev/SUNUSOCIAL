// Sending the SMS codes of an organisation signup: one or two numbers, each with its own purpose.

export interface CodeTarget {
  purpose: "org_contact" | "payout_number";
  phone: string;
}

export interface SentCode {
  /** Masked number, to show. */
  to: string;
  expiresAt: number;
}

/** Codes already sent in a round that is not complete, by purpose and number. */
export type CodeRound = Map<string, SentCode>;

/**
 * Sends the codes one after the other. If one fails, the error is thrown and `round` keeps those
 * that went out, so trying again only sends what is missing (a second code to the same number would
 * meet the 60 s wait). The round is cleared once complete: a later "resend" sends every code again.
 */
export async function sendMissingCodes(
  targets: CodeTarget[],
  round: CodeRound,
  send: (target: CodeTarget) => Promise<SentCode>,
): Promise<SentCode[]> {
  const sent: SentCode[] = [];
  for (const target of targets) {
    const key = `${target.purpose}:${target.phone}`;
    let code = round.get(key);
    if (!code || code.expiresAt <= Date.now()) {
      code = await send(target);
      round.set(key, code);
    }
    sent.push(code);
  }
  round.clear();
  return sent;
}
