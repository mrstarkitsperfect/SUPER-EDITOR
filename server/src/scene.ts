// Turns a stretch of an edit into a scene that acts out what is said (ideas.ts has the ideas, stage.ts draws them), and
// puts it back in the edit as one clip. The plain cut stays with it, so it can be changed or taken off again.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { fileURLToPath } from "node:url";
import type { ClipItem, Design, MediaAsset, StageBeat, Timeline } from "../../shared/types.ts";
import type { DesignJob } from "./design-worker.ts";
import { FONTS_DIR } from "./ass.ts";
import { aiEnabled, askStructured } from "./ai.ts";
import { DEFAULT_COLOR, mainTrack, splitAt, timelineWords, type Ctx } from "./engine.ts";
import { ffmpegPath, frameJpeg, HDR_TO_SDR, probe, thumbnail } from "./ffmpeg.ts";
import { turnVideo } from "./storage.ts";
import { grab } from "./grab.ts";
import { haveIdea, lookOver, remember, objectFile, plainIdea, toLines, type Ask, type Idea, type Shown } from "./ideas.ts";
import { frameSize, renderTimeline } from "./render.ts";
import { assetPath, DATA_DIR, db, DIRS, fileFromUrl, id, save, urlFor } from "./store.ts";

type Tell = (p: number, m: string) => void;
const HERE = path.dirname(fileURLToPath(import.meta.url)), r3 = (n: number) => Math.round(n * 1000) / 1000;

// ---------- what it needs once ----------

/** Cuts a person out of a picture (MODNet, Apache-2.0). Runs on this computer. */
const CUTTER = { url: "https://huggingface.co/Xenova/modnet/resolve/main/onnx/model.onnx", sha256: "07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9" };
let fetching: Promise<string | null> | null = null;
function cutter(): Promise<string | null> {
  const file = path.join(DATA_DIR, "models", "cutout.onnx");
  if (fs.existsSync(file)) return Promise.resolve(file);
  return (fetching ??= (async () => {
    const got = await grab(CUTTER.url, 300_000);
    if (!got || createHash("sha256").update(got).digest("hex") !== CUTTER.sha256) return null;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(`${file}.part`, got); fs.renameSync(`${file}.part`, file);
    return file;
  })().finally(() => { fetching = null; }));
}

/** A public domain photo of a general thing. Only the few words of the search leave the computer. */
async function photoOf(about: string, tall: boolean, names: Set<string>): Promise<{ file: string; credit: string } | null> {
  const words = about.toLowerCase().replace(/[^\p{L} ]/gu, " ").split(/\s+/).filter((w) => w.length > 2 && !names.has(w)).slice(0, 4).join(" "); if (!words) return null;
  const base = path.join(DATA_DIR, "photos", createHash("sha1").update(`${words}|${tall}`).digest("hex").slice(0, 16));
  if (fs.existsSync(`${base}.json`)) { const k = JSON.parse(fs.readFileSync(`${base}.json`, "utf8")); return fs.existsSync(k.file) ? k : null; }
  try {
    const r = await fetch(`https://api.openverse.org/v1/images/?q=${encodeURIComponent(words)}&license=cc0,pdm&mature=false&size=large&page_size=12${tall ? "&aspect_ratio=tall" : "&aspect_ratio=wide"}`, { signal: AbortSignal.timeout(12_000) });
    if (!r.ok) return null;
    let tries = 0;
    for (const hit of ((await r.json()) as { results: { url: string; title?: string; creator?: string; license: string; foreign_landing_url?: string; tags?: { name: string }[] | null }[] }).results) {
      if (tries >= 4) break;
      // only a photo that says it shows this; a search always finds something
      const about = `${hit.title ?? ""} ${(hit.tags ?? []).map((t) => t.name).join(" ")}`.toLowerCase(), asked = words.split(" "), fits = asked.filter((w) => about.includes(w.replace(/(?:es|s)$/, ""))).length;
      if (!/^https:/.test(hit.url) || fits < Math.max(1, Math.ceil(asked.length * 0.6)) || /\b(?:map|chart|diagram|logo|document|page|poster|drawing|illustration|engraving|plate|manuscript|newspaper|portrait)\b/.test(about)) continue;
      tries++;
      const p = await fetch(hit.url, { signal: AbortSignal.timeout(20_000) }).then(async (x) => (x.ok && /^image\/(?:jpeg|png|webp)/.test(x.headers.get("content-type") ?? "") ? Buffer.from(await x.arrayBuffer()) : null)).catch(() => null);
      if (!p || p.length < 20_000 || p.length > 40e6) continue;
      const out = { file: `${base}.img`, credit: `${hit.title ?? words}${hit.creator ? `, ${hit.creator}` : ""} (${hit.license.toUpperCase()}) ${hit.foreign_landing_url ?? ""}`.trim() };
      fs.mkdirSync(path.dirname(base), { recursive: true }); fs.writeFileSync(out.file, p); fs.writeFileSync(`${base}.json`, JSON.stringify(out));
      return out;
    }
  } catch (e) { console.warn("photo:", (e as Error).message); }
  return null;
}

// ---------- who is in the picture ----------

const Look = z.object({
  heads: z.enum(["up", "left", "right", "down"]).describe("which way the tops of people's heads point in the pictures. up = upright, normal. left or right = everybody lies on their side"),
  who: z.enum(["one person talking to the camera", "several people", "no person close by"]).describe("who is in the pictures"),
});
/** Looks at a clip once: is it upright, and is it one person who can be cut out? Turns it when it was filmed sideways. */
export async function watch(a: MediaAsset): Promise<void> {
  if (a.onePerson !== undefined || a.design || a.photo || a.hasVideo === false) return;
  if (a.story?.kind === "confessional") { a.onePerson = true; return; } // watched before, for a story
  if (!aiEnabled()) return;
  try {
    const ask = async (vf?: string) => {
      const stills = await Promise.all([0.2, 0.5, 0.8].map((k) => frameJpeg(assetPath(a), a.duration * k, 480, vf && `${vf},scale=480:-2`)));
      return askStructured(Look, { effort: "low", maxTokens: 400, system: "You sort video clips by looking at three stills of each.", content: [...stills.map((s) => ({ type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: s.toString("base64") } })), { type: "text" as const, text: "Three stills of one clip. Which way do the heads point, and who is in it?" }] });
    };
    let r = await ask();
    if (r.heads !== "up") {
      // turned for a second look first: only when that is upright was it really sideways
      const by = r.heads === "left" ? 90 : r.heads === "right" ? 270 : 180, again = await ask(by === 90 ? "transpose=1" : by === 270 ? "transpose=2" : "hflip,vflip");
      if (again.heads === "up") { await turnVideo(a, by); r = again; }
    }
    a.onePerson = r.who === "one person talking to the camera"; save();
  } catch (e) { console.warn("looking at the clip:", (e as Error).message); }
}

// ---------- drawing ----------

function draw(job: DesignJob, tell?: (p: number) => void): Promise<void> {
  const file = path.join(DIRS.tmp, `${id("stage")}.json`);
  fs.writeFileSync(file, JSON.stringify(job));
  return new Promise<void>((ok, no) => {
    const p = spawn(process.execPath, ["--import", "tsx", path.join(HERE, "design-worker.ts"), file], { cwd: path.join(HERE, ".."), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let rest = "", err = "", done = false;
    p.stdout.on("data", (d) => { const ls = (rest += d).split("\n"); rest = ls.pop()!; for (const l of ls) { try { const j = JSON.parse(l); if (j.progress) tell?.(j.progress); if (j.done) done = true; if (j.note) console.warn("scene:", j.note); if (j.using) console.log("cutting people out on:", j.using); } catch { /* not for us */ } } });
    p.stderr.on("data", (d) => { err = (err + d).slice(-3000); });
    p.on("error", no);
    p.on("close", () => (done ? ok() : no(new Error(`The scene couldn't be drawn. ${err.split("\n").filter((l) => /error/i.test(l) && !/reset by peer|muxer|trailer|muxing/i.test(l)).slice(-2).join(" ").slice(0, 300)}`))));
  }).finally(() => fs.rmSync(file, { force: true }));
}

/** Everything the user filmed that says what it shows, best moments first. */
function footage(ctx: Ctx, not: Set<string>, said: string[]): Shown[] {
  // the same recording can be in there twice, as a copy: that would put the speaker behind themselves
  const saying = new Set(said.map((w) => w.toLowerCase())), twice = (m: MediaAsset) => { const has = new Set((m.transcript?.words ?? []).map((w) => w.text.toLowerCase())); return saying.size > 5 && [...saying].filter((w) => has.has(w)).length / saying.size > 0.8; };
  // somebody talking says nothing about what there is to see, until it has been watched
  const talks = (m: MediaAsset) => !m.story && (m.transcript?.words?.length ?? 0) / Math.max(1, m.duration) > 1.3;
  return ctx.media.filter((m) => !twice(m) && !talks(m) && m.hasVideo !== false && !m.builtIn && !m.meme && !m.design && !not.has(m.id) && m.story?.kind !== "confessional" && m.story?.kind !== "unusable").flatMap((m) => {
    // nobody has watched it yet: its name and what is said in it have to do
    if (!m.story) return [{ asset: m, at: Math.max(0, m.duration * 0.3), what: `${m.name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ")}. ${(m.transcript?.words ?? []).slice(0, 25).map((w) => w.text).join(" ")}` }];
    const best = m.story!.moments.slice(0, 2).map((x) => ({ asset: m, at: Math.max(0, Math.min(x.at, m.duration - 2)), what: `${x.what}. ${m.story!.summary}` }));
    return best.length ? best : [{ asset: m, at: Math.max(0, m.duration * 0.3), what: m.story!.summary }];
  });
}

const sceneAt = (tl: Timeline, ctx: Ctx, t: number) => mainTrack(tl).items.find((i): i is ClipItem => i.type === "clip" && t >= i.start - 0.01 && t < i.start + i.duration && !!ctx.media.find((m) => m.id === i.assetId)?.design);

export interface SceneAsk { wish?: string; /** Change the scene that is there instead of making a new one from scratch. */ again?: boolean }

/** Acts out from..to. Returns what to tell the user, or throws when it can't be done. */
export async function actOut(tl: Timeline, from: number, to: number, ctx: Ctx, tell: Tell, ask: SceneAsk = {}): Promise<{ says: string; idea: Idea }> {
  // a scene that is already there goes back to the plain cut first
  for (let old; (old = mainTrack(tl).items.find((i): i is ClipItem => i.type === "clip" && i.start < to - 0.05 && i.start + i.duration > from + 0.05 && !!ctx.media.find((m) => m.id === i.assetId)?.design)); ) { from = Math.min(from, old.start); to = Math.max(to, old.start + old.duration); plainAgain(tl, old, ctx); }
  const all = timelineWords(tl, ctx).filter((w) => w.end > from + 0.05 && w.start < to - 0.05);
  if (all.length < 4) throw new Error("Nobody says enough there to act out. Pick a part where someone talks, and make sure it has a transcript.");
  const words = all.map((w) => ({ text: w.text, start: r3(Math.max(0, w.start - from)), end: r3(Math.min(to, w.end) - from) })), lines = toLines(words), seconds = r3(to - from);

  tell(0.01, "Having a look at it");
  for (const a of new Set(mainTrack(tl).items.flatMap((i) => (i.type === "clip" && i.start < to && i.start + i.duration > from ? [ctx.media.find((m) => m.id === i.assetId)] : [])))) if (a) await watch(a);
  tell(0.02, "Cutting the plain version");
  const plainCut: Timeline = {
    aspect: tl.aspect, color: { ...DEFAULT_COLOR }, captions: { style: "none", position: "bottom" },
    tracks: tl.tracks.filter((t) => t.id === "V1" || t.id === "A1").map((t) => ({ ...t, items: t.id === "V1" ? t.items : [] })),
  };
  const base = await renderTimeline(plainCut, ctx, { range: [from, to], name: "scene-base" }, (p) => tell(0.02 + p * 0.13, "Cutting the plain version"));
  const made: string[] = [base.file];
  try {
    tell(0.15, "Getting the cut-out tool ready");
    const model = await cutter();
    const [W, H] = frameSize(tl.aspect, 1080), info = await probe(base.file), fps = info.fps || 30, tall = W < H;
    const mine = new Set(mainTrack(tl).items.flatMap((i) => (i.type === "clip" && i.assetId && i.start < to && i.start + i.duration > from ? [i.assetId] : [])));
    const names = new Set(ctx.media.flatMap((m) => m.story?.people ?? []).flatMap((n) => n.toLowerCase().split(/\s+/)));
    const crowd = mine.size > 0 && [...mine].some((k) => ctx.media.find((m) => m.id === k)?.onePerson === false);
    const q: Ask = { crowd, lines, seconds, shown: footage(ctx, mine, words.map((w) => w.text)), wish: ask.wish, photos: true };
    // photos are fetched first: a moment that was nothing but a photo nobody has goes, and the ones around it last longer
    const photos = async (i: Idea): Promise<Idea> => {
      for (const b of [...i.beats]) {
        if (!b.photo || b.photo.file) continue;
        const p = await photoOf(b.photo.about, tall, names), k = i.beats.indexOf(b); if (p) { b.photo = { ...b.photo, ...p }; continue; }
        delete b.photo;
        if (b.act === "none" && b.thing === "none" && !b.words && i.beats.length > 2) { i.beats.splice(k, 1); if (k) i.beats[k - 1].end = b.end; else i.beats[0].start = 0; continue; }
        const near = [i.beats[k - 1], i.beats[k + 1]].map((x) => x?.color); b.world = i.beats[k - 1]?.world === "color" && b.act !== "none" ? "dark" : "color"; b.color = i.hand.palette.find((c) => !near.includes(c)) ?? i.accent;
      }
      return i;
    };
    const think = async (o: Ask): Promise<Idea> => photos(await dream(o));
    const dream = async (o: Ask): Promise<Idea> => {
      if (!aiEnabled()) return plainIdea(o);
      try { const r = await haveIdea(o); if (r.beats.length >= Math.min(3, lines.length)) return r; } catch (e) { console.warn("idea:", (e as Error).message); }
      return plainIdea(o);
    };
    tell(0.18, "Coming up with an idea");
    let idea = await think(q);
    const out = path.join(DIRS.media, `${id("scene")}.mp4`);
    const jobFor = async (beats: StageBeat[]): Promise<DesignJob> => {
      const clips: DesignJob["clips"] = {}, things: DesignJob["things"] = {};
      for (const [k, b] of beats.entries()) {
        const a = b.clip && ctx.media.find((m) => m.id === b.clip!.assetId);
        // the light copy is already in normal colour and quick to read
        if (a) clips[k] = a.preview ? { file: fileFromUrl(a.preview), at: b.clip!.at } : { file: assetPath(a), at: b.clip!.at, ...(a.hdr ? { filter: HDR_TO_SDR(a.hdr) } : {}) };
        if (b.object) { const f = objectFile(b.object); if (f) things[b.object] = f; else { b.object = ""; } }
      }
      return { input: base.file, output: out, ffmpeg: ffmpegPath(), fonts: FONTS_DIR, model, W, H, crowd, fps, fpsExpr: String(fps), seconds: Math.min(seconds, info.duration), accent: idea.accent, hand: idea.hand, beats, clips, things };
    };
    const look = async (i: Idea) => {
      const at = i.beats.map((b) => Math.min(b.end - 0.08, b.start + Math.max(0.75, (b.end - b.start) * 0.6))), job = await jobFor(i.beats);
      await draw({ ...job, stills: at });
      return at.map((_, k) => { const f = `${out}-${k}.jpg`, d = fs.readFileSync(f); fs.rmSync(f, { force: true }); return d; });
    };
    // it looks at its own work, and thinks again when it doesn't hold up
    if (idea.usedAI) {
      tell(0.3, "Checking how it looks");
      try {
        const bad = await lookOver(idea.beats, await look(idea), lines);
        console.log(`scene: ${bad.length} of ${idea.beats.length} moments need work`);
        if (bad.length > idea.beats.length / 3) {
          tell(0.38, "Not good enough yet, trying again");
          const next = await think({ ...q, fix: bad.map((b) => `"${idea.beats[b.n].on}": ${b.wrong}`).join("; ").slice(0, 700) });
          if (next.usedAI) { const worse = await lookOver(next.beats, await look(next), lines); if (worse.length / next.beats.length <= bad.length / idea.beats.length) { idea = next; bad.splice(0, bad.length, ...worse); } }
        }
        for (const b of bad) calm(idea.beats[b.n]);
      } catch (e) { console.warn("checking the scene:", (e as Error).message); }
    }
    tell(0.45, "Drawing the scene");
    await draw(await jobFor(idea.beats), (p) => tell(0.45 + p * 0.5, `Drawing the scene ${Math.round(p * 100)}%`));

    remember(lines, idea);

    // into the edit, as one clip
    splitAt(tl, "V1", from); splitAt(tl, "V1", to);
    const v1 = mainTrack(tl), inside = (i: { start: number; duration: number }) => i.start >= from - 0.06 && i.start + i.duration <= to + 0.06;
    const was = v1.items.filter((i): i is ClipItem => i.type === "clip" && inside(i)), got = await probe(out), thumb = path.join(DIRS.thumbs, `${path.basename(out, ".mp4")}.jpg`);
    if (!was.length) throw new Error("There is nothing in that part of the edit.");
    await thumbnail(out, thumb, Math.min(0.8, got.duration / 2));
    const design: Design = { idea: idea.idea, accent: idea.accent, hand: idea.hand, beats: idea.beats, base: was.map((i) => ({ ...i, start: r3(i.start - from) })) };
    const asset: MediaAsset = {
      id: path.basename(out, ".mp4"), name: `Scene: ${words.slice(0, 5).map((w) => w.text).join(" ")}`, url: urlFor(out), thumb: urlFor(thumb), ...got, createdAt: Date.now(), builtIn: true, design,
      transcript: { words }, analysis: { duration: got.duration, scenes: [], silences: [], loudness: null, envelope: [], brightness: 100, saturation: 60, warmth: 0 },
    };
    db.media.push(asset); if (ctx.media !== db.media) ctx.media.push(asset); save();
    const first = v1.items.indexOf(was[0]);
    v1.items.splice(first, was.length, { id: id("it"), type: "clip", start: was[0].start, duration: r3(was.reduce((n, i) => n + i.duration, 0)), assetId: asset.id, srcIn: 0, zoom: 1, volume: 1, transitionIn: was[0].transitionIn } as ClipItem);
    if (tl.captions.style !== "none") tl.captions = { ...tl.captions, look: tl.captions.look ?? "box", accent: tl.captions.accent ?? idea.accent, position: "bottom" };
    tl.audio ??= { channels: "stereo", gainDb: 0, normalize: true, denoise: false, voice: false };
    return { says: `Acted out ${Math.round(seconds)} seconds of talking. The idea: ${idea.idea}`, idea };
  } finally { for (const f of made) fs.rmSync(f, { force: true }); }
}

/** A moment that didn't work, made simple: the person, the place, and the words. */
function calm(b: StageBeat) {
  if (b.thing !== "none") { b.thing = "none"; b.object = ""; b.items = []; } else if (b.world !== "room") { b.world = "room"; delete b.clip; delete b.photo; }
  b.act = b.act === "delete" ? "delete" : "none";
}

/** Takes a scene off again: the shots it was made from come back. */
export function plainAgain(tl: Timeline, it: ClipItem, ctx: Ctx): boolean {
  const d = ctx.media.find((m) => m.id === it.assetId)?.design, v1 = mainTrack(tl), k = v1.items.indexOf(it); if (!d || k < 0) return false;
  // only what is still in the edit of it, in case it was trimmed or split since
  const back = d.base.flatMap((i) => { const a = Math.max(i.start, it.srcIn), b = Math.min(i.start + i.duration, it.srcIn + it.duration); return b - a > 0.03 ? [{ ...i, id: id("it"), start: r3(it.start + a - it.srcIn), duration: r3(b - a), srcIn: r3(i.srcIn + (a - i.start) * (i.speed ?? 1)) }] : []; });
  v1.items.splice(k, 1, ...back);
  return true;
}
export const sceneHere = sceneAt;
