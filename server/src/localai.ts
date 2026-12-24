// The free AI: a model that runs on this computer through Ollama. Nothing leaves the computer and nothing is billed.
import type Anthropic from "@anthropic-ai/sdk";
import fs from "node:fs";
import { z } from "zod";

const URL_ = (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/$/, "");
/** Room for the question and the answer, in tokens. 32K takes about 1 GB of graphics memory with the usual model. */
const CONTEXT = Number(process.env.STYLECUT_FREE_CONTEXT) || 32768;
/** What to suggest when nothing suitable is installed: sees pictures and fits an 8 GB graphics card. */
export const SUGGESTED = "qwen3.5:9b";
/** Known to do this job, best first. Anything else that can see pictures is used after these. */
const GOOD = [/^qwen3\.5:(9b|latest)/, /^gemma4:12b/, /^qwen3-vl:8b/, /^qwen3\.5:/, /^gemma4:/, /^qwen3-vl:/];

interface Found { model: string | null; thinks: boolean; problem: string | null }
let found: Found = { model: null, thinks: false, problem: "Still looking for the free AI on this computer." };
export const localModel = () => found.model;
/** Why the free AI can't be used right now, with what to do about it. */
export const localProblem = () => found.problem;

const get = async (path: string, body?: unknown) => {
  const r = await fetch(URL_ + path, { ...(body ? { method: "POST", body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(5000) });
  if (!r.ok) throw new Error(`Ollama answered ${r.status}`);
  return r.json() as Promise<any>;
};

const known = new Map<string, string[]>();
/** Looks for Ollama and a model that can see pictures. Models that run on Ollama's own servers are skipped: those aren't free. */
export async function findLocal(): Promise<Found> {
  try {
    const list = ((await get("/api/tags")).models ?? []).filter((m: any) => !m.remote_host && !m.remote_model && !/[:-]cloud$/.test(m.name)) as { name: string; size: number; digest?: string }[];
    const wish = process.env.STYLECUT_FREE_MODEL?.trim();
    const rank = (n: string) => { const i = GOOD.findIndex((g) => g.test(n)); return i < 0 ? GOOD.length : i; };
    const order = wish ? list.filter((m) => m.name === wish || m.name === `${wish}:latest`) : [...list].sort((a, b) => rank(a.name) - rank(b.name) || Number(a.size > 12e9) - Number(b.size > 12e9) || b.size - a.size);
    for (const m of order) {
      const key = `${m.name} ${m.digest}`;
      if (!known.has(key)) known.set(key, (await get("/api/show", { model: m.name })).capabilities ?? []);
      const can = known.get(key)!;
      if (can.includes("completion") && can.includes("vision")) return (found = { model: m.name, thinks: can.includes("thinking"), problem: null });
    }
    return (found = { model: null, thinks: false, problem: `Ollama is running, but ${wish ? `the model ${wish} isn't installed or can't see pictures` : "it has no model that can see pictures"}. Open PowerShell and run: ollama pull ${wish || SUGGESTED}` });
  } catch {
    return (found = { model: null, thinks: false, problem: `The free AI needs Ollama. Install it from ollama.com, then open PowerShell and run: ollama pull ${SUGGESTED}` });
  }
}
void findLocal();
setInterval(() => void findLocal(), 20_000).unref();

/** One question at a time: the graphics card can't do two, and a waiting one would time out. */
let line: Promise<unknown> = Promise.resolve();
const inLine = <T>(f: () => Promise<T>): Promise<T> => { const p = line.then(f, f); line = p.catch(() => {}); return p; };

interface Message { role: "system" | "user"; content: string; images?: string[] }
/** A picture goes in the same message as the words around it, so the model knows which clip it is looking at. */
function toMessages(system: string, content: Anthropic.Beta.BetaContentBlockParam[] | string): Message[] {
  const out: Message[] = [{ role: "system", content: system }];
  if (typeof content === "string") return [...out, { role: "user", content }];
  let cur: Message = { role: "user", content: "" };
  for (const b of content) {
    if (b.type === "text") cur.content += (cur.content ? "\n" : "") + b.text;
    else if (b.type === "image" && b.source.type === "base64") { (cur.images ??= []).push(b.source.data); if (cur.content) { out.push(cur); cur = { role: "user", content: "" }; } }
  }
  if (cur.content) out.push(cur);
  return out;
}

/** A small model can get stuck repeating itself. With a ceiling on every text and list, the answer always ends. */
function bounded(s: any): any {
  if (s.type === "string") return s.enum || s.maxLength ? s : { ...s, maxLength: 500 };
  if (s.type === "array") return { ...s, items: bounded(s.items), maxItems: s.maxItems ?? 60 };
  if (s.type === "object" && s.properties) return { ...s, properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, bounded(v)])) };
  return s;
}

/** What each field is for. The grammar only fixes the shape, so the meaning has to be in the words. */
function fields(s: any, indent = ""): string {
  if (s.type === "array") return fields(s.items, indent);
  if (s.type !== "object") return "";
  return Object.entries<any>(s.properties ?? {}).map(([k, v]) => {
    const inner = v.type === "array" ? v.items : v, kind = v.type === "array" ? `list of ${v.items?.type ?? "values"}` : v.enum ? "one of the allowed values" : v.type;
    const sub = inner?.type === "object" ? "\n" + fields(inner, indent + "  ") : "";
    return `${indent}- ${k} (${kind})${v.description ? `: ${v.description}` : ""}${sub}`;
  }).join("\n");
}

async function once(messages: Message[], format: unknown, most: number, temperature: number): Promise<string> {
  const began = Date.now();
  const res = await fetch(`${URL_}/api/chat`, {
    method: "POST",
    body: JSON.stringify({ model: found.model, messages, format, stream: true, ...(found.thinks ? { think: false } : {}), keep_alive: "10m", options: { num_ctx: CONTEXT, num_predict: most, temperature } }),
  }).catch(() => { throw new Error("The free AI stopped answering. Check that Ollama is running, then try again"); });
  if (!res.ok || !res.body) throw new Error(`The free AI couldn't answer (${(await res.text().catch(() => "")).slice(0, 200) || res.status})`);
  let text = "", rest = "", why = "";
  const dec = new TextDecoder();
  const read = (l: string) => { if (!l.trim()) return; const j = JSON.parse(l); if (j.error) throw new Error(`The free AI couldn't answer (${j.error})`); text += j.message?.content ?? ""; if (j.done) { why = j.done_reason ?? "stop"; console.log(`free AI: ${((Date.now() - began) / 1000).toFixed(1)}s, read ${j.prompt_eval_count ?? "?"}, wrote ${j.eval_count ?? "?"}${why === "stop" ? "" : `, ${why}`}`); } };
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    rest += dec.decode(chunk, { stream: true });
    const ls = rest.split("\n"); rest = ls.pop()!;
    ls.forEach(read);
  }
  read(rest);
  if (why === "length") throw new Error("The free AI's answer got too long");
  return text;
}

export function askLocal<S extends z.ZodType>(schema: S, o: { system: string; content: Anthropic.Beta.BetaContentBlockParam[] | string; think?: boolean; maxTokens?: number; temperature?: number }): Promise<z.infer<S>> {
  return inLine(async () => {
    if (!found.model) await findLocal();
    if (!found.model) throw new Error(found.problem!);
    const { $schema: _, ...format } = z.toJSONSchema(schema) as Record<string, any>;
    // hard questions get a few lines to work it out first. The model's own thinking mode goes round in circles for minutes
    if (o.think && format.type === "object") {
      format.properties = { thoughts: { type: "string", description: "work it out here first, in short notes, at most 120 words", maxLength: 900 }, ...format.properties };
      format.required = ["thoughts", ...(format.required ?? [])];
    }
    const messages = toMessages(o.system, o.content);
    messages[messages.length - 1].content += `\n\nAnswer with JSON only. Its fields:\n${fields(format)}`;
    const letters = messages.reduce((n, m) => n + m.content.length + (m.images?.length ?? 0) * 1200, 0), most = Math.min(o.maxTokens ?? 8000, CONTEXT / 2);
    if (letters / 3.2 + most > CONTEXT) throw new Error("This is too much to read at once for the free AI");
    const shape = bounded(format);
    let last: Error | null = null;
    // small models slip now and then: once more, a little bolder, is nearly always enough
    for (const temp of o.temperature ? [o.temperature, 0.4] : [0.3, 0.7]) {
      try {
        const text = await once(messages, shape, most, temp);
        // to see what it was asked and what it said, when an edit comes out strange
        if (process.env.STYLECUT_AI_LOG) fs.appendFileSync(process.env.STYLECUT_AI_LOG, JSON.stringify({ asked: messages.map((m) => m.content), pictures: messages.filter((m) => m.images).length, said: text }) + "\n");
        return schema.parse(JSON.parse(text)) as z.infer<S>;
      }
      catch (e) { last = e instanceof z.ZodError || e instanceof SyntaxError ? new Error("The free AI gave an answer that couldn't be used") : (e as Error); if (/Ollama is running/.test(last.message)) break; }
    }
    throw last!;
  });
}
