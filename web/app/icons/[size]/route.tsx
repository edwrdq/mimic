import { ImageResponse } from "next/og";

const SIZES = new Set([180, 192, 512]);

/** PNG app icons: an ink disc of halftone dots with one orange dot, on paper. */
export async function GET(req: Request, ctx: { params: Promise<{ size: string }> }) {
  const size = Number((await ctx.params).size);
  if (!SIZES.has(size)) return new Response("not found", { status: 404 });
  const maskable = new URL(req.url).searchParams.get("maskable") === "1";
  const pad = maskable ? size * 0.2 : size * 0.1;
  const inner = size - pad * 2;
  const n = 7;
  const cell = inner / n;
  const dots: { x: number; y: number; r: number; accent: boolean }[] = [];
  for (let row = 0; row < n; row++) {
    for (let col = 0; col < n; col++) {
      const cx = (col + 0.5) / n - 0.5;
      const cy = (row + 0.5) / n - 0.5;
      const d = Math.hypot(cx, cy) / 0.5;
      if (d > 1.02) continue;
      const r = cell * 0.46 * Math.max(0.25, 1 - d * 0.75);
      dots.push({ x: pad + (col + 0.5) * cell, y: pad + (row + 0.5) * cell, r, accent: row === 4 && col === 4 });
    }
  }
  return new ImageResponse(
    (
      <div style={{ width: size, height: size, background: "#f2ede3", display: "flex", position: "relative" }}>
        {dots.map((d, i) => (
          <div
            key={i}
            style={{
              position: "absolute",
              left: d.x - d.r,
              top: d.y - d.r,
              width: d.r * 2,
              height: d.r * 2,
              borderRadius: "50%",
              background: d.accent ? "#ff4f1a" : "#16140f",
            }}
          />
        ))}
      </div>
    ),
    { width: size, height: size, headers: { "cache-control": "public, max-age=604800, immutable" } },
  );
}
