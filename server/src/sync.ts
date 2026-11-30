// Multicam sync: line up angles that recorded the same event.
//
// Audio (default): a coarse pass cross-correlates 100 Hz onset envelopes of the whole overlap with an FFT
// (any offset, ~10 ms), then a fine pass re-correlates 1 kHz envelopes in three loud stretches and takes
// the median (~1 ms, and it spots clock drift). Angles that match the reference poorly are retried
// against every angle that already synced well (e.g. two cameras that both hear the host but not the guest).
import type { MediaAsset, SyncMethod } from "../../shared/types.ts";
import { energyFrames, pcmRange, startStamp } from "./ffmpeg.ts";
import { assetPath } from "./store.ts";

const COARSE = 100; // envelope samples per second, coarse pass
const FINE = 1000; // fine pass
const VOICE = "highpass=f=120,lowpass=f=5000"; // ignore rumble / hiss that differs between mics

export interface SyncResult {
  /** Seconds into the group where each asset starts (earliest = 0). */
  offsets: number[];
  /** 0..1 per asset. */
  confidence: number[];
  notes: string[];
}

// ---------- signal helpers ----------

/** Onset strength: positive change of log energy per hop, z-normalised. Level differences between mics cancel out. */
function onsetEnvelope(x: Float32Array, sampleRate: number, perSecond: number): Float32Array {
  const hop = Math.max(1, Math.round(sampleRate / perSecond));
  const win = hop * 2;
  const n = Math.max(0, Math.floor((x.length - win) / hop));
  const logE = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    let s = 0;
    for (let j = k * hop, e = j + win; j < e; j++) s += x[j] * x[j];
    logE[k] = Math.log10(s / win + 1e-9);
  }
  const out = new Float32Array(n);
  for (let k = 1; k < n; k++) out[k] = Math.max(0, logE[k] - logE[k - 1]);
  return zNorm(out);
}

function zNorm(a: Float32Array): Float32Array {
  let m = 0;
  for (const v of a) m += v;
  m /= a.length || 1;
  let sd = 0;
  for (const v of a) sd += (v - m) ** 2;
  sd = Math.sqrt(sd / (a.length || 1)) || 1;
  for (let i = 0; i < a.length; i++) a[i] = (a[i] - m) / sd;
  return a;
}

/** In-place radix-2 FFT. */
function fft(re: Float64Array, im: Float64Array, inverse = false) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = ((inverse ? 2 : -2) * Math.PI) / len;
    const wr = Math.cos(ang), wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let j = 0; j < len / 2; j++) {
        const a = i + j, b = a + len / 2;
        const xr = re[b] * cr - im[b] * ci, xi = re[b] * ci + im[b] * cr;
        re[b] = re[a] - xr; im[b] = im[a] - xi;
        re[a] += xr; im[a] += xi;
        const t = cr * wr - ci * wi; ci = cr * wi + ci * wr; cr = t;
      }
    }
  }
  if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
}

/**
 * Cross-correlation of `other` against `ref` for every lag: score[lag] = Σ other[i]·ref[i+lag],
 * divided by √overlap so short overlaps don't win by luck. Returns the best lag (samples, may be negative).
 */
function xcorrFFT(ref: Float32Array, other: Float32Array, minOverlap: number) {
  let n = 1;
  while (n < ref.length + other.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  ar.set(ref); br.set(other);
  fft(ar, ai); fft(br, bi);
  // ref ⋆ other: A · conj(B)
  for (let k = 0; k < n; k++) {
    const r = ar[k] * br[k] + ai[k] * bi[k];
    const i = ai[k] * br[k] - ar[k] * bi[k];
    ar[k] = r; ai[k] = i;
  }
  fft(ar, ai, true);
  const lags: number[] = [], scores: number[] = [];
  for (let lag = -(other.length - 1); lag < ref.length; lag++) {
    const overlap = Math.min(ref.length, other.length + lag) - Math.max(0, lag);
    if (overlap < minOverlap) continue;
    lags.push(lag);
    scores.push(ar[(lag + n) % n] / Math.sqrt(overlap));
  }
  return peak(lags, scores, Math.round(minOverlap / 20));
}

/** Best score, how far it stands out (z) and how far above the runner-up outside its neighbourhood. */
function peak(lags: number[], scores: number[], guard: number) {
  if (!scores.length) return { lag: 0, z: 0, margin: 0, frac: 0 };
  let bi = 0;
  for (let i = 1; i < scores.length; i++) if (scores[i] > scores[bi]) bi = i;
  let m = 0;
  for (const s of scores) m += s;
  m /= scores.length;
  let sd = 0;
  for (const s of scores) sd += (s - m) ** 2;
  sd = Math.sqrt(sd / scores.length) || 1;
  let second = -Infinity;
  for (let i = 0; i < scores.length; i++) if (Math.abs(lags[i] - lags[bi]) > guard && scores[i] > second) second = scores[i];
  // parabolic interpolation for sub-sample accuracy
  let frac = 0;
  if (bi > 0 && bi < scores.length - 1 && lags[bi - 1] === lags[bi] - 1 && lags[bi + 1] === lags[bi] + 1) {
    const a = scores[bi - 1], b = scores[bi], c = scores[bi + 1];
    const d = a - 2 * b + c;
    if (d < 0) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d));
  }
  return { lag: lags[bi], frac, z: (scores[bi] - m) / sd, margin: Number.isFinite(second) ? (scores[bi] - second) / sd : 10 };
}

/**
 * Brute-force correlation over a small lag range (fine pass). ref[i + lag] ~ other[i].
 * Returns the best lag and its Pearson correlation (0..1 how alike the two signals really are),
 * and whether the peak sits inside the window (an edge peak means the true lag is outside it).
 */
function xcorrRange(ref: Float32Array, other: Float32Array, lo: number, hi: number) {
  let best = lo, bestR = -Infinity;
  const rs: number[] = [];
  for (let lag = lo; lag <= hi; lag++) {
    let s = 0, so = 0, sr = 0;
    const i0 = Math.max(0, -lag), i1 = Math.min(other.length, ref.length - lag);
    for (let i = i0; i < i1; i++) { const a = other[i], b = ref[i + lag]; s += a * b; so += a * a; sr += b * b; }
    const r = so > 0 && sr > 0 ? s / Math.sqrt(so * sr) : -1;
    rs.push(r);
    if (r > bestR) { bestR = r; best = lag; }
  }
  const k = best - lo;
  let frac = 0;
  if (k > 0 && k < rs.length - 1) {
    const d = rs[k - 1] - 2 * rs[k] + rs[k + 1];
    if (d < 0) frac = Math.max(-0.5, Math.min(0.5, (0.5 * (rs[k - 1] - rs[k + 1])) / d));
  }
  return { lag: best, frac, r: bestR, inside: k > 2 && k < rs.length - 3 };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

// ---------- per-asset audio cache ----------

interface Track { asset: MediaAsset; file: string; coarse?: Float32Array }

/** Onset envelope of the whole file (up to 4 hours), streamed so long recordings stay light. */
async function coarseEnv(t: Track) {
  if (!t.coarse) {
    const e = await energyFrames(t.file, 4000, 4000 / COARSE, `atrim=end=${4 * 3600},${VOICE}`);
    const out = new Float32Array(e.length);
    let prev = Math.log10(e[0] + 1e-9);
    for (let k = 1; k < e.length; k++) { const l = Math.log10(e[k] + 1e-9); out[k] = Math.max(0, l - prev); prev = l; }
    t.coarse = zNorm(out);
  }
  return t.coarse;
}

/**
 * Offset (seconds) such that `other` starts at ref time `lag`, near `guess`, to ~1 ms.
 * Checks three loud stretches of the overlap; the median wins. `search` is the ± window in seconds.
 */
async function refine(ref: Track, other: Track, guess: number, search: number): Promise<{ lag: number; ok: number; drift: number } | null> {
  const a = Math.max(0, guess), b = Math.min(ref.asset.duration, guess + other.asset.duration);
  const span = b - a;
  if (span < 4) return null;
  const len = Math.min(30, span * 0.3);
  // prefer loud stretches (from the coarse envelope) near 20% / 50% / 80% of the overlap
  const env = other.coarse;
  const picks = [0.2, 0.5, 0.8].map((f) => {
    let best = a + f * span - len / 2;
    if (env?.length) {
      let bestE = -Infinity;
      for (let k = -4; k <= 4; k++) {
        const s = Math.max(a, Math.min(b - len, a + f * span - len / 2 + k * len * 0.25));
        const i0 = Math.floor((s - guess) * COARSE), i1 = Math.min(env.length, i0 + Math.floor(len * COARSE));
        let e = 0;
        for (let i = Math.max(0, i0); i < i1; i++) e += Math.max(0, env[i]);
        if (e > bestE) { bestE = e; best = s; }
      }
    }
    return Math.max(a, Math.min(b - len, best));
  });
  const results: { lag: number; t: number; r: number }[] = [];
  for (const s of picks) {
    const sr = 16000;
    const o = onsetEnvelope(await pcmRange(other.file, sr, s - guess, len, VOICE), sr, FINE);
    const r0 = Math.max(0, s - search - 0.05);
    const r = onsetEnvelope(await pcmRange(ref.file, sr, r0, len + 2 * search + 0.1, VOICE), sr, FINE);
    // o[i] (other time s-guess+i/FINE, ref time s+i/FINE when lag==guess) ~ r[i + (s - r0)*FINE + d]
    const base = Math.round((s - r0) * FINE);
    const p = xcorrRange(r, o, base - Math.round(search * FINE), base + Math.round(search * FINE));
    if (p.r < 0.2 || !p.inside) continue;
    results.push({ lag: guess + (p.lag + p.frac - base) / FINE, t: s, r: p.r });
  }
  if (!results.length) return null;
  const lag = median(results.map((r) => r.lag));
  const agree = results.filter((r) => Math.abs(r.lag - lag) < 0.004);
  // last step: sample-level match of the raw sound around the best window
  // trusted when two windows agree to the millisecond, or one stands out very clearly
  const ph = (await Promise.all(picks.map(async (t) => ({ t, p: await phatRefine(ref, other, lag, t).catch(() => null) }))))
    .flatMap(({ t, p }) => (p ? [{ ...p, t }] : []));
  let exact: number | null = null;
  for (const p of ph) {
    const near = ph.filter((q) => Math.abs(q.lag - p.lag) < 0.001);
    if (near.length >= 2) { exact = median(near.map((q) => q.lag)); break; }
  }
  if (exact == null) { const top = [...ph].sort((a, b) => b.ratio - a.ratio)[0]; if (top && top.ratio > 12) exact = top.lag; }
  // clock drift: only from the sample-accurate matches, first vs last window
  const good = ph.filter((q) => exact != null && q.ratio > 9 && Math.abs(q.lag - exact) < 0.05).sort((a, b) => a.t - b.t);
  const drift = good.length > 1 && good[good.length - 1].t - good[0].t > 30 ? (good[good.length - 1].lag - good[0].lag) / (good[good.length - 1].t - good[0].t) : 0;
  return { lag: exact ?? lag, ok: exact != null ? Math.max(agree.length / 3, 0.9) : agree.length / 3, drift };
}

/**
 * GCC-PHAT on the waveforms (whitened cross-spectrum): finds the delay to a fraction of a millisecond
 * even when the two mics sound different. Only trusts a peak that clearly stands out; searches ±40 ms.
 */
async function phatRefine(ref: Track, other: Track, guess: number, at: number): Promise<{ lag: number; ratio: number } | null> {
  const sr = 16000, len = 15, search = 0.06;
  const s = Math.max(guess, at);
  const o = await pcmRange(other.file, sr, s - guess, len, "highpass=f=80");
  const r0 = Math.max(0, s - search);
  const r = await pcmRange(ref.file, sr, r0, len + 2 * search, "highpass=f=80");
  if (o.length < sr * 2 || r.length < sr * 2) return null;
  let n = 1;
  while (n < o.length + r.length) n <<= 1;
  const ar = new Float64Array(n), ai = new Float64Array(n), br = new Float64Array(n), bi = new Float64Array(n);
  // Hann taper so the window edges don't correlate
  const taper = (x: Float32Array, out: Float64Array) => { for (let i = 0; i < x.length; i++) out[i] = x[i] * (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (x.length - 1))); };
  taper(r, ar); taper(o, br);
  fft(ar, ai); fft(br, bi);
  for (let k = 0; k < n; k++) {
    // voice band only: rumble, hiss and room boom differ per mic and would drown the match once whitened
    const f = (Math.min(k, n - k) * sr) / n;
    if (f < 250 || f > 4000) { ar[k] = 0; ai[k] = 0; continue; }
    const re = ar[k] * br[k] + ai[k] * bi[k], im = ai[k] * br[k] - ar[k] * bi[k];
    const mag = Math.pow(Math.hypot(re, im), 0.85) + 1e-12; // PHAT-β: whiten most of the spectrum
    ar[k] = re / mag; ai[k] = im / mag;
  }
  fft(ar, ai, true);
  const base = Math.round((s - r0) * sr), w = Math.round(search * sr);
  let best = base, bv = -Infinity;
  const vals: number[] = [];
  for (let lag = base - w; lag <= base + w; lag++) {
    const v = ar[(lag + n) % n];
    vals.push(Math.abs(v));
    if (v > bv) { bv = v; best = lag; }
  }
  const sorted = [...vals].sort((a, b) => a - b);
  const med = sorted[Math.floor(sorted.length / 2)] || 1e-12;
  if (bv / med < 5 || Math.abs(best - base) >= w - 2) return null;
  const a = ar[(best - 1 + n) % n], c = ar[(best + 1) % n];
  const d = a - 2 * bv + c;
  const frac = d < 0 ? Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : 0;
  return { lag: guess + (best + frac - base) / sr, ratio: bv / med };
}

/** Coarse + fine audio match of `other` against `ref`. */
async function audioMatch(ref: Track, other: Track, seconds: number) {
  const R = await coarseEnv(ref);
  // the other file only needs its first stretch to be found anywhere in the reference
  const O = (await coarseEnv(other)).subarray(0, seconds * COARSE);
  if (R.length < COARSE * 5 || O.length < COARSE * 5) return { lag: 0, confidence: 0, drift: 0 };
  const p = xcorrFFT(R, O, Math.min(COARSE * 10, Math.floor(Math.min(R.length, O.length) * 0.5)));
  let lag = (p.lag + p.frac) / COARSE;
  const coarseConf = Math.max(0, Math.min(1, ((p.z - 4) / 8) * Math.min(1, p.margin / 2)));
  const f = await refine(ref, other, lag, 0.25).catch(() => null);
  if (f) lag = f.lag;
  const confidence = f ? Math.min(1, 0.5 * coarseConf + 0.5 * f.ok + (f.ok === 1 ? 0.15 : 0)) : coarseConf * 0.7;
  return { lag, confidence, drift: f?.drift ?? 0 };
}

/** Time of the sharpest transient (clap, slate) in the first `within` seconds. */
async function clapTime(t: Track, within: number): Promise<number | null> {
  const sr = 16000;
  const x = await pcmRange(t.file, sr, 0, Math.min(within, t.asset.duration), "highpass=f=300");
  if (x.length < sr) return null;
  const env = onsetEnvelope(x, sr, FINE);
  let bi = 0;
  for (let i = 1; i < env.length; i++) if (env[i] > env[bi]) bi = i;
  return env[bi] > 6 ? bi / FINE : null;
}

// ---------- entry point ----------

export interface SyncOptions {
  thorough?: boolean;
  onProgress?: (p: number, m: string) => void;
  /** Files already placed (adding to an existing group): index -> offset. They stay where they are. */
  fixed?: Map<number, number>;
  /** Same key = same camera. Lets a later file be placed from its camera's own clock when its sound can't be matched. */
  camera?: string[];
  /** Recording start times from file metadata (seconds), used with `camera`. */
  created?: (number | undefined)[];
}

/** Lines up `assets` (index 0..n-1) with the chosen method. */
export async function syncAngles(assets: MediaAsset[], method: SyncMethod, opts: SyncOptions = {}): Promise<SyncResult> {
  const { onProgress, fixed } = opts;
  const tracks: Track[] = assets.map((a) => ({ asset: a, file: assetPath(a) }));
  const n = assets.length;
  const lag = new Array<number>(n).fill(0); // start time relative to the reference
  const conf = new Array<number>(n).fill(0);
  const notes: string[] = [];
  const audio = assets.map((a) => !!a.hasAudio);
  const pinned = (i: number) => !!fixed?.has(i);
  // reference: the longest file with sound (a recorder that ran the whole time sees every camera); placed files first
  const pool = fixed?.size ? [...fixed.keys()] : assets.map((_, i) => i);
  let ref = pool.reduce((bi, i) => (audio[i] && (!audio[bi] || assets[i].duration > assets[bi].duration) ? i : bi), pool[0]);
  if (!audio[ref]) ref = pool[0];
  if (fixed) for (const [i, off] of fixed) { lag[i] = off; conf[i] = 1; }
  conf[ref] = 1;
  const seconds = opts.thorough ? 4 * 3600 : 30 * 60;
  const todo = assets.map((_, i) => i).filter((i) => i !== ref && !pinned(i));

  if (method === "start") {
    for (const i of todo) { lag[i] = lag[ref]; conf[i] = 1; }
    notes.push("All angles start together (no analysis).");
  } else if (method === "timecode") {
    const stamps = await Promise.all(tracks.map((t) => startStamp(t.file).catch(() => ({}) as { timecode?: number; created?: number })));
    const key: "timecode" | "created" | null = stamps.every((s) => s.timecode != null) ? "timecode" : stamps.every((s) => s.created != null) ? "created" : null;
    if (!key) throw new Error("Not every file has a timecode or recording time. Try Audio or Clap sync.");
    notes.push(key === "timecode" ? "Used embedded timecode." : "Used file recording times (camera clocks).");
    for (const i of todo) {
      onProgress?.(0.1 + (0.8 * i) / n, `Checking ${assets[i].name}`);
      lag[i] = lag[ref] + stamps[i][key]! - stamps[ref][key]!;
      conf[i] = key === "timecode" ? 0.7 : 0.4;
      if (audio[i] && audio[ref]) {
        // clocks are only roughly right: let the audio settle it within a few seconds
        await coarseEnv(tracks[i]);
        const f = await refine(tracks[ref], tracks[i], lag[i] - lag[ref], key === "timecode" ? 1 : 3).catch(() => null);
        if (f) { lag[i] = lag[ref] + f.lag; conf[i] = Math.max(conf[i], 0.6 + 0.4 * f.ok); }
      }
    }
  } else if (method === "clap") {
    onProgress?.(0.1, "Finding the clap in each angle");
    const claps = await Promise.all(tracks.map((t, i) => (audio[i] ? clapTime(t, 180) : Promise.resolve(null))));
    if (claps[ref] == null) throw new Error(`No clear clap in the first 3 minutes of ${assets[ref].name}. Try Audio sync.`);
    for (const i of todo) {
      if (claps[i] == null) { notes.push(`No clap found in ${assets[i].name}.`); continue; }
      lag[i] = lag[ref] + claps[ref]! - claps[i]!;
      conf[i] = 0.6;
      await coarseEnv(tracks[i]);
      const f = await refine(tracks[ref], tracks[i], lag[i] - lag[ref], 0.15).catch(() => null);
      if (f) { lag[i] = lag[ref] + f.lag; conf[i] = 0.6 + 0.4 * f.ok; }
    }
  } else {
    // audio
    for (const [k, i] of [ref, ...todo].entries()) {
      onProgress?.(0.05 + (0.35 * k) / n, `Reading audio from ${assets[i].name}`);
      if (audio[i]) await coarseEnv(tracks[i]);
    }
    const done = new Set([ref, ...(fixed?.keys() ?? [])].filter((i) => audio[i]));
    for (const [k, i] of todo.entries()) {
      if (!audio[i]) continue;
      onProgress?.(0.4 + (0.4 * k) / Math.max(1, todo.length), `Lining up ${assets[i].name}`);
      const m = await audioMatch(tracks[ref], tracks[i], seconds);
      lag[i] = lag[ref] + m.lag; conf[i] = m.confidence;
      if (Math.abs(m.drift) > 0.00005) notes.push(`${assets[i].name} drifts about ${Math.round(Math.abs(m.drift) * 3600 * 1000)} ms per hour against ${assets[ref].name}.`);
      if (m.confidence >= 0.5) done.add(i);
    }
    // weak matches (e.g. a camera restarted after the reference stopped): try every file that synced well,
    // again and again while that keeps placing more files
    const tried = new Set<string>();
    for (let progress = true; progress;) {
      progress = false;
      for (const i of todo) {
        if (done.has(i) || !audio[i]) continue;
        for (const j of [...done]) {
          if (j === ref || tried.has(`${i}:${j}`)) continue;
          tried.add(`${i}:${j}`);
          onProgress?.(0.85, `Re-checking ${assets[i].name} against ${assets[j].name}`);
          const m = await audioMatch(tracks[j], tracks[i], seconds);
          if (m.confidence * conf[j] > conf[i]) { lag[i] = lag[j] + m.lag; conf[i] = Math.round(m.confidence * conf[j] * 100) / 100; }
        }
        if (conf[i] >= 0.5) { done.add(i); progress = true; }
      }
    }
  }

  // still unplaced: use its own camera's clock (a later file from a camera that's already placed)
  if (opts.camera && opts.created) {
    const placed = (j: number) => conf[j] >= 0.5 || j === ref || pinned(j);
    for (const i of todo) {
      if (placed(i)) continue;
      const key = opts.camera[i], ci = opts.created[i];
      const sib = assets.map((_, j) => j).filter((j) => j !== i && opts.camera![j] === key && placed(j) && opts.created![j] != null)
        .sort((a, b) => Math.abs(opts.created![a]! - ci!) - Math.abs(opts.created![b]! - ci!))[0];
      if (ci == null || sib == null) continue;
      let guess = lag[sib] + (ci - opts.created[sib]!);
      let c = 0.4;
      // the clock gets it within a few seconds; the sound of whatever overlaps it pins it down
      if (audio[i]) {
        for (const j of assets.map((_, k) => k).filter((k) => placed(k) && audio[k] && k !== i)) {
          const o = guess - lag[j];
          if (o > assets[j].duration - 4 || o + assets[i].duration < 4) continue;
          await coarseEnv(tracks[i]); await coarseEnv(tracks[j]);
          const f = await refine(tracks[j], tracks[i], o, 3).catch(() => null);
          if (f && f.ok > 0) { guess = lag[j] + f.lag; c = 0.6 + 0.4 * f.ok; break; }
        }
      }
      lag[i] = guess; conf[i] = Math.round(c * 100) / 100;
      notes.push(`${assets[i].name} was placed using its camera's clock, next to ${assets[sib].name}${c < 0.6 ? ". Check it and nudge if needed" : ""}.`);
    }
  }
  for (const i of todo) {
    if (method !== "audio") break;
    if (!audio[i] && conf[i] < 0.35) notes.push(`${assets[i].name} has no sound, so it starts with the reference. Nudge it by hand.`);
    else if (conf[i] < 0.35) notes.push(`${assets[i].name} matched weakly. Check it, or try Clap or Timecode sync.`);
  }
  // placed files keep their offsets; otherwise the earliest file starts at 0
  const min = fixed?.size ? 0 : Math.min(...lag);
  return {
    offsets: lag.map((l) => Math.round((l - min) * 10000) / 10000),
    confidence: conf.map((c) => Math.round(c * 100) / 100),
    notes,
  };
}
