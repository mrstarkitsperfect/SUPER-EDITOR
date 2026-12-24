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
import { askStructured, isLocal } from "./ai.ts";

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
/** A title as the editor wrote it: a comment may use its own words ("oh no, it's mom"), a description of the video may not. */
function titled(asked: string): string {
  const t = asked.replace(/[“”"*#_]/g, "").replace(/[.,;:\s]+$/, "").trim(), n = t.split(/\s+/).filter(Boolean).length;
  return !t || n > 4 || /(?:\.\.\.|…)$/.test(asked.trim()) && n < 2 || t.length > 30 || (n === 1 && t.length < 5) || /^an? /i.test(t) || /\b(?:speaker|narrator|person|man|woman|video|clip|footage|scene|viewer|intro|outro|set-?up|punch ?line)\b/i.test(t) || SWEAR.test(t) ? "" : t;
}
const SWEAR = /\b(?:ass|asses|damn|shit\w*|fuck\w*|bitch\w*|hell)\b/i;
/** What a line asks for by itself, when nobody thought of anything happening there. */
const STRONG: [RegExp, StageAct][] = [
  [/\b(?:no way|not real|isn't real|fake|made (?:it|that) up)\b/i, "delete"],
  [/\b(?:chang(?:ed|ing|es)|broken?|split|confus\w*|messed)\b/i, "slices"],
  [/\b(?:everybody|everyone|all of (?:us|them|y'all))\b/i, "copies"],
  [/\b(?:irritated|furious|so mad|scream\w*|shock\w*|freezing|so (?:salty|loud|cold|angry))\b/i, "shake"],
];
/** Words that are a picture by themselves: someone who counts turns into numbers, pressure fills a bar. */
const COUNTED = /\b(?:count(?:ing|ed)|calculat\w*|scores?|maths?|numbers|algorithm\w*|percent)\b/i, FILLED = /\b(?:blood pressure|patience|battery|energy|exhausted|so tired|stress\w*|losing it)\b/i;
const LOTS = /\b(?:so|too|way too|so much|so many|a lot of|all th(?:is|at|ese|ose)|everywhere)\b/i;
/** Things nobody should get a gag over. */
const HEAVY = /\b(?:died|dies|dying|dead|death|passed away|funeral|grave|cancer|tumou?r|diabet\w*|amputat\w*|stroke|heart attack|hospital|surgery|miscarr\w*|abus\w*|suicid\w*|overdos\w*|depress\w*|divorced?|grie[fv]\w*|crying|cried|murder\w*|killed|shot|assault\w*)\b/i;
/** One small word by itself is no title. */
const pair = (t: string) => (t.includes(" ") || plain(t).length > 4 ? t : "");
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

/** "My family" said over somebody else's family is worse than no footage. */
const WHO = /^(?:famil\w*|mom\w*|mother|dad\w*|father|parents?|brother|sister|son|daughter|cousin|aunt|uncle|grand\w+|husband|wife|kids?|child\w*|baby|friends?|boys?|girls?|m[ae]n|wom[ae]n|people|team|everyone|everybody)s?$/i;
/** Footage of a thing the line names. Only the very word counts: "cooked" is not a tray of cookies. */
function realShown(line: Line, all: Shown[], used: Set<string>): Shown | null {
  for (const w of line.words.map((x) => plain(x.text)).filter((x) => telling(x) && objectFor(x, true) && !WHO.test(x)).sort((a, b) => b.length - a.length)) {
    const s = findShown(w, all.filter((x) => !used.has(x.asset.id) && new RegExp(`\\b${w.replace(/\W/g, "")}\\b`, "i").test(x.what)), used); if (s) return s;
  }
  return null;
}

// ---------- the AI has the idea ----------

const Story = z.object({
  point: z.string().describe("what this person is really saying and why it is funny, touching or strong, in one sentence"),
  punchline: z.number().describe("number of the line that hits hardest"),
  moments: z.array(z.object({
    line: z.number().describe("number of the line it starts on"),
    title: z.string().describe("one to three words the way a great editor would put them huge on screen: a phrase people would repeat, in the speaker's own words and tone. Never one dull word, never a chapter heading like \"A Deep Question\""),
    see: z.string().describe("the one picture that lands this moment, literal and simple, at most 12 words"),
  })).describe("the beats of the story in order, about one for every two seconds. Every one moves it forward: set-up, build, turn, punchline"),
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
const Beats = z.object({
  beats: z.array(z.object({
    moment: z.number().describe("number of the moment"),
    on: z.string().describe("the ONE word of its line on which it happens, copied from the line"),
    why: z.string().describe("why this picture and no other makes these words land, at most 10 words"),
    world: z.enum(keys(WORLDS)),
    show: z.string().describe("for footage, photo and phone: what it shows, in 2 to 6 words. Otherwise empty"),
    act: z.enum(keys(ACTS)),
    thing: z.enum(keys(THINGS)),
    object: z.string().describe("the thing itself as one emoji, for one, big, tiny, giant, rain, orbit, pile, less, meter. Otherwise empty"),
    motion: z.enum(keys(MOTIONS)).describe("how the object moves, for one, big and tiny. drop unless another way says more"),
    items: z.array(z.string()).describe("short labels for pile, less, list, versus and board, one to three words each, from what is said. Otherwise empty"),
    from: z.number().describe("for count and meter, otherwise 0"), to: z.number().describe("for count and meter, otherwise 0"),
  })).describe("one for every moment, in order"),
});
const Verdict = z.object({ scores: z.array(z.object({ version: z.number(), clear: z.number().describe("0 to 10: could someone follow the story with the sound off?"), fits: z.number().describe("0 to 10: does every picture belong to its words? One random picture means 4 or less"), fun: z.number().describe("0 to 10: would people laugh, feel it or send it to a friend?") })) });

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
    font: fresh("font", ["loud", "serif", "tall"]), words: fresh("words", ["solid", "echo", "outline", "steps"]), enter: fresh("enter", ["rise", "slam", "slide", "letters", "drop", "flicker"]),
    cut: fresh("cut", ["wipe", "circle", "strips", "push", "blocks", "tear", "zoom"]), pattern: fresh("pattern", ["rays", "dots", "stripes", "grid", "waves", "rings"]),
  };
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

/** One complete version: first what the story is, then how each moment of it looks. */
async function version(q: Ask, footage: string, wish: string, bold: number): Promise<Idea> {
  const most = Math.max(2, Math.min(16, Math.round(q.seconds / 2)));
  // the same speech again: another way in, but never a worse one to be different
  const twin = past().filter((p) => p.of === clipKey(q.lines)).slice(-2).map((p) => p.idea);
  const story = await askStructured(Story, {
    effort: "medium", maxTokens: 2500, temperature: bold,
    system: `You are the best short-form video editor there is. Someone talks to the camera and you find the story in it before you touch anything: what is it really about, where does it turn, which line is the punchline. You keep the viewer watching because every moment leads to the next.
The titles together tell the story by themselves. They sound like this speaker, with their humour, and never describe the video ("man talks", "good point").
Play along with the tone. Never make the speaker look bad in a way they aren't joking about themselves.`,
    content: `${wish}What is said, line by line:\n${numbered(q.lines)}${twin.length ? `\n\nIt was edited before around: ${twin.join(" / ")}. Find another way in that is at least as strong.` : ""}\n\nGive about ${most} moments.`,
  });
  const moments = story.moments.flatMap((m) => { const line = q.lines.find((l) => l.n === m.line); return line ? [{ ...m, line }] : []; }).slice(0, most + 3);
  const got = await askStructured(Beats, {
    effort: "medium", maxTokens: 4000, temperature: bold,
    system: `You design how a talking video looks, moment by moment. The speaker is cut out of their video, so the world behind them can change exactly on a word. The big title of each moment stands behind their head; you add what makes it land.

world, what is behind them:
${list(WORLDS)}

act, what happens to them:
${list(ACTS)}

thing, what else is there:
${list(THINGS)}

motion, how the object moves:
${list(MOTIONS)}

How good ones are made:
- The words decide. First ask what a viewer would picture when they hear this line, then take the simplest way to show it. If you can't say why it is there, use none.
- One thing at a time, but every moment has something to see: another world, a thing, or something that happens to the speaker. act is for the two or three lines where the words themselves say that something breaks, disappears, grows or changes.
- Footage of the very thing they talk about beats every effect. A photo is for a thing or a place, never for a face or a feeling.
- It builds: calm at the start, the biggest picture on the punchline.
- The world changes with the story and stays out of the way of it.
- Illness, death or loss gets no joke: world dark, nothing else.
${q.crowd ? "- Several people are in the picture and nobody is cut out: use world room or footage.\n" : ""}- No smileys, hearts or sparkles.`,
    content: `${wish}What it is about: ${story.point}\nThe punchline is: "${q.lines.find((l) => l.n === story.punchline)?.text ?? ""}"\n\nThe moments:\n${moments.map((m, i) => `${i + 1}. "${m.line.text}"\n   title: ${m.title}\n   picture: ${m.see}`).join("\n")}${footage ? `\n\nWhat the user also filmed (world footage, or thing phone):\n${footage}` : "\n\nThere is no other footage, so don't use world footage."}`,
  });
  let after = 0;
  const beats = got.beats.flatMap((b) => {
    const m = moments[b.moment - 1]; if (!m) return [];
    const l = m.line, same = l.words.filter((x) => stem(plain(x.text)) === stem(plain(b.on.split(" ")[0] ?? ""))), w = same.find((x) => x.start >= after) ?? same[0] ?? l.words.find((x) => x.start >= after + 1) ?? l.words[0];
    after = w.start;
    // an object nobody talks about is left out
    // a word at the very end of a line leaves no time to see it: then it starts with the line
    if (/[\u{1F464}-\u{1F46A}\u{1FAC2}\u{1F600}-\u{1F64F}\u{1F910}-\u{1F92F}\u{1F970}-\u{1F97A}]/u.test(b.object)) b.object = ""; // smileys and grey outlines of nobody
    const start = l.end - w.start < 1.3 && w.start - l.start < 4 ? l.start : w.start;
    const own = objectFile(b.object.trim()) ? b.object.trim() : objectFor(b.object), object = own && (relates(own, `${l.text} ${m.title}`) || relates(own, story.point)) ? own : objectFor(b.on, true) || objectFor(l.text, true);
    return [blank({ ...b, start, on: w.text, object, words: m.title, look: b.show || m.see || l.text, line: l, ai: true })];
  });
  return { idea: story.point, ...signed(q, beats), usedAI: true };
}

/** Thinks up a few versions and keeps the best one. It costs nothing but a little time. */
export async function haveIdea(q: Ask, versions = isLocal() ? 3 : 1): Promise<Idea> {
  // what comes closest to the words first: a small model loses the thread in a long list
  const said = new Set(q.lines.flatMap((l) => l.words.map((w) => plain(w.text)).filter(telling).map(stem))), near = (s: Shown) => new Set(plain(s.what).split(" ").map(stem).filter((w) => w.length > 2 && said.has(w))).size;
  const footage = q.shown.map((s) => ({ s, n: near(s) })).filter((x) => x.n || q.shown.length < 12).sort((a, b) => b.n - a.n).slice(0, 25).map((x) => `- ${x.s.what.slice(0, 110)}`).join("\n");
  const wish = `${q.wish ? `The user asked: ${q.wish}\n\n` : ""}${q.fix ? `An earlier try had these problems, do better: ${q.fix}\n\n` : ""}`;
  const all: Idea[] = []; let wrong: unknown;
  const t0 = Date.now();
  // a busy computer can be ten times slower: then one good version has to do
  for (const bold of [0.5, 0.8, 1].slice(0, versions)) { if (all.length && Date.now() - t0 > 75_000) break; try { const v = await version(q, footage, wish, bold); if (v.beats.length >= Math.min(3, q.lines.length)) all.push(v); } catch (e) { wrong = e; } }
  if (!all.length) throw wrong ?? new Error("no idea came out");
  if (all.length < 2) return all[0];
  const told = (v: Idea) => v.beats.map((b) => { const say = q.lines.flatMap((l) => l.words).filter((w) => w.start >= b.start - 0.1 && w.start < b.end - 0.1).map((w) => w.text).join(" "); return `  "${say}" -> title "${b.words}"${b.world === "room" ? "" : `, behind them: ${b.clip || b.photo ? b.photo?.about || q.shown.find((s) => s.asset.id === b.clip?.assetId)?.what.slice(0, 60) || "footage" : b.world}`}${b.act === "none" ? "" : `, the speaker: ${ACTS[b.act].split(".")[0]}`}${b.thing === "none" ? "" : `, ${b.thing} ${b.object}`}`; }).join("\n");
  const scores = await askStructured(Verdict, {
    effort: "low", maxTokens: 700, system: "You decide which version of a short video goes online. You are hard to please: you hate random effects, empty titles and pictures that have nothing to do with the words. You love a story that builds to its punchline.",
    content: `What is said:\n${numbered(q.lines)}\n\n${all.map((v, i) => `VERSION ${i + 1}\n${told(v)}`).join("\n\n")}`,
  }).then((r) => r.scores, () => []);
  const worth = (i: number) => { const s = scores.find((x) => x.version === i + 1); return (s ? s.clear + s.fits * 1.5 + s.fun : 0) + strength(all[i], q) * 3; };
  const order = all.map((_, i) => i).sort((a, b) => worth(b) - worth(a));
  console.log("versions:", order.map((i) => `${i + 1} (${worth(i).toFixed(1)})`).join(", "));
  return all[order[0]];
}
/** What can be counted: titles that say something, pictures that show the real thing, and no long stretch without a change. */
function strength(v: Idea, q: Ask): number {
  const n = v.beats.length || 1, long = v.beats.reduce((t, b) => t + Math.max(0, b.end - b.start - 3.2), 0);
  return v.beats.filter((b) => b.words.split(" ").length > 1).length / n + v.beats.filter((b) => b.clip || b.object).length / n - (long / q.seconds) * 2;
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

type Draft = StageBeat & { look: string; line: Line; /** Thought up by the AI. */ ai?: boolean };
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
  const said = new Set(q.lines.flatMap((l) => l.words.map((w) => stem(plain(w.text)))).filter((w) => w.length > 2)), usedClips = new Set<string>(), acts = new Map<StageAct, number>(), things = new Map<StageThing, number>(), out: Draft[] = [];
  let colour = 0, rooms = 0; const shownWords = new Set<string>();
  // a line that brings its own picture fills a stretch in which nothing would change
  const fill = q.lines.filter((l) => !drafts.some((d) => d.line === l)).flatMap((l) => {
    // a line that counts, adds up or boils over is a moment nobody should skip
    const big = q.crowd || !drafts[0]?.ai ? undefined : l.words.find((w) => COUNTED.test(w.text)), after = drafts.map((d) => d.start).filter((s) => s > (big?.start ?? 0)).sort((a, b) => a - b)[0] ?? q.seconds;
    if (big && after - big.start > 0.9) return [blank({ start: big.start, on: big.text, line: l, look: l.text, ai: true })];
    const keyed = l.words.filter((w) => telling(w.text)), w = keyed.find((x) => objectFor(x.text, true)) ?? keyed.sort((a, b) => b.text.length - a.text.length)[0]; if (!w) return [];
    const object = objectFor(w.text, true), next = drafts.map((d) => d.start).filter((s) => s > w.start).sort((a, b) => a - b)[0] ?? q.seconds;
    return next - w.start < 1.3 || (!object && drafts[0]?.ai) ? [] : [{ ...blank({ start: w.start, on: w.text, line: l, look: l.text, words: drafts[0]?.ai ? "" : w.text, object, thing: object ? "one" : "none", world: "room" }), extra: true }];
  });
  for (const d of [...drafts, ...fill].sort((a, b) => a.start - b.start) as (Draft & { extra?: boolean })[]) {
    const b = { ...d, start: Math.max(0, d.start - 0.06), items: d.items.map((s) => s.trim()).filter(Boolean).slice(0, 5) }, last = out[out.length - 1];
    // the numbers come when the counting is said
    const count = b.ai && last && !q.crowd ? b.line.words.find((w) => COUNTED.test(w.text)) : undefined;
    if (count && count.start > b.start && b.start - last.start < 1.05) { b.start = Math.min(count.start - 0.06, last.start + 1.08); b.on = count.text; }
    if (last && b.start - last.start < (b.extra ? 2.4 : 1.05)) continue;
    delete b.extra;
    // what it needs to be drawn
    if (WANTS.includes(b.thing) && !b.object) b.thing = "none";
    // what happens to the speaker comes from the words themselves, or it is only an effect
    if (!["none", "freeze", "shake"].includes(b.act) && !CUES.some(([r, does]) => does.includes(b.act) && r.test(b.line.text))) b.act = "none";
    if (b.ai && last && b.act === "none" && !["giant", "phone", "list", "board", "versus", "count", "meter"].includes(b.thing) && [...acts].filter(([k]) => k !== "none").length < q.seconds / 4) { const does = STRONG.find(([r, a]) => r.test(b.line.text) && !acts.get(a))?.[1]; if (does && !HEAVY.test(b.line.text)) b.act = does; }
    // twice in a row only when the words ask for two different things
    if (last && last.act !== "none" && b.ai && !STRONG.some(([r, a]) => a === b.act && a !== last.act && r.test(b.line.text))) b.act = "none";
    if (b.ai && last && !q.crowd && b.act === "none" && ["none", "one", "big", "tiny"].includes(b.thing) && !HEAVY.test(b.line.text)) {
      if (COUNTED.test(b.line.text) && !things.get("count") && !out.some((x) => x.world === "numbers")) { b.world = "numbers"; b.thing = "count"; b.from = 0; b.to = 100; b.object = ""; b.words = b.line.words.find((w) => COUNTED.test(w.text))!.text.replace(/[.,!?]+$/, ""); }
      else if (FILLED.test(b.line.text) && !things.get("meter")) { b.thing = "meter"; b.from = 15; b.to = 100; }
      // something they filmed beats a coloured wall
      else if (["color", "dark", "room", "photo"].includes(b.world) && last.world !== "footage" && usedClips.size < Math.max(1, Math.round(q.seconds / 7))) {
        const real = realShown(b.line, q.shown, usedClips);
        if (real) { b.world = "footage"; b.look = real.what; }
      }
    }
    if (b.ai && b.object && ["one", "big"].includes(b.thing) && LOTS.test(b.line.text) && !things.get("rain")) b.thing = "rain";
    if ((b.thing === "pile" || b.thing === "less" || b.thing === "list" || b.thing === "board") && b.items.length < 2) b.thing = b.object ? "one" : "none";
    // labels are about what was said, not a description of the picture
    if (b.items.length && b.items.filter((s) => plain(s).split(" ").some((w) => said.has(stem(w)))).length < b.items.length / 2) { b.items = []; b.thing = b.object ? "one" : "none"; }
    if (b.thing === "meter" && !/\d|\b(?:hours?|minutes?|seconds?|days?|half|full|empty|more|less|most|percent|almost|energy|patience|battery|time|scores?|points|level|too much|enough|tired|pressure|stress\w*|losing it)\b/i.test(b.line.text)) b.thing = b.object ? "one" : "none";
    if (b.thing === "versus" && b.items.length !== 2) b.thing = "none";
    if (b.thing === "count" && !(Number.isFinite(b.to) && b.from !== b.to)) b.thing = "none";
    if (b.thing === "meter") { b.from = Math.max(0, Math.min(100, b.from)); b.to = Math.max(0, Math.min(100, b.to)); if (Math.abs(b.from - b.to) < 15) { b.from = 15; b.to = 100; } }
    // big words are the speaker's own, few, and not the ones just seen
    b.words = b.ai ? titled(b.words) || (b.thing === "none" && b.world === "room" ? pair(keyWords(b.line, b.on, b.words)) : "") : b.words.trim() ? pair(keyWords(b.line, b.on, b.words)) : "";
    const root = b.words.split(" ").map((w) => stem(plain(w))).join(" "); if (root && shownWords.has(root)) b.words = "";
    if (b.thing === "stamp" && !b.words) b.thing = "none";
    if (["pile", "less", "list", "board", "versus"].includes(b.thing) && b.thing !== "pile" && b.thing !== "less") b.words = "";
    // the place behind them
    if (b.world === "footage" || b.thing === "phone") {
      const f = findShown(b.look, q.shown, usedClips) ?? findShown(b.line.text, q.shown, usedClips) ?? realShown(b.line, q.shown, usedClips);
      if (f) { usedClips.add(f.asset.id); b.clip = { assetId: f.asset.id, at: f.at }; }
      else { if (b.world === "footage") b.world = q.photos ? "photo" : "color"; if (b.thing === "phone") b.thing = "none"; }
    }
    if (b.world === "photo") { if (q.photos) b.photo = { file: "", about: b.look.slice(0, 60) }; else b.world = "color"; }
    if (b.world === "wall" && out.filter((x) => x.clip || x.photo).length < 3) b.world = "dark";
    if (b.act === "delete") { if (last?.world === "empty" || !last && b.start < 0.4) b.act = "none"; b.world = "empty"; }
    // the checkerboard only makes sense when something was wiped away
    if (b.world === "empty" && b.act !== "delete" && b.act !== "vanish") b.world = "color";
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
    if (!q.crowd && b.world === "room" && (last?.world === "room" || rooms >= Math.max(1, Math.round(drafts.length / 3)))) b.world = last?.world === "color" ? "dark" : "color";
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
    if (["one", "big", "tiny"].includes(b.thing)) { b.motion ||= "drop"; }
    // over a busy picture words have to earn their place
    if (q.crowd && b.words && b.thing === "none" && b.act === "none" && !/\d/.test(b.words) && last?.words) b.words = "";
    if (q.crowd && last && b.world === "room" && b.thing === "none" && b.act === "none" && !b.words) continue;
    if (b.world !== "photo") delete b.photo; // or it is waited for, and the moment goes when nobody has one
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
  // a last moment that is over before it is seen belongs to the one before
  while (out.length > 2 && q.seconds - out[out.length - 1].start < 1) { const w = out.pop()!; if (w.words && !out[out.length - 1].words) out[out.length - 1].words = w.words; }
  out.forEach((b, i) => { b.end = i + 1 < out.length ? out[i + 1].start : q.seconds; });
  return out.map(({ look: _, line: __, ai: ___, ...b }) => ({ ...b, start: Math.round(b.start * 1000) / 1000, end: Math.round(b.end * 1000) / 1000 }));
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
