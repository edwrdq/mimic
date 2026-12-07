"use client";

import { useEffect, useRef } from "react";
import { cssColor, useColorScheme, useMotionPolicy } from "./motion";

/**
 * Home and empty states: a hex grid of ink dots that rises through teal into a pink glow at the horizon,
 * with dots swelling under the cursor. Plain canvas 2D, drawn only on resize and pointer moves
 * (no animation loop), so it costs nothing while idle; static on phones and with reduced motion.
 */
export default function DotHorizon({ className = "horizon" }: { className?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const motion = useMotionPolicy();
  const scheme = useColorScheme();

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || !motion.ready) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const ink = cssColor("--ink", "#1a1a1a");
    const accent = cssColor("--accent", "#ff3ea5");
    const accent2 = cssColor("--accent-2", "#00a99d");
    let pointer: { x: number; y: number } | null = null;
    let frame = 0;

    const draw = () => {
      frame = 0;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      // cap pixel count
      const scale = Math.min(dpr, Math.sqrt(motion.maxPixelCount / (w * h)) * dpr, dpr);
      canvas.width = Math.round(w * scale);
      canvas.height = Math.round(h * scale);
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const gap = w < 600 ? 11 : 13;
      const rowH = gap * 0.866;
      // the horizon: a wide ellipse centred below the bottom edge
      const cx = w / 2;
      const cy = h * 1.35;
      const rx = w * 0.85;
      const ry = h * 0.95;
      for (let row = 0, y = gap / 2; y < h + gap; row++, y += rowH) {
        const off = row % 2 ? gap / 2 : 0;
        for (let x = off; x < w + gap; x += gap) {
          const d = Math.hypot((x - cx) / rx, (y - cy) / ry); // 1 at the arc
          const glow = Math.max(0, Math.min(1, 1.35 - d)); // 0 far above, 1 near the arc
          let r = 0.5 + glow * glow * gap * 0.42;
          if (pointer) {
            const pd = Math.hypot(x - pointer.x, y - pointer.y);
            const lens = Math.max(0, 1 - pd / 90);
            r += lens * lens * gap * 0.32;
          }
          if (r < 0.35) continue;
          // two riso inks: teal as the glow builds, pink at the horizon
          ctx.fillStyle = glow > 0.55 ? accent : glow > 0.3 ? accent2 : ink;
          ctx.globalAlpha = glow > 0.55 ? Math.min(1, 0.35 + glow) : glow > 0.3 ? 0.55 + glow * 0.4 : 0.22 + glow * 0.6;
          ctx.beginPath();
          ctx.arc(x, y, Math.min(r, gap * 0.5), 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(draw);
    };

    const ro = new ResizeObserver(schedule);
    ro.observe(canvas);
    const onMove = (e: PointerEvent) => {
      const r = canvas.getBoundingClientRect();
      pointer = { x: e.clientX - r.left, y: e.clientY - r.top };
      schedule();
    };
    const onLeave = () => {
      pointer = null;
      schedule();
    };
    const target = canvas.parentElement ?? canvas;
    if (motion.animate) {
      target.addEventListener("pointermove", onMove);
      target.addEventListener("pointerleave", onLeave);
    }
    schedule();
    return () => {
      ro.disconnect();
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerleave", onLeave);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [motion.ready, motion.animate, motion.maxPixelCount, scheme]);

  return <canvas ref={ref} className={className} aria-hidden="true" />;
}
