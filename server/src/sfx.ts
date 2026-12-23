// The sound library: effects and music recorded or played for this editor (scripts/sounds/make.py makes them all).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { MediaAsset } from "../../shared/types.ts";
import { loudness, probe, waveformThumb } from "./ffmpeg.ts";
import { grab } from "./grab.ts";
import { SONGS, songUrl } from "./songs.ts";
import { DIRS, assetPath, db, save, urlFor } from "./store.ts";

const ASSETS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../assets");

/** id, name, seconds, and when an editor reaches for it. The seconds match the files. */
const SOUNDS: [string, string, number, string][] = [
  // comedy and drama
  ["dun-dun-dun", "Dun dun dun!", 3.4, "three big orchestra hits: a scandal, an accusation, a mock-serious reveal"],
  ["sting-shock", "Shock sting", 2.8, "one sharp orchestra stab: someone said something they shouldn't have"],
  ["sting-reveal", "Reveal sting", 3.6, "a chord that swells and hangs: a twist or a cliffhanger, right before a cut"],
  ["womp-womp", "Womp womp", 1.6, "two sad brass notes: a small fail"],
  ["sad-trombone", "Sad trombone", 2.6, "four falling notes: a big fail, a loss, a burnt dish"],
  ["ta-da", "Ta-da!", 2, "bright fanfare: a finished dish, a winner, a proud entrance"],
  ["rimshot", "Rimshot", 1.7, "ba-dum-tss: right after a corny joke"],
  ["awkward-pluck", "Awkward plucks", 1.5, "a few shy string plucks: an awkward pause, a side-eye"],
  ["tiptoe", "Tiptoe", 2.2, "sneaking plucks: someone up to something"],
  ["boing", "Boing", 0.7, "cartoon spring: a bump, a trip, a bounce"],
  ["crickets", "Crickets", 3.4, "nobody laughed, or nobody answered"],
  ["crow", "Crow", 1.9, "a lone crow over an empty silence: total failure, stunned nothing"],
  ["record-scratch", "Record scratch", 1, "everything stops: wait, what did they say? Music should stop with it"],
  ["rewind", "Rewind", 1.9, "going back to show what really happened"],
  ["buzzer", "Wrong buzzer", 1, "wrong answer, rejected, a lie"],
  ["correct", "Right answer", 1.1, "a point scored, someone was right"],
  ["cash-register", "Cash register", 1.8, "money, bribes, prices"],
  ["cowbell", "Cowbell", 0.4, "a dry little punctuation"],
  // glory and magic
  ["angels", "Angel choir", 3, "a heavenly 'aah': love at first sight, usually with food"],
  ["magic", "Magic shimmer", 2.2, "a transformation, a glittering look, a dreamy flashback"],
  ["sleigh-bells", "Sleigh bells", 2.4, "Christmas arrives"],
  ["church-bell", "Church bell", 3.6, "doom, a solemn announcement, someone is out"],
  ["chime", "Chime", 1.6, "a gentle new chapter, a time or place card"],
  ["big-ding", "Big ding", 1.8, "a bell with weight: a number, a score"],
  ["ding", "Ding", 1.2, "a small bell: a tip, a point"],
  // tension
  ["drum-roll", "Drum roll", 4, "ends on a crash at 2.6 seconds: before a result"],
  ["suspense", "Suspense", 4, "a low trembling string: the wait before bad news"],
  ["tick-tock", "Clock ticking", 4, "time is running out"],
  ["heartbeat", "Heartbeat", 3.4, "nerves, fear"],
  ["riser", "Riser", 2.5, "builds up and stops: into a title or a reveal"],
  // hits, moves and real things
  ["boom", "Cinematic boom", 3.4, "a deep trailer hit: a title, a name slammed on screen"],
  ["thunder", "Thunder", 5, "ominous arrival, a storm"],
  ["power-down", "Power down", 2.1, "lights out, a machine dying, energy gone"],
  ["door-slam", "Door slam", 2, "leaving angry, end of discussion"],
  ["camera-shutter", "Camera shutter", 0.4, "one for each photo"],
  ["whoosh", "Whoosh", 1.1, "something quick flies in"],
  ["dark-whoosh", "Dark whoosh", 2.6, "a slow heavy pass: into a dark or dramatic part"],
  ["glitch", "Glitch", 0.6, "broken picture, a system failing"],
  ["pop", "Pop", 0.2, "a small label or picture popping up"],
  ["click", "Click", 0.1, "a tiny tick for a small label"],
];
/** Cartoon sounds: there for whoever asks for one by name, never picked by the automatic edits. */
const SILLY = new Set(["dun-dun-dun", "sting-shock", "sting-reveal", "womp-womp", "sad-trombone", "ta-da", "rimshot", "awkward-pluck", "tiptoe", "boing", "crickets", "crow", "record-scratch", "rewind", "buzzer", "correct", "cash-register", "cowbell", "angels", "magic", "church-bell", "big-ding", "ding", "drum-roll", "thunder", "door-slam", "pop"]);
/** What an automatic edit may use: hits, builds and real sounds, or everything when the maker wants it goofy. */
export const tastefulSounds = (goofy: boolean) => SOUNDS.filter(([id]) => goofy || !SILLY.has(id)).map(([id, , , when]) => ({ id, when }));
export const sfxIds = SOUNDS.map(([id]) => id);
export const soundGuide = SOUNDS.map(([id, , , when]) => `${id}: ${when}`).join("\n");
export const sfxPath = (sid: string) => path.join(ASSETS, "sounds", `${sfxIds.includes(sid) ? sid : "ding"}.mp3`);
export const sfxDuration = (sid: string) => SOUNDS.find(([id]) => id === sid)?.[2] ?? 1;

export interface SfxInfo { id: string; label: string; duration: number; url: string; about: string }

/** Copies the sounds next to the project, where the web app can play them. */
export async function ensureSfx(): Promise<SfxInfo[]> {
  return SOUNDS.flatMap(([id, label, duration, about]) => {
    const from = sfxPath(id), to = path.join(DIRS.sfx, `${id}.mp3`);
    if (!fs.existsSync(from)) return [];
    if (!fs.existsSync(to) || fs.statSync(to).size !== fs.statSync(from).size) fs.copyFileSync(from, to);
    return [{ id, label, duration, url: urlFor(to), about }];
  });
}

export interface SoundtrackInfo { id: string; name: string; about: string; christmas?: boolean }
export const SOUNDTRACKS: SoundtrackInfo[] = [
  { id: "carol-of-the-bells-epic", name: "Carol of the Bells (epic)", christmas: true, about: "Carol of the Bells for full orchestra and choir, building and dramatic: slow-motion entrances, rivals, a trailer, a title" },
  { id: "sneaky-sugar-plum", name: "Sugar Plum Fairy (sneaky)", christmas: true, about: "Dance of the Sugar Plum Fairy, light plucks and celesta: gossip, scheming, someone being suspicious in a confessional" },
  { id: "mountain-king-showdown", name: "Mountain King (showdown)", about: "In the Hall of the Mountain King, creeping then racing: a contest against the clock, chaos in a kitchen" },
  { id: "jingle-bells-bouncy", name: "Jingle Bells (bouncy)", christmas: true, about: "Jingle Bells, cheerful and quick: photos, arrivals, silly fun, a montage" },
  { id: "silent-night-creepy", name: "Silent Night (creepy)", christmas: true, about: "Silent Night on a slow music box over a dark drone: lights out, scares, something is wrong" },
  { id: "silent-night-warm", name: "Silent Night (warm)", christmas: true, about: "Silent Night on piano and strings: goodbyes, love, a sincere ending" },
  { id: "deck-the-halls-strut", name: "Deck the Halls (strut)", christmas: true, about: "Deck the Halls with a finger-snapping swagger: getting ready, showing off, confident people" },
  { id: "jolly-drama", name: "Reality drama", about: "low pulsing strings and soft hits, no tune: tension under an argument, judging, waiting for a result" },
];

/** Every song an edit can use without the maker bringing one. Carols only when they ask for Christmas music. */
export const songList = (carols: boolean): SoundtrackInfo[] => [...SONGS.map((x) => ({ id: x.id, name: x.name, about: x.about })), ...(carols ? SOUNDTRACKS.filter((x) => x.christmas) : [])];
/** Seconds to skip at the start of a song. */
export const songLead = (assetId: string) => SONGS.find((x) => `music_${x.id}` === assetId)?.lead ?? 0;

/** A built-in track as media in this project, added the first time it is used. */
export async function soundtrack(sid: string): Promise<MediaAsset | null> {
  const song = SONGS.find((x) => x.id === sid), t = song ?? SOUNDTRACKS.find((x) => x.id === sid), from = path.join(ASSETS, "music", `${sid}.mp3`);
  if (!t || (!song && !fs.existsSync(from))) return null;
  const aid = `music_${sid}`, have = db.media.find((m) => m.id === aid);
  if (have && fs.existsSync(assetPath(have))) return have;
  const file = path.join(DIRS.media, `${aid}.mp3`), thumb = path.join(DIRS.thumbs, `${aid}.jpg`);
  if (song) {
    const got = await grab(songUrl(song));
    if (!got) { console.warn(`music: "${song.name}" couldn't be downloaded`); return null; }
    fs.writeFileSync(file, got);
  } else fs.copyFileSync(from, file);
  if (have) db.media.splice(db.media.indexOf(have), 1); // its file was cleaned up: this is the new one
  const info = await probe(file, t.name);
  await waveformThumb(file, thumb);
  const asset: MediaAsset = { id: aid, name: t.name, url: urlFor(file), thumb: urlFor(thumb), ...info, createdAt: Date.now(), builtIn: true, analysis: { duration: info.duration, scenes: [], silences: [], loudness: song ? await loudness(file) : -16, envelope: [], brightness: 0, saturation: 0, warmth: 0 } };
  db.media.push(asset);
  save();
  return asset;
}
