// Speech-to-text. Pluggable: ElevenLabs Scribe when ELEVENLABS_API_KEY is set.
import fs from "node:fs";
import path from "node:path";
import type { Transcript } from "../../shared/types.ts";
import { run } from "./ffmpeg.ts";
import { DIRS, id } from "./store.ts";

export function transcriptionEnabled() {
  return !!process.env.ELEVENLABS_API_KEY;
}

export async function transcribe(file: string): Promise<Transcript> {
  if (!process.env.ELEVENLABS_API_KEY) {
    throw new Error("Transcription needs ELEVENLABS_API_KEY in the server environment");
  }
  // send compact mono audio, not the whole video
  const audio = path.join(DIRS.tmp, `${id("stt")}.mp3`);
  const r = await run("ffmpeg", ["-y", "-v", "error", "-i", file, "-vn", "-ac", "1", "-ar", "16000", "-b:a", "48k", audio]);
  if (r.code !== 0) throw new Error("Could not extract audio: " + r.stderr.slice(-300));
  try {
    const form = new FormData();
    form.append("model_id", process.env.ELEVENLABS_STT_MODEL ?? "scribe_v1");
    form.append("timestamps_granularity", "word");
    form.append("file", new Blob([fs.readFileSync(audio)], { type: "audio/mpeg" }), "audio.mp3");
    const res = await fetch("https://api.elevenlabs.io/v1/speech-to-text", {
      method: "POST",
      headers: { "xi-api-key": process.env.ELEVENLABS_API_KEY },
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
