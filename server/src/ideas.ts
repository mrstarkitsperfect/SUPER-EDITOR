// Where the ideas come from: reads what is said in a stretch of video and works out what the viewer should see on every
// line. The AI thinks in pictures first ("what would this look like if it were real?") and only then in parts of the
// stage. Rules do a plainer version of the same when there is no AI, and tidy up after it when there is.
import fs from "node:fs";
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { MediaAsset, StageAct, StageBeat, StageHand, StageMotion, StageThing, StageWorld } from "../../shared/types.ts";
import { askStructured } from "./ai.ts";

export interface Word { text: string; start: number; end: number }
export interface Line { n: number; start: number; end: number; words: Word[]; text: string }
/** Something the user filmed, by what it shows. */
export interface Shown { asset: MediaAsset; at: number; what: string }

const plain = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}$%.' ]/gu, " ").replace(/\.(?!\d)/g, " ").replace(/\s+/g, " ").trim();
const stem = (w: string) => w.replace(/'s$|[^\p{L}\p{N}]/gu, "").replace(/(?:ing|ies|es|ed|s|y)$/, "");
const DULL = new Set("a an the and or but so if of to in on at by for with from as is are was were be been am do does did have has had i you he she it we they me him her us them my your his its our their this that these those there here what who when where why how not no yes just like really very then than too also can could would will shall should may might must about into out up down over all any some more most much many one gonna wanna got get go going went come came know think thing things say said says well okay ok oh um uh right now because every time only even still back off own same such let lets make made ive im its id ill youre youve theyre theyve were weve hes shes thats theres heres yall took take takes taking first last gave give put puts tell told ass asses damn shit fuck fucking bitch hell crap without within sure hey doing trying try yeah huh guys actually basically every probably kind sort bit lot".split(" "));
const telling = (w: string) => { const p = plain(w).replace(/['.]/g, ""); return p.length > 2 && !DULL.has(p); };

// ---------- objects ----------

const need = createRequire(import.meta.url);
let table: { emoji: string; file: string; keys: Set<string> }[] | null = null;
/** Every object there is a picture of, with the words people use for it. */
function objects() {
  if (table) return table;
  try {
    const dir = path.join(path.dirname(need.resolve("@lobehub/fluent-emoji-3d/package.json")), "assets"), have = new Set(fs.readdirSync(dir));
    const lib = need("emojilib") as Record<string, string[]>;
    table = Object.entries(lib).flatMap(([emoji, keys]) => {
      const code = [...emoji].map((c) => c.codePointAt(0)!.toString(16)), file = [code.join("-"), code.filter((c) => c !== "fe0f").join("-"), `${code.join("-")}-fe0f`].map((c) => `${c}.webp`).find((f) => have.has(f));
      return file ? [{ emoji, file: path.join(dir, file), keys: new Set(keys.map((k) => k.replace(/_/g, " "))) }] : [];
    });
  } catch (e) { console.warn("objects:", (e as Error).message); table = []; }
  return table;
}
const same = (e: string) => e.replace(/\ufe0f/g, "");
export const objectFile = (emoji: string) => objects().find((o) => same(o.emoji) === same(emoji))?.file ?? null;
// smileys, hearts, arrows and signs don't show what somebody is talking about
const SIGN = /^(?:[\u{1F600}-\u{1F64F}\u{1F910}-\u{1F92F}\u{1F970}-\u{1F97A}\u{1F1E6}-\u{1F1FF}]|[\u2190-\u21FF\u2460-\u25FF\u2648-\u2653\u2795-\u27BF\u2B00-\u2BFF]|[\u{1F100}-\u{1F2FF}\u{1F500}-\u{1F505}\u{1F51F}-\u{1F525}\u{1F530}-\u{1F567}\u{1F6A9}-\u{1F6BF}\u{1F6C2}-\u{1F6CB}])/u;
const FIRST: Record<string, string> = { money: "💰", cash: "💵", dollar: "💵", dollars: "💵", rich: "💰", win: "🏆", wins: "🏆", winner: "🏆", won: "🏆", lose: "📉", lost: "📉", salt: "🧂", salty: "🧂", chicken: "🍗", food: "🍽️", cook: "🍳", cooked: "🍳", cooking: "🍳", computer: "💻", phone: "📱", video: "🎬", music: "🎵", song: "🎵", dish: "🍽️", plate: "🍽️", dinner: "🍽️", score: "🧮", scores: "🧮", counting: "🧮", count: "🧮", game: "🎲", games: "🎲", fire: "🔥", time: "⏰", late: "⏰", idea: "💡", ideas: "💡", brain: "🧠", smart: "🧠", house: "🏠", home: "🏠", car: "🚗", drive: "🚗", doctor: "🩺", blood: "🩸", sleep: "🛏️", tired: "🛏️", cold: "❄️", snow: "❄️", hot: "🔥", work: "💼", job: "💼", school: "🎒", love: "❤️", god: "🙏", secret: "🤫", ai: "🤖", robot: "🤖", internet: "🌐", world: "🌍", grow: "🌱", growth: "📈", sales: "📈", target: "🎯", goal: "🎯", mic: "🎤", sing: "🎤", karaoke: "🎤", coffee: "☕", gift: "🎁", christmas: "🎄", queen: "👑", king: "👑", judge: "⚖️", fair: "⚖️", power: "🔌", light: "💡", key: "🔑", door: "🚪", trash: "🗑️", garbage: "🗑️" };
/** The object for a word or a few words ("dice", "salt shaker"), or "". */
export function objectFor(said: string, sure = false): string {
  const p = plain(said), ws = p.split(" ").filter(Boolean);
  for (const w of ws) if (FIRST[w] && objectFile(FIRST[w])) return FIRST[w];
  let best = "", top = 0;
  for (const o of objects()) {
    if (SIGN.test(o.emoji)) continue;
    const name = [...o.keys][0];
    let n = name === p && ws.length > 1 ? 3 : !sure && o.keys.has(p) ? 3 : 0;
    for (const w of ws) if (telling(w)) n += name === w ? 3 : o.keys.has(w) ? 1.5 : o.keys.has(w.replace(/s$/, "")) ? 1.4 : 0;
    if (n > top) { top = n; best = o.emoji; }
  }
  return top >= (sure ? 3 : 1.4) ? best : "";
}

/** Is this object one the words talk about? */
function relates(emoji: string, text: string): boolean {
  const o = objects().find((x) => same(x.emoji) === same(emoji)); if (!o) return false;
  const has = new Set([...o.keys].flatMap((k) => k.split(" ")).filter((k) => k.length > 2).map(stem));
  return plain(text).split(" ").some((w) => telling(w) && (has.has(stem(w)) || (FIRST[w] && same(FIRST[w]) === same(emoji))));
}
/** The few words of a line that carry it: whole, in the order they were said, never "so that was a". */
function keyWords(line: Line, on: string, asked: string): string {
  const ws = line.words, st = ws.map((w) => stem(plain(w.text))), want = asked.split(/\s+/).map((w) => stem(plain(w))).filter(Boolean), good = (i: number) => !!ws[i] && telling(ws[i].text);
  let a = -1, b = -1;
  // what was asked for, if it was really said like that
  if (want.length) for (let i = 0; i + want.length <= ws.length && a < 0; i++) if (want.every((w, k) => st[i + k] === w)) { a = i; b = i + want.length - 1; }
  while (a >= 0 && a <= b && !good(a)) a++;
  while (a >= 0 && b >= a && !good(b)) b--;
  // "family never" stops too early, and "wanted was peace" isn't how anyone would write it
  if (a >= 0 && b > a && /^(?:never|nobody|nothing|no|not|\w+n't)$/i.test(ws[b].text) && good(b + 1)) { b++; if (b - a > 2) a = b - 1; }
  const odd = a >= 0 && ws.slice(a, b + 1).some((w, i) => !good(a + i) && !/^(?:in|on|the|of|and|a|an|to|my|for|with)$/i.test(plain(w.text)));
  if (a < 0 || a > b || b - a > 2 || odd) {
    const inside = a >= 0 && a <= b ? [a, b] : [0, ws.length - 1], hit = ws.findIndex((w, i) => i >= inside[0] && i <= inside[1] && stem(plain(w.text)) === stem(plain(on)));
    a = good(hit) ? hit : ws.map((w, i) => ({ i, n: good(i) ? w.text.length + (/\d/.test(w.text) ? 9 : 0) : 0 })).sort((x, y) => y.n - x.n)[0]?.i ?? -1;
    if (!good(a)) return "";
    b = a; if (/^(?:never|nobody|nothing|no|not|\w+n't)$/i.test(ws[a].text) && good(b + 1)) b++; else if (good(a - 1) && !/[.,!?]$/.test(ws[a - 1].text)) a--; else if (good(b + 1) && !/[.,!?]$/.test(ws[b].text)) b++;
  }
  return ws.slice(a, b + 1).map((w) => w.text).join(" ").replace(/[“”"*#_]/g, "").replace(/[.,;:]+$/, "");
}
/** Things nobody should get a gag over. */
const HEAVY = /\b(?:died|dies|dying|dead|death|passed away|funeral|grave|cancer|tumou?r|diabet\w*|amputat\w*|stroke|heart attack|hospital|surgery|miscarr\w*|abus\w*|suicid\w*|overdos\w*|depress\w*|divorced?|grie[fv]\w*|crying|cried|murder\w*|killed|shot|assault\w*)\b/i;
/** What a line does to the person who says it, when it says so itself. */
const CUES: [RegExp, StageAct[]][] = [
  [/\b(?:never|nothing|nobody|gone|fake|no way|didn't|not real|deleted?|cancel(?:led)?|erased?)\b/i, ["vanish", "delete", "slices"]],
  [/\b(?:everybody|everyone|everywhere|all of us|again and again|keeps?|every (?:day|time|year|single))\b/i, ["copies"]],
  [/\b(?:huge|biggest|bigger|best|proud|boss|strong|winner|winning|a lot more)\b/i, ["grow"]],
  [/\b(?:tiny|small|little|cheap|less|embarrass\w*|shy|losing|loser|lost)\b/i, ["shrink"]],
  [/\b(?:cold|freezing|scared|scream\w*|loud|angry|mad|shock\w*|hit|slam\w*|crash\w*|boom)\b/i, ["shake"]],
  [/\b(?:changed?|changing|upside|turned|flipped|crazy|insane|wild)\b/i, ["flip", "bend"]],
  [/\b(?:broke|broken|split|messed|confus\w*|cut|chopped|divorc\w*)\b/i, ["slices"]],
  [/\b(?:suddenly|until|wait|stopp?e?d?|froze|that moment)\b/i, ["freeze"]],
  [/\b(?:stretch\w*|twist\w*|lie[sd]?|lying|maths?|calculat\w*)\b/i, ["bend"]],
];

// ---------- what was said, in lines ----------

export function toLines(words: Word[]): Line[] {
  const out: Word[][] = [[]];
  for (const w of words) {
    const cur = out[out.length - 1], last = cur[cur.length - 1];
    if (last && (/[.!?]$/.test(last.text) || w.start - last.end > 0.55 || cur.length >= 9 || (cur.length >= 4 && /[,;:]$/.test(last.text)) || (cur.length >= 5 && /^(?:and|but|because|so|or|then|like|which|that's|when)$/i.test(w.text)))) out.push([w]);
    else cur.push(w);
  }
  // a leftover word or two belongs to the line before
  for (let i = out.length - 1; i > 0; i--) if (out[i].length < 3 && out[i][0].start - out[i - 1][out[i - 1].length - 1].end < 0.5 && out[i - 1].length < 9) { out[i - 1].push(...out[i]); out.splice(i, 1); }
  return out.filter((l) => l.length).map((l, i) => ({ n: i + 1, start: l[0].start, end: l[l.length - 1].end, words: l, text: l.map((w) => w.text).join(" ") }));
}

/** The user's own footage that shows what is asked for, best first. */
export function findShown(show: string, all: Shown[], used: Set<string>): Shown | null {
  const want = new Set(plain(show).split(" ").filter(telling).map(stem).filter((w) => w.length > 2)); if (!want.size) return null;
  let best: Shown | null = null, top = 0;
  for (const s of all) {
    const has = new Set(plain(s.what).split(" ").map(stem)); let n = 0; for (const w of want) if (has.has(w)) n++;
    const score = n / Math.sqrt(want.size) + (n ? 0.4 / Math.sqrt(has.size) : 0) - (used.has(s.asset.id) ? 0.5 : 0);
    if (score > top) { top = score; best = s; }
  }
  return top >= 0.75 ? best : null;
}

// ---------- the AI has the idea ----------

const Picture = z.object({
  mood: z.string().describe("in three words: what kind of moment this is (joking, bragging, confessing, explaining, angry…)"),
  pictures: z.array(z.object({
    line: z.number().describe("number of the line"),
    see: z.string().describe("what the viewer SEES, literally, if these words became real around the speaker. One concrete picture with a thing or a place in it, at most 15 words. No feelings, no abstract words"),
  })).describe("one for every line, in order"),
  idea: z.string().describe("one running idea that ties the best pictures together, in one sentence. It must only fit THIS speech and no other video"),
});

const WORLDS: Record<StageWorld, string> = {
  room: "where they really are. Only to come back down to earth, once or twice",
  footage: "a clip the user filmed of the very thing being talked about (say which in show). The strongest one when a clip fits",
  photo: "a photo of a general place or thing (say what in show: \"server room\", \"crowded stadium\", \"empty desert\"). Never a named place or person",
  wall: "every place shown so far comes back as a wall of prints. For a summary or a list that piles up",
  empty: "nothing: the checkerboard of an editing app. For something fake, missing, erased, made up",
  color: "one flat loud colour, like a sticker. For a punchline or a hard statement",
  dark: "lights out, one spotlight. For a confession, a doubt, a secret, a question",
  numbers: "the speaker is made of live digits. For counting, data, money, computers, maths",
};
const ACTS: Record<StageAct, string> = {
  none: "nothing", delete: "the room is selected and the delete key wipes it. For no, never, not real, gone, take away", copies: "copies of the speaker fill the frame. For everybody, again and again, a crowd", shrink: "they get tiny. For feeling small, less, cheap", grow: "they get huge. For more, big, confident",
  shake: "they tremble. For shock, anger, loud, cold", flip: "upside down and back. For changed everything, turned around, crazy", slices: "cut into strips that slide apart. For broken, split, confused, messed with", vanish: "they crumble into squares. For left, disappeared, over, forgot", bend: "bent by a grid. For stretched, twisted, bending the truth, maths", freeze: "black and white freeze frame. For the exact moment something went wrong",
};
const THINGS: Record<StageThing, string> = {
  none: "nothing", one: "the object drops in beside them", big: "a big one", tiny: "a very small one, for \"barely any\"", giant: "a giant one rises behind them", rain: "it rains the object. For a lot, too much, everywhere", orbit: "it circles their head. For thinking, dizzy, obsessed",
  pile: "labelled blocks stack up (items: 2 to 5 labels). For adding up", less: "a stack that loses block after block (items). For less and less", list: "a checklist that ticks itself (items: 2 to 5; start one with \"x \" to cross it out)", count: "a number that races (from, to, and words for what it counts)", meter: "a bar that fills or empties (from, to between 0 and 100)", versus: "two sides against each other (items: exactly 2)", phone: "a phone playing the clip in show", stamp: "words stamped across (words). For a verdict", board: "an airport board flips from line to line (items). For changing plans, places, news",
};

const MOTIONS: Record<StageMotion, string> = {
  drop: "falls in and lands", rise: "comes up from below", cross: "flies across", bounce: "keeps bouncing", swing: "hangs on a rope and swings", swell: "starts tiny and keeps growing", wither: "shrivels away to nothing", chase: "runs past again and again", hat: "lands on the speaker's head", spin: "spins", hit: "is thrown at the speaker and falls down", peek: "peeks in from the side",
};
const keys = <K extends string>(o: Record<K, string>) => Object.keys(o) as [K, ...K[]];
const Beats = (w: Record<StageWorld, string>, a: Record<StageAct, string>, t: Record<StageThing, string>) => z.object({
  beats: z.array(z.object({
    line: z.number().describe("number of the line it happens on"),
    on: z.string().describe("the ONE word in that line it happens on, copied from it: the word that makes you think of the picture"),
    world: z.enum(keys(w)),
    show: z.string().describe("for footage, photo and phone: what it shows, in 2 to 6 words. Otherwise empty"),
    act: z.enum(keys(a)),
    thing: z.enum(keys(t)),
    object: z.string().describe("the thing itself as one emoji, for one, big, tiny, giant, rain, orbit, pile, less, meter. Otherwise empty"),
    motion: z.enum(keys(MOTIONS)).describe("how the object moves, for one, big and tiny: the way that fits what is said"),
    words: z.string().describe("one to three big words behind the head, taken from what is said. Empty when the picture says enough"),
    items: z.array(z.string()).describe("short labels for pile, less, list, versus and board, one to three words each, from what is said. Otherwise empty"),
    from: z.number().describe("for count and meter, otherwise 0"), to: z.number().describe("for count and meter, otherwise 0"),
  })).describe("in the order they happen"),
});

const list = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `- ${k}: ${v}`).join("\n");
const numbered = (lines: Line[]) => lines.map((l) => `${l.n}. [${(l.end - l.start).toFixed(1)}s] ${l.text}`).join("\n");

export interface Idea { idea: string; accent: string; hand: StageHand; beats: StageBeat[]; usedAI: boolean }

// ---------- never the same twice ----------

/** What earlier edits looked like, kept for all projects on this computer. */
interface Past { of: string; idea: string; hand: StageHand; did: string[]; /** Where it started. */ open?: string }
const PAST = path.join(process.env.STYLECUT_IDEAS || path.join(os.homedir(), ".stark-choppa"), "ideas.json");
const past = (): Past[] => { try { return JSON.parse(fs.readFileSync(PAST, "utf8")); } catch { return []; } };
const clipKey = (lines: Line[]) => createHash("sha1").update(plain(lines.map((l) => l.text).join(" "))).digest("hex").slice(0, 12);
const didOf = (b: StageBeat) => [b.act !== "none" ? b.act : "", b.thing !== "none" ? `${b.thing}${b.object ? ` ${b.object}` : ""}` : "", b.world !== "room" ? b.world : ""].filter(Boolean).join(" + ");
export function remember(lines: Line[], i: Idea) {
  try { fs.mkdirSync(path.dirname(PAST), { recursive: true }); fs.writeFileSync(PAST, JSON.stringify([...past(), { of: clipKey(lines), idea: i.idea, hand: i.hand, did: i.beats.map(didOf).filter(Boolean), open: i.beats[0] ? `${i.beats[0].world} ${i.beats[0].act}` : "" }].slice(-60))); } catch (e) { console.warn("ideas:", (e as Error).message); }
}
const pick = <T,>(all: readonly T[]) => all[Math.floor(Math.random() * all.length)];
const PALETTES = [["#ffd21f", "#1f6feb", "#ff5a1f"], ["#ff4d8d", "#12b886", "#ffe066"], ["#7048e8", "#ff922b", "#38d9ff"], ["#e8f538", "#111827", "#ff3b6b"], ["#0b7a75", "#ffb4a2", "#f7c59f"], ["#d7263d", "#f6f1e7", "#1b998b"], ["#3a0ca3", "#4cc9f0", "#f72585"], ["#2b9348", "#eeef20", "#ff7b00"], ["#0a2463", "#fb3640", "#e2e2e2"], ["#ff8fab", "#2ec4b6", "#ffbf69"]];
/** A handwriting none of the last edits had. */
export function newHand(): StageHand {
  const last = past().slice(-4).map((p) => p.hand), used = <K extends keyof StageHand>(k: K) => new Set(last.map((h) => String(h?.[k])));
  const fresh = <K extends keyof StageHand>(k: K, all: StageHand[K][]) => { const left = all.filter((v) => !used(k).has(String(v))); return pick(left.length ? left : all); };
  const palette = fresh("palette", PALETTES);
  return {
    seed: Math.floor(Math.random() * 1e6), palette, edge: pick(["#ffffff", "#ffffff", ...palette]),
    font: fresh("font", ["loud", "heavy", "serif", "tall"]), words: fresh("words", ["solid", "outline", "echo", "tilt", "bars", "steps"]), enter: fresh("enter", ["rise", "slam", "slide", "letters", "drop", "flicker"]),
    cut: fresh("cut", ["wipe", "circle", "strips", "push", "blocks", "tear", "zoom"]), pattern: fresh("pattern", ["rays", "dots", "stripes", "grid", "waves", "rings"]),
  };
}
/** The tools for one edit: always a different hand full, and what the last edits leaned on stays in the box. */
function toolbox<K extends string>(all: Record<K, string>, keep: NoInfer<K>[], share: number, rare: NoInfer<K>[] = []): Record<K, string> {
  const lately = past().slice(-3).flatMap((p) => p.did).join(" ");
  const names = (Object.keys(all) as K[]).filter((k) => keep.includes(k) || Math.random() < (rare.includes(k) ? 0.25 : lately.includes(k) ? share * 0.6 : share));
  return Object.fromEntries(names.sort(() => Math.random() - 0.5).map((k) => [k, all[k]])) as Record<K, string>;
}
export interface Ask {
  lines: Line[]; seconds: number;
  /** What the user filmed, to show behind the speaker. */
  shown: Shown[];
  /** What the user asked for in their own words, and what was wrong with an earlier try. */
  wish?: string; fix?: string;
  /** General photos can be fetched. */
  photos: boolean; accent?: string; hand?: StageHand;
  /** More than one person in the picture, or nobody close: nothing is cut out. */
  crowd?: boolean;
}

export async function haveIdea(q: Ask): Promise<Idea> {
  // what comes closest to the words first: a small model loses the thread in a long list
  const said = new Set(q.lines.flatMap((l) => l.words.map((w) => plain(w.text)).filter(telling).map(stem))), near = (s: Shown) => new Set(plain(s.what).split(" ").map(stem).filter((w) => w.length > 2 && said.has(w))).size;
  const footage = q.shown.map((s) => ({ s, n: near(s) + Math.random() * 0.5 })).sort((a, b) => b.n - a.n).slice(0, 45).map((x) => x.s).map((s) => `- ${s.what.slice(0, 110)}`).join("\n");
  const wish = `${q.wish ? `The user asked: ${q.wish}\n\n` : ""}${q.fix ? `An earlier try had these problems, do better: ${q.fix}\n\n` : ""}`;
  // earlier edits, so this one is none of them; the same clip again counts most
  const before = past(), twin = before.filter((p) => p.of === clipKey(q.lines)).slice(-3), others = before.filter((p) => p.idea !== RULES && !twin.includes(p)).slice(-5);
  const not = `${twin.length ? `This very speech was edited before. Come up with something completely different from:\n${twin.map((p) => `- ${p.idea} (${p.did.join(", ")})`).join("\n")}\n\n` : ""}${others.length ? `Ideas already used in other videos, never repeat them:\n${others.map((p) => `- ${p.idea}`).join("\n")}\n\n` : ""}`;
  const worlds = toolbox(WORLDS, ["room", "footage", "color"], 0.75, ["empty", "numbers"]), actions = toolbox(ACTS, ["none"], 0.6, ["delete"]), stuff = toolbox(THINGS, ["none", "one", "big"], 0.6, ["less"]);
  if (!q.photos) delete (worlds as Partial<typeof worlds>).photo;
  if (!q.shown.length) { delete (worlds as Partial<typeof worlds>).footage; delete (stuff as Partial<typeof stuff>).phone; }
  const seen = await askStructured(Picture, {
    effort: "medium", maxTokens: 3500,
    system: `You are a music video director with a wild, precise imagination. Somebody talks to the camera and you turn their words into things that happen around them.
Good pictures are literal, physical and surprising: they take one word at face value and something happens because of it. Two people hearing different speeches must never get the same picture.
Bad pictures would fit any video: glowing backgrounds, floating particles, a lightbulb for an idea, people nodding.
Play along with the tone: a joke gets a bigger joke. Never make the speaker look bad in a way they aren't joking about themselves.`,
    content: `${wish}${not}What is said, line by line:\n${numbered(q.lines)}${footage ? `\n\nWhat the user also filmed, and could be shown:\n${footage}` : ""}`,
  });
  const see = new Map(seen.pictures.map((p) => [p.line, p.see]));
  const most = Math.max(2, Math.min(16, Math.round(q.seconds / 1.9)));
  const got = await askStructured(Beats(worlds, actions, stuff), {
    effort: "medium", maxTokens: 5000,
    system: `You turn a director's pictures into a stage show around a person who is talking. They are cut out of their video, so everything can change behind and beside them, exactly on a word.

world, what is behind them:
${list(worlds)}

act, what happens to them:
${list(actions)}

thing, what else is there:
${list(stuff)}

motion, how the object moves:
${list(MOTIONS)}

Rules:
- About ${most} beats for these ${Math.round(q.seconds)} seconds. Skip lines with nothing to see: the beat before simply lasts longer.
- Every beat shows what THAT line says. If you could move it to another line, it is the wrong picture.
- Never the same world or the same thing twice in a row, and hardly any act twice. Build up: the wildest beat comes on the strongest line.
- One idea per beat. Most beats have a world and one thing, or a world and one act. Not everything at once.
- words are the speaker's own words, one to three that make sense by themselves ("never wins", "three hours"), never the start of a sentence.
- At least every third beat does something to the person (act).
- Two objects never move the same way.
- A line about illness, death or loss gets no joke: world dark, nothing else.
${q.crowd ? "- There are several people in the picture and nobody is cut out: use world room or footage, and let the act happen to the whole picture.\n" : ""}- Things come from what is said. No smileys, no hearts, no sparkles.`,
    content: `${wish}${not}The idea: ${seen.idea}\nThe mood: ${seen.mood}\n\nThe lines, and the picture for each:\n${q.lines.map((l) => `${l.n}. "${l.text}"${see.get(l.n) ? `\n   picture: ${see.get(l.n)}` : ""}`).join("\n")}${footage ? `\n\nFootage that can be shown (world footage, or thing phone):\n${footage}` : "\n\nThere is no other footage, so don't use world footage."}`,
  });
  const beats = got.beats.flatMap((b) => {
    const l = q.lines.find((x) => x.n === b.line); if (!l) return [];
    const w = l.words.find((x) => plain(x.text) === plain(b.on)) ?? l.words.find((x) => stem(plain(x.text)) === stem(plain(b.on.split(" ")[0] ?? ""))) ?? l.words[0];
    // an object nobody talks about is left out
    const own = objectFile(b.object.trim()) ? b.object.trim() : objectFor(b.object), object = own && relates(own, l.text) ? own : objectFor(b.on, true) || objectFor(l.text, true);
    if (b.thing === "stamp" && !b.words.trim()) b.words = b.items[0] ?? "";
    return [blank({ ...b, start: w.start, on: w.text, object, look: b.show || see.get(l.n) || l.text, line: l })];
  });
  return { idea: seen.idea, ...signed(q, beats), usedAI: true };
}

// ---------- without AI ----------

const RULES = "Every line is shown as it is said.";
const NEGATIVE = /\b(?:never|not real|fake|isn't|gone|no way|nothing|nobody|zero|without|delete|erase|cancel|quit|lie|lies|lying)\b/i;
export function plainIdea(q: Ask): Idea {
  const beats: Draft[] = [], used = new Set<string>(); let flat = 0;
  for (const l of q.lines) {
    const key = l.words.filter((w) => telling(w.text)), strong = [...key].sort((a, b) => Number(!!objectFor(b.text, true)) - Number(!!objectFor(a.text, true)) || b.text.length - a.text.length)[0]; if (!strong) continue;
    const num = l.words.find((w) => /\d/.test(w.text)), neg = l.words.find((w) => NEGATIVE.test(w.text)), object = objectFor(strong.text, true) || objectFor(l.text, true), clip = findShown(l.text, q.shown, used);
    const near = l.words.slice(Math.max(0, l.words.indexOf(strong) - 1), l.words.indexOf(strong) + 1).map((w) => w.text).join(" ");
    const b = blank({ start: strong.start, on: strong.text, words: near, look: l.text, line: l });
    if (clip) { used.add(clip.asset.id); b.world = "footage"; if (object) { b.thing = "one"; b.object = object; } }
    else if (num) { const v = Number(num.text.replace(/[^\d.]/g, "")); b.start = num.start; b.world = "numbers"; b.thing = "count"; b.to = v; b.words = key.find((w) => w !== num)?.text ?? ""; }
    else if (neg) { b.start = neg.start; b.words = neg.text; const way = pick(["delete", "vanish", "slices", "shrink"] as const); b.act = way; b.world = way === "delete" ? "empty" : pick(["dark", "color"] as const); if (object && way !== "delete") { b.thing = "tiny"; b.object = object; b.motion = "wither"; } }
    else if (/\?/.test(l.text) || /\bwonder|secret|honest|truth|scared|afraid\b/i.test(l.text)) { b.world = "dark"; if (object) { b.thing = "orbit"; b.object = object; } }
    else if (object) { b.object = object; b.world = flat++ % 2 ? "color" : "room"; b.thing = pick(["rain", "big", "one", "giant", "one"] as const); }
    else if (/!/.test(l.text)) { b.world = "color"; b.act = pick(["shake", "grow", "copies"] as const); }
    beats.push(b);
  }
  return { idea: RULES, ...signed(q, beats), usedAI: false };
}

// ---------- making it hold up ----------

type Draft = StageBeat & { look: string; line: Line };
const blank = (o: Partial<Draft> & { start: number; line: Line; look: string }): Draft => ({
  end: 0, on: "", world: "room", act: "none", thing: "none", object: "", words: "", where: "behind", voice: "loud", items: [], from: 0, to: 0, color: "", ...o,
});
const bright = (hex: string) => { const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)), top = Math.max(...v); return top > 190 && top - Math.min(...v) > 70 && v[0] * 0.3 + v[1] * 0.59 + v[2] * 0.11 > 105; };
/** Drawn in a handwriting of its own. The accent has to stand out on dark and on footage. */
function signed(q: Ask, beats: Draft[]): Pick<Idea, "accent" | "hand" | "beats"> {
  const hand = q.hand ?? newHand();
  return { hand, accent: q.accent ?? (hand.palette.filter(bright).sort(() => Math.random() - 0.5)[0] || "#ff5a1f"), beats: tidy(beats, q, hand) };
}
const WANTS: StageThing[] = ["one", "big", "tiny", "giant", "rain", "orbit"];

/** Whatever came up with the beats: makes sure each one can be drawn, reads well, and isn't the one before again. */
function tidy(drafts: Draft[], q: Ask, hand: StageHand): StageBeat[] {
  const said = new Set(q.lines.flatMap((l) => l.words.map((w) => stem(plain(w.text)))).filter((w) => w.length > 2)), usedClips = new Set<string>(), acts = new Map<StageAct, number>(), things = new Map<StageThing, number>(), out: Draft[] = [], moves = new Set<StageMotion>(), free = keys(MOTIONS).sort(() => Math.random() - 0.5);
  let colour = 0, rooms = 0; const shownWords = new Set<string>();
  // the objects and the opening this very speech had before stay out
  const twin = past().filter((p) => p.of === clipKey(q.lines)).slice(-3), had = new Set(twin.flatMap((p) => p.did.flatMap((x) => x.split(" + ").map((y) => y.split(" ")[1]).filter(Boolean)))), opened = new Set(twin.flatMap((p) => (p.open ?? "").split(" ")).filter((x) => x !== "none"));
  // a line that brings its own picture fills a stretch in which nothing would change
  const fill = q.lines.filter((l) => !drafts.some((d) => d.line === l)).flatMap((l) => {
    const keyed = l.words.filter((w) => telling(w.text)), w = keyed.find((x) => objectFor(x.text, true)) ?? keyed.sort((a, b) => b.text.length - a.text.length)[0]; if (!w) return [];
    const object = objectFor(w.text, true), next = drafts.map((d) => d.start).filter((s) => s > w.start).sort((a, b) => a - b)[0] ?? q.seconds;
    return next - w.start < 1.3 ? [] : [{ ...blank({ start: w.start, on: w.text, line: l, look: l.text, words: w.text, object, thing: object ? pick(["one", "big"] as const) : "none", world: "color" }), extra: true }];
  });
  for (const d of [...drafts, ...fill].sort((a, b) => a.start - b.start) as (Draft & { extra?: boolean })[]) {
    const b = { ...d, start: Math.max(0, d.start - 0.06), items: d.items.map((s) => s.trim()).filter(Boolean).slice(0, 5) }, last = out[out.length - 1];
    if (last && b.start - last.start < (b.extra ? 2.4 : 1.05)) continue;
    delete b.extra;
    // what it needs to be drawn
    // seen in an earlier edit of this: gone where something else happens, and otherwise it turns up in another way
    if (b.object && had.has(b.object)) {
      const seen = twin.flatMap((p) => p.did).join(" "), ways = (["rain", "giant", "tiny", "big", "one", "orbit"] as const).filter((w) => !seen.includes(`${w} ${b.object}`) && w !== last?.thing);
      if (b.act !== "none" || !ways.length) b.object = ""; else if (WANTS.includes(b.thing)) b.thing = ways[0];
    }
    if (WANTS.includes(b.thing) && !b.object) b.thing = "none";
    if (b.act === "none") { const cue = CUES.find(([r]) => r.test(b.line.text)), left = cue?.[1].filter((x) => !acts.get(x) && !twin.some((p) => p.did.some((y) => y.includes(x)))); if (left?.length && !["giant", "phone", "list", "board"].includes(b.thing)) b.act = left[0]; }
    if ((b.thing === "pile" || b.thing === "less" || b.thing === "list" || b.thing === "board") && b.items.length < 2) b.thing = b.object ? "one" : "none";
    // labels are about what was said, not a description of the picture
    if (b.items.length && b.items.filter((s) => plain(s).split(" ").some((w) => said.has(stem(w)))).length < b.items.length / 2) { b.items = []; b.thing = b.object ? "one" : "none"; }
    if (b.thing === "meter" && !/\d|\b(?:hours?|minutes?|seconds?|days?|half|full|empty|more|less|most|percent|almost|energy|patience|battery|time|scores?|points|level|too much|enough|tired)\b/i.test(b.line.text)) b.thing = b.object ? "one" : "none";
    if (b.thing === "versus" && b.items.length !== 2) b.thing = "none";
    if (b.thing === "count" && !(Number.isFinite(b.to) && b.from !== b.to)) b.thing = "none";
    if (b.thing === "meter") { b.from = Math.max(0, Math.min(100, b.from)); b.to = Math.max(0, Math.min(100, b.to)); if (Math.abs(b.from - b.to) < 15) { b.from = 15; b.to = 100; } }
    // big words are the speaker's own, few, and not the ones just seen
    b.words = b.words.trim() ? keyWords(b.line, b.on, b.words) : "";
    const root = b.words.split(" ").map((w) => stem(plain(w))).join(" "); if (root && shownWords.has(root)) b.words = "";
    if (b.thing === "stamp" && !b.words) b.thing = "none";
    if (["pile", "less", "list", "board", "versus"].includes(b.thing) && b.thing !== "pile" && b.thing !== "less") b.words = "";
    // the place behind them
    if (b.world === "footage" || b.thing === "phone") {
      const f = findShown(b.look, q.shown, usedClips) ?? findShown(b.line.text, q.shown, usedClips);
      if (f) { usedClips.add(f.asset.id); b.clip = { assetId: f.asset.id, at: f.at }; }
      else { if (b.world === "footage") b.world = q.photos ? "photo" : "color"; if (b.thing === "phone") b.thing = "none"; }
    }
    if (b.world === "photo") { if (q.photos) b.photo = { file: "", about: b.look.slice(0, 60) }; else b.world = "color"; }
    if (b.world === "wall" && out.filter((x) => x.clip || x.photo).length < 3) b.world = "dark";
    if (b.act === "delete") { if (last?.world === "empty" || !last && b.start < 0.4) b.act = "none"; b.world = "empty"; }
    // the checkerboard only makes sense when something was wiped away
    if (b.world === "empty" && b.act !== "delete" && b.act !== "vanish") b.world = "color";
    if (!last && opened.has(b.act)) b.act = "none";
    // not a joke: the person, the light and their words
    if (HEAVY.test(b.line.text)) { b.act = "none"; b.thing = "none"; b.object = ""; b.items = []; b.words = ""; delete b.clip; delete b.photo; b.world = q.crowd ? "room" : "dark"; if (!last || last.world !== b.world) out.push(b); continue; }
    // several people: the picture itself moves, and there is no "behind them"
    if (q.crowd) {
      if (b.act === "copies" || b.act === "delete") b.act = "grow";
      if (b.act !== "none" && (acts.get(b.act) ?? 0) >= 1) b.act = "none";
      if (b.thing === "giant" || b.thing === "orbit") b.thing = b.object ? "one" : "none";
      if (b.motion === "hat" || b.motion === "hit") b.motion = "drop";
      if (!["footage", "photo"].includes(b.world) || b.act !== "none") b.world = b.act !== "none" && b.act !== "grow" ? "color" : "room";
    }
    // their own room is where they come back to, not where they stay
    if (!q.crowd && b.world === "room" && (last?.world === "room" || rooms >= Math.max(1, Math.round(drafts.length / 3)) || (!last && opened.has("room")))) b.world = last?.world === "color" ? "dark" : "color";
    if (b.world === "room" && ["slices", "vanish", "shrink", "flip", "bend"].includes(b.act)) b.world = last?.world === "color" ? "dark" : "color"; // they are still sitting in the picture of the room
    if (b.world === "room") rooms++;
    // not the same again
    if (!q.crowd && last && last.world === b.world && !["footage", "photo", "room"].includes(b.world)) b.world = b.world === "color" ? "dark" : "color";
    if (b.act !== "none" && (acts.get(b.act) ?? 0) >= (b.act === "shake" ? 2 : 1)) b.act = b.world === "empty" && b.act === "delete" ? "none" : "none";
    if (b.thing !== "none" && last?.thing === b.thing) b.thing = b.object ? (b.thing === "one" ? "big" : "one") : "none";
    if ((b.thing === "stamp" || b.thing === "board" || b.thing === "count") && (things.get(b.thing) ?? 0) >= 1) b.thing = "none";
    if (b.world === "numbers" && b.act !== "none") b.act = "none";
    // room for one of them: words, or something as big as the words
    if (b.thing === "giant" || b.act === "flip" || (b.act === "grow" && !q.crowd)) { if (b.thing === "giant" && b.act !== "none") b.act = "none"; b.words = ""; }
    if (b.thing === "none" && b.act === "none" && !b.words && !b.clip && !b.photo) b.words = keyWords(b.line, b.on, "");
    if (last && b.world === "room" && last.world === "room" && b.thing === "none" && b.act === "none" && !b.words) continue; // nothing happens: let the last one go on
    if (b.world === "color") b.color = hand.palette[colour++ % hand.palette.length];
    if (["one", "big", "tiny"].includes(b.thing)) { if (!b.motion || moves.has(b.motion)) b.motion = free.find((m) => !moves.has(m)) ?? "drop"; moves.add(b.motion); }
    // over a busy picture words have to earn their place
    if (q.crowd && b.words && b.thing === "none" && b.act === "none" && !/\d/.test(b.words) && last?.words) b.words = "";
    if (q.crowd && last && b.world === "room" && b.thing === "none" && b.act === "none" && !b.words) continue;
    if (b.words) shownWords.add(b.words.split(" ").map((w) => stem(plain(w))).join(" "));
    b.voice = hand.font;
    acts.set(b.act, (acts.get(b.act) ?? 0) + 1); things.set(b.thing, (things.get(b.thing) ?? 0) + 1);
    out.push(b);
  }
  if (!out.length) return [];
  // the first moment has to be one
  while (out.length > 2 && ["room", "color", "dark"].includes(out[0].world) && out[0].act === "none" && out[0].thing === "none" && !out[0].words && out[1].start < 2.6) out.shift();
  // it starts at once: the first second decides whether anyone stays
  if (out[0].start > 2.6) out.unshift(blank({ start: 0, line: q.lines[0], look: "", words: q.lines[0].words.filter((x) => telling(x.text)).slice(0, 3).map((x) => x.text).join(" ") }));
  out[0].start = 0;
  out.forEach((b, i) => { b.end = i + 1 < out.length ? out[i + 1].start : q.seconds; });
  return out.map(({ look: _, line: __, ...b }) => ({ ...b, start: Math.round(b.start * 1000) / 1000, end: Math.round(b.end * 1000) / 1000 }));
}

// ---------- looking at the result ----------

const Check = z.object({ beats: z.array(z.object({
  n: z.number(), sense: z.number().describe("0 to 10: does the picture show what is being said at that moment?"), clear: z.number().describe("0 to 10: is the face free and is everything on screen readable?"),
  wrong: z.string().describe("what is wrong, in a few words. Empty when it is good"),
})) });
/** Shows the AI its own work. Returns the beats that don't hold up, with why. */
export async function lookOver(beats: StageBeat[], stills: Buffer[], lines: Line[]): Promise<{ n: number; wrong: string }[]> {
  const bad: { n: number; wrong: string }[] = [];
  for (let i = 0; i < beats.length; i += 4) {
    const part = beats.slice(i, i + 4);
    const r = await askStructured(Check, {
      effort: "low", maxTokens: 1200,
      system: "You check frames of a funny, wildly edited video before it goes out. Cut-out people, loud colours and huge words behind the head are meant to be there. Be strict about pictures that don't fit the words, covered faces and unreadable text.",
      content: part.flatMap((b, k) => {
        const say = lines.filter((l) => l.end > b.start && l.start < b.end).map((l) => l.text).join(" ");
        return [{ type: "text" as const, text: `Frame ${i + k + 1}. While they say: "${say}"` }, { type: "image" as const, source: { type: "base64" as const, media_type: "image/jpeg" as const, data: stills[i + k].toString("base64") } }];
      }),
    });
    for (const c of r.beats) if (c.n >= i + 1 && c.n <= i + part.length && (c.sense <= 3 || c.clear <= 3)) bad.push({ n: c.n - 1, wrong: c.wrong || (c.sense <= 3 ? "doesn't fit the words" : "hard to read") });
  }
  return bad;
}
