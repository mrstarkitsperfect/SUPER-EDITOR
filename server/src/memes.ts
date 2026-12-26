// Memes for a joke: well-known reaction pictures, fetched the first time one is used, and the maker's own (any clip or
// picture in a folder called "memes"). They are dropped in for a second or two, or shown while someone keeps talking.
import fs from "node:fs";
import path from "node:path";
import type { MediaAsset } from "../../shared/types.ts";
import { probe, run, thumbnail } from "./ffmpeg.ts";
import { grab } from "./grab.ts";
import { PHOTO_SECONDS, photoClip } from "./photo.ts";
import { DIRS, assetPath, db, save, urlFor } from "./store.ts";

/** Moving versions come from Giphy, blank templates from the open-source memegen project. The pictures belong to the shows, films and people in them. */
const FROM = "https://raw.githubusercontent.com/jacebrowning/memegen/main/templates";

interface Meme { id: string; name: string; when: string; file: string; /** The moving version on Giphy, and the second its best part starts. */ moves?: string; from?: number }
const M = (id: string, name: string, when: string, ext = "jpg", moves?: string, from?: number): Meme => ({ id, name, when, file: `default.${ext}`, moves, from });
export const MEMES: Meme[] = [
  M("fine", "This is fine (dog in the fire)", "everything is going wrong and someone acts calm", "gif"),
  M("math-lady", "Confused math lady", "nobody can follow the rules, the score or the plan; confused", "jpg", "WRQBXSCnEFJIuxktnw", 1.4),
  M("kombucha", "Kombucha girl", "tasting something: disgust, then maybe", "png", "YoPETEwf7sbCdo1LMi"),
  M("saltbae", "Salt Bae", "someone cooks or seasons like a professional chef", "jpg", "3o7P4F86TAI9Kz7XYk"),
  M("pikachu", "Surprised Pikachu", "shocked by something they should have seen coming"),
  M("michael-scott", "Michael Scott yelling", "no, please, no: horror at bad news or a bad idea", "jpg", "vyTnNTrs3wqQ0UIvwE"),
  M("harold", "Hide the pain Harold", "smiling through something awful, polite suffering"),
  M("both", "Why not both?", "two choices, or people refuse to choose; both", "gif"),
  M("rollsafe", "Roll Safe (tapping his head)", "a plan that is clever and stupid at the same time; smart, think", "gif"),
  M("fry", "Suspicious Fry", "not sure if someone is lying; suspicious, doubt", "gif"),
  M("laughing-leo", "Laughing Leo", "smug, laughing at someone's expense; petty"),
  M("cheers", "Leo raising a glass", "a toast, a win, congratulations; cheers"),
  M("cinema", "Absolute cinema", "something small treated as a masterpiece; dramatic, perfection"),
  M("kermit", "Kermit sipping tea", "gossip, none of my business; tea"),
  M("evil-kermit", "Evil Kermit", "temptation: me and the voice that wants the bad idea"),
  M("spongebob", "Mocking SpongeBob", "repeating what someone said in a mocking voice"),
  M("spiderman", "Pointing Spider-Men", "two people who are exactly the same, or blame each other; same, twins"),
  M("disastergirl", "Disaster girl", "someone enjoys the chaos they caused"),
  M("slap", "The slap", "a comeback that hurt; slap"),
  M("facepalm", "Facepalm", "embarrassed for someone, a silly mistake", "jpg", "TJawtKM6OCKkvwCIqX"),
  M("grumpycat", "Grumpy cat", "no; someone in a bad mood, not a morning person; grumpy"),
  M("success", "Success kid", "a small victory; yes, won"),
  M("stonks", "Stonks", "a deal, a bet or a score going up", "png"),
  M("undertaker", "Undertaker behind you", "danger or a rival right behind someone who has no idea"),
  M("cryingfloor", "Crying on the floor", "sad, losing, going home"),
  M("oprah", "You get a...", "handing things out to everybody; everyone gets one", "gif"),
  M("money", "Shut up and take my money", "wanting something badly; buy, money", "gif"),
  M("sparta", "This is Sparta", "a battle cry before something harmless; fight, war"),
  M("trophy", "Trophy guarding", "bragging about a win"),
  M("keanu", "Conspiracy Keanu", "a sudden wild theory; what if"),
  M("woman-cat", "Woman yelling at a cat", "an argument where one side does not care; yelling"),
];

/** "own:<file id>" for the maker's own, otherwise the id from the list. */
export const isMeme = (a: MediaAsset) => !!a.meme || /^memes?$/i.test(a.folder ?? "");
const own = () => db.media.filter((a) => isMeme(a) && !a.builtIn && a.hasVideo !== false);
export const memeGuide = () => [...own().map((a) => `own:${a.id}: the maker's own meme "${a.name}"${a.story?.summary ? `, ${a.story.summary}` : ""}: prefer it where it fits`), ...MEMES.map((m) => `${m.id}: ${m.name}. ${m.when}`)].join("\n");
export const memeList = () => [...own().map((a) => ({ id: `own:${a.id}`, name: a.name, when: "Your own", thumb: a.thumb })), ...MEMES.map((m) => ({ id: m.id, name: m.name, when: m.when, thumb: `${FROM}/${m.id}/${m.file}` }))];

/** The meme someone means: by id, by name, or by the feeling ("something confused"). */
export function findMeme(said: string): string | null {
  const s = said.toLowerCase().trim();
  const mine = own();
  if (s.startsWith("own:")) return mine.some((a) => `own:${a.id}` === said) ? said : null;
  if (MEMES.some((m) => m.id === s)) return s;
  const plain = (t: string) => t.toLowerCase().replace(/\.[a-z0-9]{2,4}$/, "").replace(/[^a-z0-9]+/g, " ").trim();
  const named = mine.find((a) => s.includes(plain(a.name)) || (plain(s).length > 3 && plain(a.name).includes(plain(s))));
  if (named) return `own:${named.id}`;
  const words = (plain(s).match(/[a-z0-9]{3,}/g) ?? []).filter((w) => !/^(meme|memes|the|and|that|with|add|put|here|funny|something|one|this|for|says?|insert|drop|cut|cutaway|over|while|they|talk|talks|talking)$/.test(w)).map((w) => w.replace(/(ing|ed|s)$/, ""));
  let best: string | null = null, top = 0;
  for (const m of MEMES) {
    const name = plain(`${m.id} ${m.name}`), when = plain(m.when);
    const score = words.reduce((n, w) => n + (name.includes(w) ? 3 : when.includes(w) ? 1 : 0), 0);
    if (score > top) { top = score; best = m.id; }
  }
  return best;
}

/** A meme as media in this project, fetched the first time it is used. */
export async function memeAsset(mid: string): Promise<MediaAsset | null> {
  if (mid.startsWith("own:")) return own().find((a) => a.id === mid.slice(4)) ?? null;
  const m = MEMES.find((x) => x.id === mid);
  if (!m) return null;
  const aid = `meme_${mid}`, have = db.media.find((x) => x.id === aid), file = path.join(DIRS.media, `${aid}-moving.mp4`), thumb = path.join(DIRS.thumbs, `${aid}.jpg`);
  if (have && fs.existsSync(assetPath(have)) && assetPath(have) === file) return have;
  const old = have && fs.existsSync(assetPath(have)) ? have : null; // frozen, from before memes moved: better than none without internet
  const clip = m.moves ? await grab(`https://i.giphy.com/media/${m.moves}/giphy.mp4`, 30_000) : null;
  const got = clip ?? (await grab(`${FROM}/${mid}/${m.file}`, 30_000));
  if (!got) { if (old) return old; throw new Error(`The "${m.name}" meme couldn't be downloaded. Check the internet connection, or put your own memes in a folder called "memes" and link it.`); }
  const raw = path.join(DIRS.tmp, `${aid}${clip ? ".mp4" : path.extname(m.file)}`), still = path.join(DIRS.tmp, `${aid}-still.mp4`);
  fs.writeFileSync(raw, got);
  const make = async (input: string[], vf: string) => {
    const r = await run("ffmpeg", ["-y", "-v", "error", ...input, "-t", String(PHOTO_SECONDS), "-vf", `${vf},format=yuv420p,setsar=1`, "-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-movflags", "+faststart", file]);
    if (r.code !== 0) throw new Error(`The "${m.name}" meme couldn't be read.`);
  };
  try {
    const even = "scale=ceil(iw/2)*2:ceil(ih/2)*2";
    if (clip) {
      // what comes before the best part is played last, when it starts over
      const at = m.from ?? 0;
      await make(["-stream_loop", "-1", "-i", raw], `trim=start=${at},setpts=PTS-STARTPTS,fps=15,${even}`);
    } else if (m.file.endsWith(".gif")) await make(["-ignore_loop", "0", "-i", raw], `fps=15,${even}`);
    else {
      // it has always been a photo: a slow push in, so it never looks like a video that got stuck
      await photoClip(raw, still);
      const p = await probe(still, m.name), w = Math.ceil(p.width / 2) * 2, h = Math.ceil(p.height / 2) * 2;
      await make(["-i", still], `fps=30,scale=${w * 3}:${h * 3},zoompan=z='1+0.16*(1-exp(-on/45))':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${w}x${h}:fps=30`);
    }
  } finally { fs.rmSync(raw, { force: true }); fs.rmSync(still, { force: true }); }
  const info = await probe(file, m.name);
  await thumbnail(file, thumb, 0.5);
  if (have) db.media.splice(db.media.indexOf(have), 1); // its file was cleaned up: this is the new one
  const asset: MediaAsset = { id: aid, name: m.name, url: urlFor(file), thumb: urlFor(thumb), ...info, createdAt: Date.now(), builtIn: true, meme: true, photo: m.name, analysis: { duration: info.duration, scenes: [], silences: [], loudness: null, envelope: [], brightness: 100, saturation: 0, warmth: 0 } };
  db.media.push(asset);
  save();
  return asset;
}
