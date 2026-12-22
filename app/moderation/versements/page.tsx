import { RequireRole } from "@/components/auth/RequireRole";
import { SignOutButton } from "@/components/auth/SignOutButton";
import { PayoutReview } from "@/components/moderation/PayoutReview";

/** Mod: payouts that did not complete, with check and retry (DT-4, PARCOURS S22). */
export default function ModerationPayoutsPage() {
  return (
    <RequireRole role="moderator" loginPath="/">
      <div className="flex flex-col gap-4">
        <div className="flex justify-end">
          <SignOutButton />
        </div>
        <PayoutReview />
      </div>
    </RequireRole>
  );
}
