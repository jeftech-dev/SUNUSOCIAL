import type { NumberCodeStatus } from "@/lib/codeNotice";
import { fr } from "@/lib/strings.fr";

/** What became of the last code asked for the number in the field, if anything can be said. */
export function NumberCodeNotice({ status }: { status: NumberCodeStatus | null }) {
  if (!status) return null;
  return status.refused ? (
    <p className="text-xs text-muted-foreground">{fr.auth.otp.notResent}</p>
  ) : (
    <p className="text-xs text-brand-green-strong">{fr.auth.otp.sentShort(status.to)}</p>
  );
}
