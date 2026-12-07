import Link from "next/link";
import { getDb } from "@/lib/db";

export const dynamic = "force-dynamic";

type Row = { id: number; name: string; message_count: number; example_count: number };

export default function Home() {
  const personas = getDb()
    .prepare("SELECT id, name, message_count, example_count FROM personas ORDER BY updated_at DESC")
    .all() as Row[];
  return (
    <main>
      <h1>Personas</h1>
      {personas.length === 0 ? (
        <p className="muted">
          No personas yet. <Link href="/import">Import a bundle</Link> made with <code>mimic-parse build</code>.
        </p>
      ) : (
        <ul className="persona-list">
          {personas.map((p) => (
            <li key={p.id}>
              <Link href={`/personas/${p.id}`}>{p.name}</Link>{" "}
              <span className="muted mono">
                {p.message_count} msgs · {p.example_count} examples
              </span>{" "}
              <Link href={`/chat/${p.id}`}>chat →</Link>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
