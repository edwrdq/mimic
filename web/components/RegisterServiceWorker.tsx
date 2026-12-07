"use client";

import { useEffect } from "react";

/** Registers the minimal service worker that makes the app installable as a PWA. */
export default function RegisterServiceWorker() {
  useEffect(() => {
    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
  }, []);
  return null;
}
