"use client";

import { useState } from "react";
import Portrait from "@/components/Portrait";

/** Downscale a chosen photo in the browser to a small JPEG, so the server stores ~50 KB, not the original. */
async function shrink(file: File, size = 512): Promise<string> {
  const bmp = await createImageBitmap(file);
  const s = Math.min(1, size / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * s);
  c.height = Math.round(bmp.height * s);
  c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
  return c.toDataURL("image/jpeg", 0.85);
}

export default function PortraitEditor({ id, name, photo: initial }: { id: number; name: string; photo: string | null }) {
  const [photo, setPhoto] = useState(initial);
  const [err, setErr] = useState<string | null>(null);

  async function choose(e: React.ChangeEvent<HTMLInputElement>) {
    const f = e.target.files?.[0];
    if (!f) return;
    setErr(null);
    try {
      const data = await shrink(f);
      const r = await fetch(`/api/personas/${id}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ photo: data }),
      });
      if (!r.ok) throw new Error((await r.json()).error);
      setPhoto(data);
    } catch (x) {
      setErr((x as Error).message);
    }
  }

  return (
    <div>
      <div className="portrait crop">
        <Portrait name={name} photo={photo} className="portrait-inner" />
        <label className="file-button upload">
          <input type="file" accept="image/*" onChange={choose} />
          {photo ? "change photo" : "add photo"}
        </label>
      </div>
      {err && <p className="error">{err}</p>}
    </div>
  );
}
