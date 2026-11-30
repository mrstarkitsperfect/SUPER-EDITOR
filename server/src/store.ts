import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import type {
  Job, Learnings, MediaAsset, MulticamGroup, Preset, ScheduledPost, SocialAccount, StorageSettings, Timeline,
} from "../../shared/types.ts";

export const DATA_DIR = path.resolve(process.env.STYLECUT_DATA ?? path.join(process.cwd(), "data"));
export const DIRS = {
  media: path.join(DATA_DIR, "media"),
  refs: path.join(DATA_DIR, "refs"),
  thumbs: path.join(DATA_DIR, "thumbs"),
  exports: path.join(DATA_DIR, "exports"),
  sfx: path.join(DATA_DIR, "sfx"),
  tmp: path.join(DATA_DIR, "tmp"),
  previews: path.join(DATA_DIR, "previews"),
};
for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true });

export interface DB {
  media: MediaAsset[];
  presets: Preset[];
  multicams: MulticamGroup[];
  timeline: Timeline | null;
  accounts: SocialAccount[];
  posts: ScheduledPost[];
  learnings: Learnings;
  storage: StorageSettings;
}

const DB_FILE = path.join(DATA_DIR, "db.json");
const empty: DB = { media: [], presets: [], multicams: [], timeline: null, accounts: [], posts: [], learnings: { memory: [], examples: [], approvedCount: 0 }, storage: { clearCacheAfterExport: true, linkByDefault: true } };

export const db: DB = fs.existsSync(DB_FILE)
  ? { ...empty, ...JSON.parse(fs.readFileSync(DB_FILE, "utf8")) }
  : structuredClone(empty);

let saveTimer: NodeJS.Timeout | null = null;
export function save() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.writeFileSync(DB_FILE + ".tmp", JSON.stringify(db, null, 1));
    fs.renameSync(DB_FILE + ".tmp", DB_FILE);
  }, 200);
}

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
export function startJob<T>(kind: string, fn: (update: (p: number, msg: string) => void) => Promise<T>, label?: string): Job<T> {
  const job: Job<T> = { id: id("job"), kind, status: "running", progress: 0, message: "Starting", label, startedAt: Date.now() };
  jobs.set(job.id, job);
  // keep the 60 most recent
  if (jobs.size > 60) jobs.delete(jobs.keys().next().value!);
  const update = (p: number, msg: string) => {
    job.progress = Math.max(job.progress, Math.min(1, p));
    job.message = msg;
  };
  fn(update)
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
