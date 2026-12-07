import Link from "next/link";
import { notFound } from "next/navigation";
import { getPersona, sampleBursts } from "@/lib/ingest";

export const dynamic = "force-dynamic";

export default async function PersonaPage({ params }: { params: Promise<{ id: string }> }) {
  const p = getPersona(Number((await params).id));
  if (!p) notFound();
  const pr = p.profile;
  const samples = sampleBursts(p.id, 6);
  return (
    <main className="persona">
      <header className="persona-head">
        <h1>{p.name}</h1>
        <p className="muted">
          {p.aliases.length ? `also ${p.aliases.join(", ")} · ` : ""}
          {p.sources.join(", ")}
        </p>
        <Link className="button" href={`/chat/${p.id}`}>Chat with {p.name} →</Link>
      </header>
      {pr && (
        <section className="spec-sheet">
          <h2>Spec sheet</h2>
          <dl className="mono">
            <dt>messages</dt><dd>{pr.message_count}</dd>
            <dt>bursts</dt><dd>{pr.turn_count}</dd>
            <dt>median length</dt><dd>{pr.median_len} ch</dd>
            <dt>p90 length</dt><dd>{pr.p90_len} ch</dd>
            <dt>lowercase start</dt><dd>{pr.pct_lower_start}%</dd>
            <dt>ends with period</dt><dd>{pr.pct_period_end}%</dd>
            <dt>emoji</dt><dd>{pr.pct_emoji}%</dd>
            <dt>uses !</dt><dd>{pr.pct_exclaim}%</dd>
            <dt>uses ?</dt><dd>{pr.pct_question}%</dd>
            <dt>msgs per burst</dt><dd>{pr.avg_msgs_per_turn}</dd>
            <dt>top emoji</dt><dd>{pr.top_emojis.map(([e, n]) => `${e} ${n}`).join("  ") || "—"}</dd>
          </dl>
          <p className="words">{pr.top_words.slice(0, 40).map(([w]) => w).join(" · ")}</p>
        </section>
      )}
      <section>
        <h2>Real bursts</h2>
        {samples.map((s, i) => (
          <div key={i} className="burst">
            <p className="them">{s.context}</p>
            {s.reply.map((r, j) => (
              <p key={j} className="me">{r}</p>
            ))}
          </div>
        ))}
      </section>
    </main>
  );
}
