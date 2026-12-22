// SMS adapter contract (DB-7, DT-2, DT-29).

export interface SmsProvider {
  send(to: string, text: string): Promise<void>;
}

export type SmsErrorKind =
  /** Missing credentials. */
  | "config"
  /** The provider refused our credentials or token. */
  | "auth"
  /** Refused by the provider's policy (403). */
  | "forbidden"
  /** Invalid request (other 4xx), or a sender name that is not approved. */
  | "rejected"
  /** The text does not fit in one SMS; nothing was sent. */
  | "too_long"
  /** Still throttled or unavailable after the retries. */
  | "unavailable"
  /** No usable answer: timeout, network failure or an undocumented status. */
  | "unknown";

/**
 * A failed send. It never carries credentials, the message text or the recipient's number, so it
 * can be logged as is.
 */
export class SmsProviderError extends Error {
  readonly kind: SmsErrorKind;
  /** True when the SMS may still have gone out. Such a send is never repeated automatically. */
  readonly maybeSent: boolean;

  constructor(kind: SmsErrorKind, message: string, { maybeSent = false } = {}) {
    super(message);
    this.name = "SmsProviderError";
    this.kind = kind;
    this.maybeSent = maybeSent;
  }
}
