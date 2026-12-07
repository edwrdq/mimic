"use client";

import { Dithering } from "@paper-design/shaders-react";
import { useEffect, useState } from "react";
import { cssColor, useColorScheme, useMotionPolicy } from "./motion";

/**
 * Import: a dithered field that resolves as the upload and build progress: coarse pixels at 0,
 * fine at 1. It only animates while work is happening; otherwise it renders one static frame.
 */
export default function DitherReveal({ progress, active, label }: { progress: number; active: boolean; label: string }) {
  const motion = useMotionPolicy();
  const scheme = useColorScheme();
  const [colors, setColors] = useState({ accent: "#ff4f1a", paper: "#f2ede3" });
  useEffect(() => {
    setColors({ accent: cssColor("--accent", "#ff4f1a"), paper: cssColor("--paper", "#f2ede3") });
  }, [scheme]);

  const p = Math.max(0, Math.min(1, progress));
  const size = Math.max(1, Math.round(14 - p * 12));
  if (!motion.ready) return null;
  return (
    <div className="reveal" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(p * 100)} aria-label={label}>
      <Dithering
        colorBack={colors.paper}
        colorFront={colors.accent}
        shape="warp"
        type="4x4"
        size={size}
        speed={active && motion.animate ? 0.4 : 0}
        maxPixelCount={motion.maxPixelCount}
        style={{ width: "100%", height: "100%" }}
      />
      <span className="label mono">{label}</span>
    </div>
  );
}
