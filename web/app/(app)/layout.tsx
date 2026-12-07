import Link from "next/link";
import { requirePageSession } from "@/lib/page-auth";
import LogoutButton from "./LogoutButton";

export const dynamic = "force-dynamic";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  await requirePageSession();
  return (
    <>
      <header className="topbar">
        <Link href="/" className="wordmark">
          <span className="dot" aria-hidden="true" />
          mimic
        </Link>
        <nav>
          <Link href="/">Personas</Link>
          <Link href="/import">Import</Link>
          <Link href="/status">Status</Link>
          <Link href="/settings">Settings</Link>
          <LogoutButton />
        </nav>
      </header>
      {children}
    </>
  );
}
