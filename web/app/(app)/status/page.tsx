import { getStatus } from "@/lib/status";
import StatusClient from "./StatusClient";

export const dynamic = "force-dynamic";

export default async function StatusPage() {
  return (
    <main>
      <h1>Status</h1>
      <StatusClient initial={await getStatus()} />
    </main>
  );
}
