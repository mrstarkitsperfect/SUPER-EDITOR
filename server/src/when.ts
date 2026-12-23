// The order things really happened in. Phones stamp their own videos correctly, but a video that was exported, edited
// or sent to someone is stamped with the time of THAT, often a day later and in reverse. The phone's counter
// (IMG_4361, IMG_4362...) survives, so untouched files and photos next to it tell when the number was reached.
import path from "node:path";
import type { MediaAsset } from "../../shared/types.ts";

export interface Filmed { when: number; sure: boolean }

const counter = (name: string) => { const m = /^(?:IMG|DSC|DSCN|GOPR|MVI|C|P)[_-]?E?(\d{4})(?!\d)/i.exec(path.basename(name)); return m ? Number(m[1]) : null; };
/** An iPhone writes .MOV; the same name with .MP4 is a copy made later, stamped with the time it was made. */
const resaved = (a: MediaAsset) => /^IMG_E?\d{4}(?!\d).*\.mp4$/i.test(a.name);
const stampOf = (a: MediaAsset) => a.recordedAt ?? a.createdAt / 1000;
const own = (a: MediaAsset) => !resaved(a) && (a.recordedFrom === "camera" || a.recordedFrom === "name");

/** When each clip was filmed, and whether that is known or worked out from its neighbours. */
export function filmedAt(assets: MediaAsset[]): Map<string, Filmed> {
  const out = new Map<string, Filmed>();
  const numbered = assets.flatMap((a) => { const n = counter(a.name); return n == null ? [] : [{ a, n }]; }).sort((x, y) => x.n - y.n);
  // one phone's numbers run on; a jump of hundreds is another phone
  const phones: (typeof numbered)[] = [];
  for (const x of numbered) { const p = phones[phones.length - 1]; if (p && x.n - p[p.length - 1].n <= 200) p.push(x); else phones.push([x]); }
  for (const p of phones) {
    // a stray file whose clock disagrees with the ones around it isn't an anchor
    const all = p.filter((x) => own(x.a)), anchors = all.filter((x, i) => {
      const near = all.slice(Math.max(0, i - 2), i + 3).map((y) => stampOf(y.a)).sort((a, b) => a - b);
      return Math.abs(stampOf(x.a) - near[Math.floor(near.length / 2)]) < 18 * 3600;
    });
    for (const { a, n } of p) {
      if (anchors.some((x) => x.a === a)) { out.set(a.id, { when: stampOf(a), sure: true }); continue; }
      const lo = anchors.filter((x) => x.n <= n).pop(), hi = anchors.find((x) => x.n >= n);
      if (!lo && !hi) continue;
      const cap = resaved(a) ? stampOf(a) - a.duration : Infinity; // a copy can't be older than what it copies
      const t = lo && hi ? (hi.n === lo.n ? stampOf(lo.a) : stampOf(lo.a) + ((n - lo.n) / (hi.n - lo.n)) * (stampOf(hi.a) - stampOf(lo.a)))
        : lo ? stampOf(lo.a) + (n - lo.n) * 60 : stampOf(hi!.a) - (hi!.n - n) * 60;
      out.set(a.id, { when: Math.min(t, cap), sure: false });
    }
  }
  for (const a of assets) if (!out.has(a.id)) out.set(a.id, { when: stampOf(a), sure: own(a) && a.recordedFrom !== "file" && !/^[0-9A-F]{8}-[0-9A-F]{4}-/i.test(a.name) });
  return out;
}

/** The same video twice (a download "-1", a copy sent back): keeps the best one. */
export function withoutCopies(assets: MediaAsset[]): { keep: MediaAsset[]; copies: MediaAsset[] } {
  const said = (a: MediaAsset) => (a.transcript?.words ?? []).slice(0, 40).map((w) => w.text.toLowerCase().replace(/[^\p{L}\d]/gu, "")).filter(Boolean);
  const base = (a: MediaAsset) => path.parse(a.name).name.replace(/(?:[-_ ]\d|\s*\(\d+\)|[-_ ]copy)$/i, "").toLowerCase();
  const same = (x: MediaAsset, y: MediaAsset) => {
    if (!!x.photo !== !!y.photo) return false;
    if (Math.abs(x.duration - y.duration) > Math.max(0.12, x.duration * 0.004)) return false;
    if (base(x) === base(y)) return true;
    const a = said(x), b = new Set(said(y));
    return a.length >= 10 && Math.abs(a.length - said(y).length) <= 4 && a.filter((w) => b.has(w)).length / a.length > 0.9 && Math.abs((x.analysis?.loudness ?? 0) - (y.analysis?.loudness ?? 0)) < 1.5 && Math.abs((x.analysis?.brightness ?? 0) - (y.analysis?.brightness ?? 0)) < 6;
  };
  const best = (a: MediaAsset) => a.width * a.height + (/\.mov$/i.test(a.name) ? 1 : 0) - (/[-_ ]\d$|\(\d+\)$/.test(path.parse(a.name).name) && base(a) !== path.parse(a.name).name.toLowerCase() ? 0.5 : 0);
  const keep: MediaAsset[] = [], copies: MediaAsset[] = [];
  for (const a of [...assets].sort((x, y) => best(y) - best(x))) (keep.some((k) => same(k, a)) ? copies : keep).push(a);
  return { keep, copies };
}
