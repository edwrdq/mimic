"use client";

import { useEffect, useState } from "react";

export type MotionPolicy = {
  /** Whether animation is allowed at all (false: reduced motion or a phone, render one static frame). */
  animate: boolean;
  /** Cap on rendered pixels for WebGL canvases. */
  maxPixelCount: number;
  ready: boolean;
};

const PHONE = "(pointer: coarse) and (max-width: 820px)";

/** Respect reduced-motion, and on phones swap animated shaders for a static frame to save battery. */
export function useMotionPolicy(): MotionPolicy {
  const [p, setP] = useState<MotionPolicy>({ animate: false, maxPixelCount: 600 * 600, ready: false });
  useEffect(() => {
    const reduce = window.matchMedia("(prefers-reduced-motion: reduce)");
    const phone = window.matchMedia(PHONE);
    const update = () =>
      setP({
        animate: !reduce.matches && !phone.matches,
        maxPixelCount: phone.matches ? 360 * 360 : 1280 * 720,
        ready: true,
      });
    update();
    reduce.addEventListener("change", update);
    phone.addEventListener("change", update);
    return () => {
      reduce.removeEventListener("change", update);
      phone.removeEventListener("change", update);
    };
  }, []);
  return p;
}

/** Read a CSS custom property as a colour string (for canvases and shaders). */
export function cssColor(name: string, fallback: string): string {
  if (typeof window === "undefined") return fallback;
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v || fallback;
}

/** Re-render when the colour scheme flips, so shaders pick up the dark palette. */
export function useColorScheme(): "light" | "dark" {
  const [s, setS] = useState<"light" | "dark">("light");
  useEffect(() => {
    const m = window.matchMedia("(prefers-color-scheme: dark)");
    const update = () => setS(m.matches ? "dark" : "light");
    update();
    m.addEventListener("change", update);
    return () => m.removeEventListener("change", update);
  }, []);
  return s;
}
