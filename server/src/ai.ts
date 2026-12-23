import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export const MODEL = process.env.STYLECUT_MODEL ?? "claude-opus-5-5";

let client: Anthropic | null = null;

export function aiEnabled() {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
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

/**
 * One Claude call that must return JSON matching `schema`.
 * Uses structured outputs plus the server-side refusal fallback.
 */
export async function askStructured<S extends z.ZodType>(
  schema: S,
  opts: { system: string; content: Anthropic.Beta.BetaContentBlockParam[] | string; effort?: "low" | "medium" | "high"; maxTokens?: number },
): Promise<z.infer<S>> {
  // streamed: a long plan can take minutes, and a plain request that long gets cut off
  const res = await getClient().beta.messages.stream({
    model: MODEL,
    max_tokens: opts.maxTokens ?? 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: opts.effort ?? "medium", format: betaZodOutputFormat(schema) },
    system: opts.system,
    messages: [{ role: "user", content: opts.content }],
  } as Parameters<Anthropic["beta"]["messages"]["stream"]>[0]).finalMessage().catch((e: unknown) => { throw new Error(friendlyAIError(e)); });
  if (res.stop_reason === "refusal") throw new Error("Claude declined this request");
  if (res.stop_reason === "max_tokens") throw new Error("Claude's answer was cut off because the plan was too long");
  if (res.parsed_output == null) throw new Error("Claude returned no parseable output");
  return res.parsed_output as z.infer<S>;
}
