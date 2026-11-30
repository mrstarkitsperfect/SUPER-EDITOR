import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { z } from "zod";

export const MODEL = process.env.STYLECUT_MODEL ?? "claude-opus-5-5";

let client: Anthropic | null = null;

export function aiEnabled() {
  return !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
}

function getClient() {
  if (!client) client = new Anthropic();
  return client;
}

/**
 * One Claude call that must return JSON matching `schema`.
 * Uses structured outputs plus the server-side refusal fallback.
 */
export async function askStructured<S extends z.ZodType>(
  schema: S,
  opts: { system: string; content: Anthropic.Beta.BetaContentBlockParam[] | string; effort?: "low" | "medium" | "high" },
): Promise<z.infer<S>> {
  const res = await getClient().beta.messages.parse({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: opts.effort ?? "medium", format: betaZodOutputFormat(schema) },
    system: opts.system,
    messages: [{ role: "user", content: opts.content }],
  } as Parameters<Anthropic["beta"]["messages"]["parse"]>[0]);
  if (res.stop_reason === "refusal") throw new Error("Claude declined this request");
  if (res.parsed_output == null) throw new Error("Claude returned no parseable output");
  return res.parsed_output as z.infer<S>;
}
