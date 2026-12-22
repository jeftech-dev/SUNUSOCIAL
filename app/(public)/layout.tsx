import { PublicShell } from "@/components/layout/PublicShell";

/** Pages open to everyone, signed in or not (DB-19). Nothing here may require a session. */
export default function PublicLayout({ children }: LayoutProps<"/">) {
  return <PublicShell>{children}</PublicShell>;
}
