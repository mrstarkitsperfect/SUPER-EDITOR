// Speech-to-text. Runs on this computer for free (a speech model that downloads once), or through ElevenLabs
// Scribe when ELEVENLABS_API_KEY is set.
import { fork, type ChildProcess } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extract } from "tar-stream";
import type { Transcript } from "../../shared/types.ts";
import { run } from "./ffmpeg.ts";
import { DIRS, id } from "./store.ts";

type Progress = (p: number, m: string) => void;

/** NVIDIA Parakeet TDT 0.6b v3 (CC-BY-4.0), packaged for sherpa-onnx: 25 languages, punctuation, word times. */
const MODEL = {
  name: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2",
  bytes: 488_251_891,
  sha256: "a2bc508667e1016024d4a335627c1f3d866a0b9e70a2279fed299b18e756e3d1",
  files: ["encoder.int8.onnx", "decoder.int8.onnx", "joiner.int8.onnx", "tokens.txt"],
};
const modelDir = path.join(DIRS.models, MODEL.name);
const ready = () => fs.existsSync(path.join(modelDir, "ready"));

const req = createRequire(import.meta.url);
let engine: boolean | undefined;
/** The speech engine is a native add-on: it is there on Windows, Mac and Linux, but check rather than assume. */
function localAvailable() {
  if (process.env.STYLECUT_LOCAL_SPEECH === "0") return false;
  if (engine === undefined) { try { req.resolve("sherpa-onnx-node"); engine = true; } catch { engine = false; } }
  return engine;
}
const cloud = () => !!process.env.ELEVENLABS_API_KEY;

export const transcriptionEnabled = () => cloud() || localAvailable();
export const transcriptionKind = () => (cloud() ? "elevenlabs" : localAvailable() ? "local" : "none");

export async function transcribe(file: string, onProgress?: Progress): Promise<Transcript> {
  if (cloud()) {
    try { return await scribe(file); }
    catch (e) { if (!localAvailable()) throw e; console.warn("ElevenLabs transcription failed, using the one on this computer:", (e as Error).message); }
  }
  if (!localAvailable()) throw new Error("Transcripts need the speech engine. Run npm run setup again, or add ELEVENLABS_API_KEY to server/.env.");
  return local(file, onProgress);
}

// ---------- on this computer ----------

let fetching: Promise<void> | null = null;
/** Gets the speech model once (about 490 MB). A cut-off download carries on where it stopped. */
function ensureModel(onProgress?: Progress): Promise<void> {
  if (ready()) return Promise.resolve();
  return (fetching ??= getModel(onProgress).finally(() => { fetching = null; }));
}

async function getModel(onProgress?: Progress) {
  const part = path.join(DIRS.models, `${MODEL.name}.tar.bz2.part`);
  let err: Error | null = null;
  for (let attempt = 0; attempt < 6; attempt++) {
    let have = fs.existsSync(part) ? fs.statSync(part).size : 0;
    if (have > MODEL.bytes) { fs.rmSync(part); have = 0; }
    if (have === MODEL.bytes) break;
    try {
      const r = await fetch(MODEL.url, { headers: have ? { Range: `bytes=${have}-` } : {} });
      if (!r.ok || !r.body) throw new Error(`the download answered ${r.status}`);
      if (have && r.status !== 206) have = 0;
      const fd = fs.openSync(part, have ? "a" : "w");
      try { for await (const chunk of r.body) { fs.writeSync(fd, chunk); have += chunk.length; onProgress?.(0.3 * (have / MODEL.bytes), `Getting the free speech model, one time only: ${Math.round((have / MODEL.bytes) * 100)}%`); } }
      finally { fs.closeSync(fd); }
      if (have === MODEL.bytes) break;
      throw new Error("the download stopped early");
    } catch (e) { err = e as Error; await new Promise((r) => setTimeout(r, 1500 * (attempt + 1))); }
  }
  if (!fs.existsSync(part) || fs.statSync(part).size !== MODEL.bytes) throw new Error(`Couldn't download the speech model (${err?.message ?? "no connection"}). Check the internet connection and press Transcribe to try again.`);
  onProgress?.(0.3, "Unpacking the speech model");
  const hash = createHash("sha256");
  for await (const c of fs.createReadStream(part)) hash.update(c as Buffer);
  if (hash.digest("hex") !== MODEL.sha256) { fs.rmSync(part); throw new Error("The speech model arrived damaged. Press Transcribe to download it again."); }
  fs.mkdirSync(modelDir, { recursive: true });
  const unbzip2 = req("unbzip2-stream") as () => NodeJS.ReadWriteStream;
  const tar = extract();
  const raw = fs.createReadStream(part);
  const un = unbzip2();
  raw.on("error", (e) => tar.destroy(e)); un.on("error", (e: Error) => tar.destroy(e));
  raw.pipe(un).pipe(tar);
  for await (const entry of tar) {
    const name = path.posix.basename(entry.header.name);
    // only the four files we use, and only into our folder
    if (entry.header.type !== "file" || !MODEL.files.includes(name)) { entry.resume(); continue; }
    const fd = fs.openSync(path.join(modelDir, name), "w");
    try { for await (const c of entry) fs.writeSync(fd, c as Buffer); } finally { fs.closeSync(fd); }
  }
  for (const f of MODEL.files) if (!fs.existsSync(path.join(modelDir, f))) throw new Error("The speech model didn't unpack completely. Press Transcribe to try again.");
  fs.writeFileSync(path.join(modelDir, "ready"), "");
  fs.rmSync(part, { force: true });
}

let worker: ChildProcess | null = null;
let idle: NodeJS.Timeout | null = null;
const waiting = new Map<string, { done: (w: Transcript["words"]) => void; fail: (e: Error) => void; progress?: Progress }>();

function getWorker() {
  if (idle) { clearTimeout(idle); idle = null; }
  if (worker?.connected) return worker;
  const w = fork(fileURLToPath(new URL("./speech-worker.mjs", import.meta.url)), [], { execArgv: [], serialization: "advanced", stdio: ["ignore", "ignore", "pipe", "ipc"] });
  let err = "";
  w.stderr?.on("data", (d) => { err = (err + d).slice(-2000); });
  w.on("message", (m: { id: string; progress?: number; words?: Transcript["words"]; error?: string }) => {
    const x = waiting.get(m.id);
    if (!x) return;
    if (m.progress != null) { x.progress?.(m.progress, "Writing down what's said"); return; }
    waiting.delete(m.id);
    if (m.error) x.fail(new Error("The speech engine couldn't read this recording: " + m.error)); else x.done(m.words ?? []);
  });
  const gone = (why: string) => {
    if (worker === w) worker = null;
    for (const [k, x] of waiting) { waiting.delete(k); x.fail(new Error(why)); }
  };
  w.on("exit", (code) => gone(`The speech engine stopped (${code ?? "crash"}). ${err.split("\n").filter(Boolean).slice(-2).join(" ")}`.trim()));
  w.on("error", (e) => gone(e.message));
  return (worker = w);
}
process.on("exit", () => worker?.kill());

async function local(file: string, onProgress?: Progress): Promise<Transcript> {
  await ensureModel(onProgress);
  const pcm = path.join(DIRS.tmp, `${id("stt")}.pcm`);
  onProgress?.(0.3, "Reading the sound");
  const r = await run("ffmpeg", ["-y", "-v", "error", "-i", file, "-map", "0:a:0", "-af", "aresample=16000:async=1:first_pts=0", "-ac", "1", "-ar", "16000", "-f", "s16le", pcm]);
  try {
    if (r.code !== 0) throw new Error("Couldn't read the sound: " + r.stderr.slice(-300));
    const job = id("stt");
    const words = await new Promise<Transcript["words"]>((done, fail) => {
      waiting.set(job, { done, fail, progress: (p, m) => onProgress?.(0.3 + p * 0.7, m) });
      getWorker().send({ id: job, file: pcm, model: modelDir, threads: Math.max(2, Math.min(8, Math.floor(os.cpus().length / 2))) });
    });
    return { words };
  } finally {
    fs.rmSync(pcm, { force: true });
    // the model holds about 1 GB of memory: let it go when nothing has needed it for a while
    if (!waiting.size) { if (idle) clearTimeout(idle); idle = setTimeout(() => { worker?.kill(); worker = null; }, 90_000); idle.unref(); }
  }
}

// ---------- ElevenLabs ----------

async function scribe(file: string): Promise<Transcript> {
  // send compact mono audio, not the whole video
  const audio = path.join(DIRS.tmp, `${id("stt")}.mp3`);
  const r = await run("ffmpeg", ["-y", "-v", "error", "-i", file, "-vn", "-af", "aresample=16000:async=1:first_pts=0", "-ac", "1", "-ar", "16000", "-b:a", "48k", audio]);
  if (r.code !== 0) throw new Error("Could not extract audio: " + r.stderr.slice(-300));
  try {
    const form = new FormData();
    form.append("model_id", process.env.ELEVENLABS_STT_MODEL ?? "scribe_v1");
    form.append("timestamps_granularity", "word");
    form.append("file", new Blob([fs.readFileSync(audio)], { type: "audio/mpeg" }), "audio.mp3");
    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY! },
      body: form,
    });
    if (!res.ok) throw new Error(`Transcription failed (${res.status}): ${(await res.text()).slice(0, 300)}`);
    const j = (await res.json()) as { words?: { text: string; start: number; end: number; type?: string }[] };
    return {
      words: (j.words ?? [])
        .filter((w) => (w.type ?? "word") === "word" && w.text.trim())
        .map((w) => ({ text: w.text.trim(), start: w.start, end: w.end })),
    };
  } finally {
    fs.rmSync(audio, { force: true });
  }
}
