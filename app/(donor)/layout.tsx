import { RequireRole } from "@/components/auth/RequireRole";
import { AppShell } from "@/components/layout/AppShell";
import { DONOR_NAV } from "@/components/layout/DonorNav";

export default function DonorLayout({ children }: LayoutProps<"/">) {
  return (
    <AppShell home="/causes" nav={DONOR_NAV}>
      <RequireRole role="donor">{children}</RequireRole>
    </AppShell>
  );
}
