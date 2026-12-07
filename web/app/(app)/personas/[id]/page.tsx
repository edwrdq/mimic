import Link from "next/link";
import { notFound } from "next/navigation";
import { getPersona, sampleBursts } from "@/lib/ingest";
import PortraitEditor from "./PortraitEditor";

export const dynamic = "force-dynamic";

function Stat({ label, value, unit, pct }: { label: string; value: number | string; unit?: string; pct?: number }) {
  return (
    <div className="stat">
      <dt>{label}</dt>
      <dd>
        {value}
        {unit && <small> {unit}</small>}
      </dd>
      {pct !== undefined && (
        <div className="meter" aria-hidden="true">
          <i style={{ width: `${pct}%` }} />
        </div>
      )}
    </div>
  );
}

export default async function PersonaPage({ params }: { params: Promise<{ id: string }> }) {
  const p = getPersona(Number((await params).id));
  if (!p) notFound();
  const pr = p.profile;
  const samples = sampleBursts(p.id, 6);
  return (
    <main className="persona">
      <header className="persona-head">
        <PortraitEditor id={p.id} name={p.name} photo={p.photo} />
        <div className="who">
          <p className="mono muted">
            <span className="reg-mark" /> specimen no. {String(p.id).padStart(3, "0")}
          </p>
          <h1>{p.name}</h1>
          <p className="muted">
            {p.aliases.length ? `also ${p.aliases.join(", ")} · ` : ""}
            {p.sources.join(", ") || "no sources"}
          </p>
          <Link className="button" href={`/chat/${p.id}`}>
            Text {p.name.split(" ")[0]} →
          </Link>
        </div>
      </header>

      {pr && (
        <section className="spec-sheet crop">
          <header>
            <h2>How they text</h2>
            <span className="mono muted">from {pr.message_count} messages in {pr.turn_count} bursts</span>
          </header>
          <dl>
            <Stat label="median length" value={pr.median_len} unit="ch" />
            <Stat label="90% under" value={pr.p90_len} unit="ch" />
            <Stat label="msgs per burst" value={pr.avg_msgs_per_turn} />
            <Stat label="lowercase start" value={pr.pct_lower_start} unit="%" pct={pr.pct_lower_start} />
            <Stat label="ends with ." value={pr.pct_period_end} unit="%" pct={pr.pct_period_end} />
            <Stat label="emoji" value={pr.pct_emoji} unit="%" pct={pr.pct_emoji} />
            <Stat label="uses !" value={pr.pct_exclaim} unit="%" pct={pr.pct_exclaim} />
            <Stat label="uses ?" value={pr.pct_question} unit="%" pct={pr.pct_question} />
            <Stat label="top emoji" value={pr.top_emojis.slice(0, 4).map(([e]) => e).join(" ") || "—"} />
          </dl>
          {pr.top_words.length > 0 && (
            <p className="words">
              {pr.top_words.slice(0, 48).map(([w, n], i) => (
                <span key={w}>
                  {i < 10 ? <b>{w}</b> : w}
                  <span className="muted">{` ${n}`}</span>
                  {"  ·  "}
                </span>
              ))}
            </p>
          )}
        </section>
      )}

      <section style={{ marginTop: 28 }}>
        <h2>Real bursts</h2>
        <div className="bursts">
          {samples.map((s, i) => (
            <div key={i} className="burst">
              <p className="them">{s.context}</p>
              {s.reply.map((r, j) => (
                <p key={j} className="me">{r}</p>
              ))}
            </div>
          ))}
          {samples.length === 0 && <p className="muted">No examples yet.</p>}
        </div>
      </section>
    </main>
  );
}
