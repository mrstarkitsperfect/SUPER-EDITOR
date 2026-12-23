// Runs speech-to-text in its own process, so a long recording never freezes the editor and a crash in the
// speech engine can't take the editor down. Started by transcribe.ts; talks over the process message channel.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const RATE = 16000;
const require = createRequire(import.meta.url);
let recognizer;

function load(dir, threads) {
  if (recognizer) return;
  const sherpa = require("sherpa-onnx-node");
  const f = (n) => path.join(dir, n);
  recognizer = new sherpa.OfflineRecognizer({
    featConfig: { sampleRate: RATE, featureDim: 80 },
    modelConfig: { transducer: { encoder: f("encoder.int8.onnx"), decoder: f("decoder.int8.onnx"), joiner: f("joiner.int8.onnx") }, tokens: f("tokens.txt"), modelType: "nemo_transducer", numThreads: threads, provider: "cpu" },
  });
}

/** Tokens to words. A token that starts with a space starts a new word; numbers and punctuation can come as a lone space then the character. */
function toWords(r, offset) {
  const words = [];
  let cur = null, open = false;
  for (let i = 0; i < r.tokens.length; i++) {
    const tok = r.tokens[i], start = r.timestamps[i], end = start + (r.durations?.[i] || 0.08);
    const text = tok.replace(/^[\s\u2581]+/, "");
    if (/^[\s\u2581]/.test(tok)) { if (cur?.text) words.push(cur); cur = null; open = true; }
    if (!text) continue;
    if (!cur) { cur = { text: "", start: offset + start, end: offset + end }; open = false; }
    cur.text += text;
    // punctuation gets its own timestamp, often well after the word: don't stretch the word to it
    if (/[\p{L}\p{N}]/u.test(text)) cur.end = offset + end;
  }
  if (cur?.text) words.push(cur);
  void open;
  return words.filter((w) => /[\p{L}\p{N}]/u.test(w.text));
}

async function run({ id, file, model, threads }) {
  load(model, threads);
  const fd = fs.openSync(file, "r");
  try {
    const total = Math.floor(fs.fstatSync(fd).size / 2);
    const words = [];
    let at = 0;
    while (at < total) {
      // about 25 s at a time, ending at the quietest moment between 18 and 28 s so no word is cut in half
      const want = Math.min(total - at, 28 * RATE);
      const buf = Buffer.alloc(want * 2);
      fs.readSync(fd, buf, 0, buf.length, at * 2);
      const pcm = new Float32Array(want);
      for (let i = 0; i < want; i++) pcm[i] = buf.readInt16LE(i * 2) / 32768;
      let n = want;
      if (at + want < total) {
        const hop = RATE / 50, from = 18 * RATE;
        let best = Infinity;
        const e = [];
        for (let i = from; i + hop <= want; i += hop) { let s = 0; for (let k = i; k < i + hop; k++) s += pcm[k] * pcm[k]; e.push(s); }
        for (let i = 4; i < e.length - 4; i++) { let s = 0; for (let k = i - 4; k <= i + 4; k++) s += e[k]; if (s < best) { best = s; n = from + Math.round((i + 0.5) * hop); } }
      }
      const seg = pcm.subarray(0, n);
      let peak = 0;
      for (let i = 0; i < n; i++) { const v = Math.abs(seg[i]); if (v > peak) peak = v; }
      if (peak > 0.003 && n > RATE * 0.2) {
        // quiet phone sound is brought up first: the recognizer misses words it can barely hear
        const gain = peak < 0.5 ? Math.min(12, 0.7 / peak) : 1;
        const s = recognizer.createStream();
        s.acceptWaveform({ sampleRate: RATE, samples: gain === 1 ? Float32Array.from(seg) : seg.map((v) => v * gain) });
        recognizer.decode(s);
        words.push(...toWords(recognizer.getResult(s), at / RATE));
      }
      at += n;
      process.send({ id, progress: at / total });
      await new Promise((r) => setImmediate(r));
    }
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      w.end = Math.max(w.start + 0.04, Math.min(w.end, words[i + 1]?.start ?? w.end));
      w.start = Math.round(w.start * 1000) / 1000; w.end = Math.round(w.end * 1000) / 1000;
    }
    process.send({ id, words });
  } finally { fs.closeSync(fd); }
}

let queue = Promise.resolve();
process.on("message", (m) => { queue = queue.then(() => run(m)).catch((e) => process.send({ id: m.id, error: e?.message ?? String(e) })); });
process.on("disconnect", () => process.exit(0));
