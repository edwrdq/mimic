"use client";

import { HalftoneDots } from "@paper-design/shaders-react";
import { useEffect, useState } from "react";
import { cssColor, useColorScheme, useMotionPolicy } from "./motion";

/** A monogram on a soft gradient, used as the "photo" until one is uploaded. */
export function monogram(name: string, size = 256): string {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const ctx = c.getContext("2d")!;
  const g = ctx.createRadialGradient(size * 0.45, size * 0.35, size * 0.05, size / 2, size / 2, size * 0.75);
  g.addColorStop(0, "#fff");
  g.addColorStop(1, "#555");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const initials = name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => [...w][0]?.toUpperCase() ?? "")
    .join("");
  ctx.fillStyle = "#000";
  ctx.font = `700 ${size * 0.42}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(initials || "?", size / 2, size * 0.54);
  return c.toDataURL("image/png");
}

/**
 * The persona's identity across the app: their photo through a halftone dot filter on a hex grid,
 * ink on paper (Paper Shaders HalftoneDots). It is a still image, so speed is 0: one frame, no loop.
 */
export default function Portrait({ name, photo, className = "portrait" }: { name: string; photo: string | null; className?: string }) {
  const motion = useMotionPolicy();
  const scheme = useColorScheme();
  const [image, setImage] = useState<string | null>(photo);
  const [webgl, setWebgl] = useState(true);
  const [colors, setColors] = useState({ ink: "#1a1a1a", paper: "#f7f3ec" });

  useEffect(() => {
    setImage(photo ?? monogram(name));
  }, [photo, name]);

  useEffect(() => {
    setColors({ ink: cssColor("--ink", "#1a1a1a"), paper: cssColor("--paper", "#f7f3ec") });
    setWebgl(!!document.createElement("canvas").getContext("webgl2"));
  }, [scheme]);

  if (!image || !motion.ready) return <div className={className} aria-label={`${name}'s portrait`} />;
  if (!webgl) {
    return (
      <div className={className}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={image} alt={`${name}'s portrait`} style={{ filter: "grayscale(1) contrast(1.4)" }} />
      </div>
    );
  }
  return (
    <div className={className} role="img" aria-label={`${name}'s portrait, halftone`}>
      <HalftoneDots
        image={image}
        colorFront={colors.ink}
        colorBack={colors.paper}
        grid="hex"
        type="classic"
        size={0.45}
        radius={1.25}
        contrast={0.55}
        grainMixer={0.15}
        grainOverlay={0.1}
        grainSize={0.5}
        originalColors={false}
        inverted={false}
        fit="cover"
        speed={0}
        maxPixelCount={motion.maxPixelCount}
        style={{ width: "100%", height: "100%" }}
      />
    </div>
  );
}
