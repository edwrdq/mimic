import Link from "next/link";
import DotHorizon from "@/components/DotHorizon";
import { listPersonas } from "@/lib/ingest";

export const dynamic = "force-dynamic";

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toUpperCase())
    .join("");

export default function Home() {
  const personas = listPersonas();
  return (
    <main>
      <div className="home-hero">
        <DotHorizon />
        <h1>{personas.length ? "Who are you texting?" : "Nobody here yet."}</h1>
      </div>
      {personas.length === 0 ? (
        <section className="panel">
          <p>
            Parse chat exports with <code>mimic-parse</code> on your own machine, then{" "}
            <Link href="/import">import the bundle</Link>. Only use your own messages, or those of people who agreed.
          </p>
        </section>
      ) : (
        <ul className="persona-list">
          {personas.map((p) => (
            <li key={p.id} className="persona-card crop">
              <div className="avatar" aria-hidden="true">
                {p.photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.photo} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", filter: "grayscale(1) contrast(1.2)" }} />
                ) : (
                  initials(p.name)
                )}
              </div>
              <div>
                <Link className="name" href={`/personas/${p.id}`}>{p.name}</Link>
                <div className="mono muted">
                  {p.message_count} msgs · {p.example_count} bursts
                </div>
              </div>
              <div className="actions">
                <Link className="button" href={`/chat/${p.id}`}>Chat</Link>
                <Link className="link-button" href={`/personas/${p.id}`}>spec sheet</Link>
              </div>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
