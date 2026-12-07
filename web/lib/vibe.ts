/** Shared by the server and the status page (no Node imports here). */

/** How the GPU is feeling, for the headline. */
export function vibe(tempC: number | null): string {
  if (tempC === null) return "no idea, no sensor";
  if (tempC < 45) return "chilling";
  if (tempC < 60) return "warm, like a laptop on a blanket";
  if (tempC < 72) return "toasty";
  if (tempC < 82) return "spicy, it's thinking hard";
  if (tempC < 90) return "could fry an egg";
  return "send help";
}
