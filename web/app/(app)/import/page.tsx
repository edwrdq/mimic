import { listPersonas } from "@/lib/ingest";
import ImportClient from "./ImportClient";

export const dynamic = "force-dynamic";

export default function ImportPage() {
  const personas = listPersonas().map((p) => ({
    id: p.id,
    name: p.name,
    aliases: p.aliases,
    message_count: p.message_count,
    example_count: p.example_count,
    updated_at: p.updated_at,
  }));
  return <ImportClient initial={personas} />;
}
