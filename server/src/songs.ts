// Real recordings for every mood, free to use anywhere: the FreePD collection, released under CC0 (public domain).
// A song is fetched the first time an edit uses it, then kept with the project.
const FROM = "https://raw.githubusercontent.com/0lhi/FreePD/cf011c7016595833b550a88ff127f089188b25f8";

export interface Song { id: string; name: string; artist: string; file: string; about: string; /** Seconds of quiet build-up to skip. */ lead: number; /** Words in a scene that call for it, for edits made without AI. */ words?: RegExp }
const S = (file: string, artist: string, about: string, o: { lead?: number; words?: RegExp } = {}): Song => {
  const name = file.slice(file.indexOf("/") + 1);
  return { id: name.toLowerCase().replace(/'/g, "").replace(/[^a-z0-9]+/g, "-"), name, artist, file: `${file}.mp3`, about, lead: o.lead ?? 0, ...(o.words ? { words: o.words } : {}) };
};
const K = "Kevin MacLeod", R = "Rafael Krux", T = "Bryan Teoh", N = "Alexander Nakarada";

export const SONGS: Song[] = [
  // big entrances and contests
  S("Epic/New Hero in Town", K, "a hero walks in: brass and drums, instantly grand. Slow-motion entrances, a champion", { words: /arriv|walk(?:s|ing)? (?:in|up)|entrance/i }),
  S("Epic/Strength of the Titans", K, "huge choir and drums, one minute: the most serious thing ever, for something that isn't"),
  S("Epic/Kings Trailer", R, "a film trailer with a rising orchestra: rivals, teams, a season opener"),
  S("Epic/Overture", N, "a proud orchestra opening an adventure", { lead: 5 }),
  S("Epic/Video Game Blockbuster", R, "choir and orchestra that keeps building: the final round, a verdict", { words: /winner|judg|verdict|final/i }),
  S("Epic/Epic Boss Battle", R, "full-force battle: the last fight, no mercy"),
  S("Epic/Fanfare X", N, "a short royal fanfare: a winner is crowned"),
  S("Scoring/City Run", R, "forty seconds of a chase: the clock is running out"),
  S("Scoring/Guerilla Tactics", R, "tense low strings and light drums: strategy, cooking against the clock, watching the others", { words: /cook|chop|contest|competition|challenge|race|round/i }),
  S("Miscellaneous/Uberpunch", N, "heavy metal wrestler entrance: absurdly aggressive"),
  S("Miscellaneous/Sun Up Gunned Down", T, "a western standoff: two people stare each other down"),
  // comedy
  S("Comedy/Fancy Family", R, "prim, bouncy strings: posing, matching outfits, a family pretending to be perfect", { words: /photo|picture|pose|outfit|dress/i }),
  S("Miscellaneous/The Celebrated Minuet", R, "Boccherini's posh minuet: fake elegance, manners, a very fancy plate of something plain"),
  S("Comedy/Busybody", T, "happily frantic: too many people in one kitchen"),
  S("Comedy/Managing Mischief", T, "sneaky and careful: a plan, a secret, someone up to no good", { words: /secret|sneak|plan|prank|hid(?:e|ing)/i }),
  S("Comedy/Attic Secrets", R, "big comic romp with low brass: clumsy confidence"),
  S("Comedy/Rush", R, "fast and funny: everything goes wrong at once", { words: /late|hurry|mess|chaos|spill|burn/i }),
  S("Comedy/Wakka Wakka", T, "yakety sax: a silly chase, pure slapstick"),
  S("Comedy/Fenster's Explanation", K, "wobbly funky clarinet: a bad excuse, someone explaining at length", { lead: 20, words: /explain|excuse|argu|complain/i }),
  S("Comedy/Vintage Party", R, "a 1960s cocktail party: hosts, guests, getting ready", { words: /party|guests|drinks?/i }),
  S("Comedy/Spring Chicken", T, "a sunny 1950s neighborhood: a wholesome morning, breakfast, chores", { words: /breakfast|morning|pancake|coffee|chores|clean/i }),
  S("Comedy/Hopeful", R, "simple casual fun: kids, games, small wins", { words: /kids?|play|game|toy/i }),
  S("Comedy/Going Bananas", T, "a beach party gone silly: dancing badly"),
  S("Miscellaneous/Dark Hallway", K, "dry, quirky solo piano: an awkward silence that lasts, dark comedy"),
  S("Upbeat/Stereotype News", R, "an old TV news theme: breaking news about nothing, announcing the rules"),
  // reality drama and gossip
  S("Scoring/Patron Saint of Heists", T, "smooth groove under a smart plan: confessionals, scheming, side-eye", { words: /gossip|said|told|drama|tension/i }),
  S("Scoring/The Drama", R, "modern pulsing tension: an argument, a wait, someone is about to be sent home"),
  S("Scoring/Dreams of Vain", R, "swagger for a character who loves themselves"),
  S("Miscellaneous/A Good Bass for Gambling", "Komiku", "sly brushed jazz: a bet, a bluff, card night", { words: /cards?|bet|poker|board game/i }),
  S("Miscellaneous/Hold on a Sec", T, "old school clean funk: confident people, trash talk", { words: /trash talk|brag|show(?:ing)? off/i }),
  S("Miscellaneous/Funkeriffic", K, "seventies cop-show groove: an investigation"),
  // party, travel, warm days
  S("Miscellaneous/Downtown Boogie", T, "lounge disco: late night, singing, dancing, karaoke", { words: /karaoke|danc|sing|night out|club/i }),
  S("Miscellaneous/Gotta Keep On Movin", T, "disco that fills up slowly: a dance floor", { lead: 15 }),
  S("Electronic/Goodnightmare", K, "driving synth beat: modern, quick explaining, getting ready"),
  S("Miscellaneous/Trip Up North", T, "big open guitars: the road, driving, arriving somewhere", { lead: 9, words: /driv|road|car|trip|travel|airport|pack/i }),
  S("Upbeat/Happy Whistling Ukulele", R, "whistling and ukulele: easy friendly fun"),
  S("Upbeat/Funshine", K, "ukulele and synth, full of energy: a sunny montage", { words: /beach|pool|swim|sun|lake|boat/i }),
  S("Upbeat/Be Chillin", N, "laid-back beat that grows: hanging out", { lead: 5 }),
  S("Scoring/Slice of Life", T, "the start of a romantic comedy: an ordinary day with charming people"),
  S("World/Le Baguette", N, "French accordion: food with an attitude", { words: /dinner|restaurant|dessert|wine|chef|eat/i }),
  S("World/Village Tarantella", K, "Italian wedding dance: pizza, pasta, a big loud table", { words: /pizza|pasta|italian/i }),
  // spooky
  S("Horror/Footsteps in the Attic", "Arthur Fordsworthy", "creepy plucks and piano: something is upstairs", { lead: 5 }),
  S("Horror/Horror Suspense", R, "real horror film nerves: the lights are out", { words: /dark|power|storm|scar|ghost|thunder|lights? out/i }),
  S("Horror/Creepy Hallow", N, "light, tinkling haunted house: a funny kind of scared"),
  S("Horror/Nightmare", N, "short spooky build with a wink"),
  // warm and sincere
  S("Romance/Romantic Inspiration", R, "warm orchestra that rises: love, a toast, thank you", { words: /love|thank|wedding|toast|proud/i }),
  S("Romance/Shining Stars", R, "soft piano and voices: a tender ending, quiet words"),
  S("Romance/Nostalgic Piano", R, "lonely piano: a loss, or a mock-tragic one", { words: /los(?:t|es)|eliminated|sad|cry|miss/i }),
  S("Romance/Piano Magic Motive", K, "slow sad piano: somebody's dream just died"),
  S("Romance/Lucky Break", T, "smooth saxophone: over-the-top romance, a joke about seduction"),
  S("Romance/Landra's Dream", "Jason Shaw", "bright acoustic guitar: goodbyes, the drive home, friends", { words: /goodbye|bye|leav|last day|home|hug/i }),
  S("Upbeat/Inventing Flight", T, "bright and grand: a discovery, a happy ending", { lead: 5 }),
];
export const songUrl = (s: Song) => `${FROM}/${s.file.split("/").map(encodeURIComponent).join("/")}`;

/** How people ask for a mood, with the songs that have it, best first. */
const MOODS: [RegExp, string[]][] = [
  [/\bcalm|chill|relax|soft|gentle|mellow|slower|quieter|peaceful/i, ["be-chillin", "landras-dream", "slice-of-life", "shining-stars"]],
  [/\bhype|energetic|upbeat|faster|exciting|pump/i, ["funshine", "gotta-keep-on-movin", "goodnightmare", "hold-on-a-sec"]],
  [/\bfunny|silly|goofy|playful|comedy/i, ["going-bananas", "attic-secrets", "wakka-wakka", "busybody"]],
  [/\bspooky|scary|creepy|horror/i, ["footsteps-in-the-attic", "creepy-hallow", "horror-suspense"]],
  [/\bsad|emotional|touching/i, ["nostalgic-piano", "piano-magic-motive", "shining-stars"]],
  [/\btense|suspense|dramatic|intense|drama\b/i, ["the-drama", "guerilla-tactics", "sun-up-gunned-down"]],
  [/\bepic|big|grand|heroic/i, ["new-hero-in-town", "strength-of-the-titans", "kings-trailer"]],
];
/** The song for a scene when nobody read its mood: the one whose words turn up most, or an easy groove. */
export function songFor(text: string, taken: Set<string>, asked = false): string {
  let best = "patron-saint-of-heists", top = 0;
  const mood = asked ? MOODS.find(([say]) => say.test(text))?.[1].find((m) => !taken.has(m) && SONGS.some((s) => s.id === m)) : null;
  if (mood) return mood;
  const said = new Set((text.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => !/^(some|something|change|swap|replace|switch|music|songs?|track|beat|with|that|this|here|under|over|more|into|different|another)$/.test(w)));
  for (const s of SONGS) {
    // the words that call for it count most, then, when a person asked, the words that describe it ("something spooky")
    const n = (s.words ? (text.match(new RegExp(s.words.source, "gi")) ?? []).length : 0) + (asked ? (s.about.toLowerCase().match(/[a-z]{4,}/g) ?? []).filter((w) => said.has(w)).length * 0.4 : 0) - (taken.has(s.id) ? 2 : 0);
    if (n > top) { top = n; best = s.id; }
  }
  return best;
}
