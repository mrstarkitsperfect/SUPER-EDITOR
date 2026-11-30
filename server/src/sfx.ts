import fs from "node:fs";
import path from "node:path";
import { run } from "./ffmpeg.ts";
import { DIRS, urlFor } from "./store.ts";

/** Built-in sound effects, synthesized with ffmpeg so the repo ships no third-party audio. */
const RECIPES: Record<string, { label: string; duration: number; filter: string }> = {
  ding: {
    label: "Ding",
    duration: 1.2,
    filter: "sine=f=1318:d=1.2,volume=0.6[a];sine=f=2637:d=1.2,volume=0.25[b];[a][b]amix=2,afade=t=out:st=0.02:d=1.18:curve=exp",
  },
  "big-ding": {
    label: "Big ding (louder)",
    duration: 1.6,
    filter: "sine=f=1046:d=1.6,volume=0.9[a];sine=f=2093:d=1.6,volume=0.4[b];sine=f=3136:d=1.6,volume=0.2[c];[a][b][c]amix=3,volume=2.2,afade=t=out:st=0.02:d=1.58:curve=exp",
  },
  pop: {
    label: "Pop",
    duration: 0.25,
    filter: "sine=f=600:d=0.25,vibrato=f=40:d=1,afade=t=out:st=0.01:d=0.24:curve=exp,volume=1.2",
  },
  whoosh: {
    label: "Whoosh",
    duration: 0.8,
    filter: "anoisesrc=d=0.8:c=pink:a=0.6,highpass=f=300,lowpass=f=3000,afade=t=in:d=0.35,afade=t=out:st=0.35:d=0.45",
  },
  boom: {
    label: "Boom / impact",
    duration: 1.5,
    filter: "sine=f=55:d=1.5,volume=1.5[a];anoisesrc=d=1.5:c=brown:a=0.5,lowpass=f=200[b];[a][b]amix=2,afade=t=out:st=0.05:d=1.45:curve=exp,volume=2",
  },
  click: {
    label: "Click",
    duration: 0.08,
    filter: "anoisesrc=d=0.08:c=white:a=0.8,highpass=f=2000,afade=t=out:d=0.08",
  },
  riser: {
    label: "Riser",
    duration: 2,
    filter: "aevalsrc='0.4*sin(2*PI*(200+400*t*t)*t)':d=2,afade=t=in:d=1.8,afade=t=out:st=1.9:d=0.1",
  },
};

export interface SfxInfo { id: string; label: string; duration: number; url: string }

export async function ensureSfx(): Promise<SfxInfo[]> {
  const out: SfxInfo[] = [];
  for (const [sid, r] of Object.entries(RECIPES)) {
    const file = path.join(DIRS.sfx, `${sid}.wav`);
    if (!fs.existsSync(file)) {
      const res = await run("ffmpeg", ["-y", "-v", "error", "-filter_complex", r.filter, "-ar", "48000", "-ac", "2", "-t", String(r.duration), file]);
      if (res.code !== 0) console.warn("sfx", sid, res.stderr.slice(-300));
    }
    out.push({ id: sid, label: r.label, duration: r.duration, url: urlFor(file) });
  }
  return out;
}

export const sfxPath = (sid: string) => path.join(DIRS.sfx, `${RECIPES[sid] ? sid : "ding"}.wav`);
export const sfxIds = Object.keys(RECIPES);
export const sfxDuration = (sid: string) => RECIPES[sid]?.duration ?? 1;
