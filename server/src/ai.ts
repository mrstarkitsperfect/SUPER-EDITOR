import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import { findLocal, askLocal, localModel, localProblem } from "./localai.ts";
import { DIRS, db, save } from "./store.ts";

export const MODEL = process.env.STYLECUT_MODEL ?? "claude-opus-5-5";

let client: Anthropic | null = null;

const hasKey = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

// ---------- free or paid ----------

export type AIMode = "free" | "claude";
/** Free unless someone picked Claude. A key alone never spends anything, and a free AI that is missing never turns into a paid one. */
export const aiMode = (): AIMode => db.ai ?? (process.env.STYLECUT_AI?.trim().toLowerCase() === "claude" ? "claude" : "free");
/** The AI in use runs on this computer: smaller questions, more of them. */
export const isLocal = () => aiMode() === "free";
export function aiEnabled() {
  return isLocal() ? !!localModel() : hasKey();
}
/** For messages: who is doing the work. */
export const aiName = () => (isLocal() ? "The free AI" : "Claude");
export const aiInfo = () => ({ mode: aiMode(), model: isLocal() ? localModel() : MODEL, hasKey: hasKey(), problem: isLocal() ? localProblem() : hasKey() ? null : "Claude needs an API key: put ANTHROPIC_API_KEY in server/.env and restart the server." });
export async function setAI(mode: AIMode) {
  if (mode === "claude" && !hasKey()) throw new Error("There is no Claude key in server/.env, so there is nothing to switch to.");
  db.ai = mode; save();
  if (mode === "free") await findLocal();
  return aiInfo();
}

function getClient() {
  if (!client) {
    // Keys that aren't tied to one workspace need to say which workspace to bill.
    const ws = process.env.ANTHROPIC_WORKSPACE_ID?.trim();
    client = new Anthropic(ws ? { defaultHeaders: { "anthropic-workspace-id": ws } } : {});
  }
  return client;
}

/** Turns raw API errors into something a person can act on. */
export function friendlyAIError(e: unknown): string {
  const msg = (e as Error)?.message ?? String(e);
  if (/anthropic-workspace-id|not scoped to a workspace/i.test(msg)) {
    return "Your Claude key isn't tied to a workspace. Either make a regular API key in the Claude Console (Settings > API keys, it starts with sk-ant-api) and put it in server/.env as ANTHROPIC_API_KEY, or add ANTHROPIC_WORKSPACE_ID=<your workspace id> to server/.env. Then restart the server.";
  }
  if (/authentication_error|invalid x-api-key|401/i.test(msg)) return "Claude rejected the API key. Check ANTHROPIC_API_KEY in server/.env and restart the server.";
  if (/credit balance|billing/i.test(msg)) return "Your Claude account is out of credits. Add credits in the Claude Console, then try again.";
  return msg;
}

// ---------- what it costs ----------

/** Dollars per million tokens: read, written, read again from the cache. Other models are counted in tokens only. */
const PRICES: Record<string, [number, number, number]> = {
  "claude-opus-5-6": [4, 20, 0.2], "claude-opus-5-5": [4, 20, 0.2], "claude-sonnet-5-6": [2, 10, 0.1], "claude-sonnet-5-5": [2, 10, 0.1],
};
let dollars = 0;
/** What Claude has cost since the server started, or null when this model's price isn't known here. Compare two readings for one job. */
export const spent = () => (PRICES[MODEL] ? dollars : null);

function count(u: { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }) {
  const p = PRICES[MODEL];
  if (p) dollars += (u.input_tokens * p[0] + (u.cache_creation_input_tokens ?? 0) * p[0] * 1.25 + (u.cache_read_input_tokens ?? 0) * p[2] + u.output_tokens * p[1]) / 1e6;
}

// ---------- answers already paid for ----------

const answerFile = (key: unknown) => path.join(DIRS.answers, `${isLocal() ? "free-" : ""}${createHash("sha256").update(JSON.stringify(key)).digest("hex").slice(0, 32)}.json`);
/** Once a job is finished its answers go, so asking again gives a new take instead of the same one. */
export function forgetAnswers() {
  for (const f of fs.readdirSync(DIRS.answers)) if (f.startsWith("free-") === isLocal()) fs.rmSync(path.join(DIRS.answers, f), { force: true });
}

/** One question that must be answered with JSON matching `schema`, by whichever AI is in use. */
export async function askStructured<S extends z.ZodType>(
  schema: S,
  opts: { system: string; content: Anthropic.Beta.BetaContentBlockParam[] | string; effort?: "low" | "medium" | "high"; maxTokens?: number; /** How adventurous the free AI may be, 0 to 1. */ temperature?: number; /** Keep the answer on disk, so a job that stops halfway doesn't pay for it twice. */ keep?: boolean },
): Promise<z.infer<S>> {
  const file = opts.keep ? answerFile([isLocal() ? localModel() : MODEL, opts.effort, opts.system, opts.content, z.toJSONSchema(schema)]) : null;
  if (file && fs.existsSync(file)) {
    try { return schema.parse(JSON.parse(fs.readFileSync(file, "utf8"))); } catch { fs.rmSync(file, { force: true }); }
  }
  if (isLocal()) {
    const out = await askLocal(schema, { system: opts.system, content: opts.content, think: (opts.effort ?? "medium") !== "low", maxTokens: opts.maxTokens, temperature: opts.temperature });
    if (file) fs.writeFileSync(file, JSON.stringify(out));
    return out;
  }
  // structured outputs, plus another model when this one declines. Streamed: a long plan can take minutes, and a plain request that long gets cut off
  const res = await getClient().beta.messages.stream({
    model: MODEL,
    max_tokens: opts.maxTokens ?? 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: opts.effort ?? "medium", format: betaZodOutputFormat(schema) },
    // the instructions are the same for every scene and episode: after the first time they cost a fraction
    system: [{ type: "text", text: opts.system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content: opts.content }],
  } as Parameters<Anthropic["beta"]["messages"]["stream"]>[0]).finalMessage().catch((e: unknown) => { throw new Error(friendlyAIError(e)); });
  count(res.usage);
  if (res.stop_reason === "refusal") throw new Error("Claude declined this request");
  if (res.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off because the plan was too long");
  if (res.parsed_output == null) throw new Error("Claude returned no parseable output");
  if (file) fs.writeFileSync(file, JSON.stringify(res.parsed_output));
  return res.parsed_output as z.infer<S>;
}
