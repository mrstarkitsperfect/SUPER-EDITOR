import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Job, Learnings, MediaAsset, MulticamGroup, Preset, ScheduledPost, SocialAccount, StorageSettings, Timeline,
} from "../../shared/types.ts";
import type { StoryOptions } from "./story.ts";

export const DATA_DIR = path.resolve(process.env.STYLECUT_DATA ?? path.join(process.cwd(), "data"));
export const DIRS = {
  media: path.join(DATA_DIR, "media"),
  refs: path.join(DATA_DIR, "refs"),
  thumbs: path.join(DATA_DIR, "thumbs"),
  exports: path.join(DATA_DIR, "exports"),
  sfx: path.join(DATA_DIR, "sfx"),
  tmp: path.join(DATA_DIR, "tmp"),
  previews: path.join(DATA_DIR, "previews"),
  /** Finished pieces of exports, so a re-export only renders what changed and a stopped export picks up where it was. */
  render: path.join(DATA_DIR, "render"),
  /** Claude's answers for a job that hasn't finished yet. */
  answers: path.join(DATA_DIR, "answers"),
  models: path.join(DATA_DIR, "models"),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

export interface Cut { id: string; name: string; timeline: Timeline }

export interface DB {
  media: MediaAsset[];
  presets: Preset[];
  multicams: MulticamGroup[];
  timeline: Timeline | null;
  /** Several finished edits of the same footage (a long one, one per activity…). `cutId` is the one in `timeline`. */
  cuts: Cut[];
  cutId: string | null;
  /** What the last story edit was asked for, so "make it 3 episodes instead" can build on it. */
  lastStory?: { mode: string; options: StoryOptions };
  accounts: SocialAccount[];
  posts: ScheduledPost[];
  learnings: Learnings;
  storage: StorageSettings;
  /** Which AI does the thinking. Left out: the free one. */
  ai?: "free" | "claude";
}

const DB_FILE = path.join(DATA_DIR, "db.json");
const empty: DB = { media: [], presets: [], multicams: [], timeline: null, cuts: [], cutId: null, accounts: [], posts: [], learnings: { memory: [], examples: [], approvedCount: 0 }, storage: { clearCacheAfterExport: true, linkByDefault: true } };

/** The project file, or its last good copy if the PC lost power while it was being written. */
function load(): DB {
  for (const f of [DB_FILE, DB_FILE + ".bak"]) {
    if (!fs.existsSync(f)) continue;
    try { return { ...structuredClone(empty), ...JSON.parse(fs.readFileSync(f, "utf8")) }; }
    catch (e) {
      console.error(`Couldn't read ${f}: ${(e as Error).message}`);
      fs.copyFileSync(f, `${f}.damaged-${Date.now()}`);
    }
  }
  return structuredClone(empty);
}
export const db: DB = load();

let saveTimer: NodeJS.Timeout | null = null;
let lastBackup = 0;
function writeNow() {
  saveTimer = null;
  fs.writeFileSync(DB_FILE + ".tmp", JSON.stringify(db));
  if (Date.now() - lastBackup > 60_000 && fs.existsSync(DB_FILE)) { fs.copyFileSync(DB_FILE, DB_FILE + ".bak"); lastBackup = Date.now(); }
  fs.renameSync(DB_FILE + ".tmp", DB_FILE);
}
export function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    // Windows can briefly lock the file (antivirus, backup tools): try again shortly instead of losing the save
    try { writeNow(); } catch (e) { console.warn("save:", (e as Error).message); setTimeout(save, 1000); }
  }, 200);
}
process.on("exit", () => { if (saveTimer) { clearTimeout(saveTimer); try { writeNow(); } catch { /* best effort */ } } });

export const id = (prefix: string) => `${prefix}_${randomUUID().slice(0, 8)}`;

/** Map a public /files url back to a path on disk. */
export function fileFromUrl(url: string): string {
  const rel = decodeURIComponent(url.replace(/^\/files\//, ""));
  const p = path.resolve(DATA_DIR, rel);
  if (!p.startsWith(DATA_DIR)) throw new Error("Bad path");
  return p;
}
export const urlFor = (file: string) => "/files/" + path.relative(DATA_DIR, file).split(path.sep).map(encodeURIComponent).join("/");

export function assetPath(a: MediaAsset) {
  return a.srcPath ?? fileFromUrl(a.url);
}

// ---- jobs ----
const jobs = new Map<string, Job>();

/** Heavy work waits its turn, so importing 200 clips doesn't start 200 ffmpegs at once. */
const LANES: Record<string, { max: number; running: number; waiting: (() => void)[] }> = {
  media: { max: Math.max(1, Math.min(3, Math.floor(os.cpus().length / 4))), running: 0, waiting: [] },
  speech: { max: 1, running: 0, waiting: [] },
  export: { max: 1, running: 0, waiting: [] },
};
async function inLane<T>(lane: string | undefined, fn: () => Promise<T>): Promise<T> {
  const l = lane ? LANES[lane] : undefined;
  if (!l) return fn();
  if (l.running >= l.max) await new Promise<void>((r) => l.waiting.push(r)); // the finishing job hands over its slot
  else l.running++;
  try { return await fn(); } finally {
    const next = l.waiting.shift();
    if (next) next(); else l.running--;
  }
}

export function startJob<T>(kind: string, fn: (update: (p: number, msg: string) => void) => Promise<T>, label?: string, lane?: string): Job<T> {
  const job: Job<T> = { id: id("job"), kind, status: "running", progress: 0, message: lane ? "Waiting its turn" : "Starting", label, startedAt: Date.now() };
  jobs.set(job.id, job);
  // keep the most recent, but never forget one that is still going
  if (jobs.size > 80) for (const [k, j] of jobs) { if (jobs.size <= 80) break; if (j.status !== "running" && Date.now() - (j.endedAt ?? 0) > 60_000) jobs.delete(k); }
  const update = (p: number, msg: string) => {
    job.progress = Math.max(job.progress, Math.min(1, p));
    job.message = msg;
  };
  inLane(lane, () => { job.message = "Starting"; job.startedAt = Date.now(); return fn(update); })
    .then((r) => {
      job.result = r;
      job.status = "done";
      job.progress = 1;
      job.message = "Done";
      job.endedAt = Date.now();
    })
    .catch((e: Error) => {
      console.error(`[job ${kind}]`, e);
      job.status = "error";
      job.error = e.message;
      job.endedAt = Date.now();
    });
  return job;
}
export const getJob = (jid: string) => jobs.get(jid);
/** Recent jobs, newest first, without their (possibly large) results. */
export const listJobs = () => [...jobs.values()].reverse().map(({ result: _r, ...j }) => j);
