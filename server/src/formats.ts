// What each kind of show is made of. The story editor (story.ts) builds from these, so "make it reality style"
// always brings the same parts: which pieces the format needs, how they are cut, and what goes on screen.

export interface Playbook {
  id: string;
  name: string;
  /** Recognizes the format in plain words. */
  match: RegExp;
  /** How the format works, written for the AI editor. */
  craft: string;
  /** Teaser before the title: share of the length, and the most seconds it may take. */
  coldOpen: { share: number; max: number };
  /** Share of each scene given to people talking to camera about it. */
  confessionalShare: number;
  /** Silence longer than this comes out: in scenes, and in confessionals. */
  pause: { scene: number; confessional: number };
  /** Seconds a wordless shot holds. */
  visual: { min: number; max: number };
  /** Name and place lines on screen. */
  nameTags: boolean;
  placeCards: boolean;
  sfx: boolean;
  color: { brightness: number; contrast: number; saturation: number; warmth: number };
  /** Length when none is asked for: share of the footage, then limits in seconds. */
  length: { share: number; min: number; max: number };
}

export const PLAYBOOKS: Playbook[] = [
  {
    id: "reality",
    name: "Reality show",
    match: /\breality\b(?![- ]?check)|\bconfessionals?\b|\b(love is blind|selling sunset|too hot to handle|the circle|real housewives|big brother|bad girls club|jersey shore|kardashians?)\b/i,
    craft: `This is a streaming reality show (Netflix style). What makes it work:
- COLD OPEN: 20 to 50 seconds of the juiciest lines and reactions from later in the story, never explained, each one long enough to land, ending on the line that most makes you want to know what happened. Then the title.
- CONFESSIONALS are the backbone. Someone alone, talking to camera, says what they really thought. They are never played as one long block. Each scene is told as action, then the confessional line that reacts to it, then back to the action. A confessional line can set up a moment ("I knew it was going to go left"), contradict what we just saw, or land the joke. Use a complete thought, usually 5 to 20 seconds.
- CUTAWAYS: while someone in a confessional describes a moment, show that moment. Start on their face for a second or two, go to the footage while they keep talking, and come back for the punchline.
- SCENES run in the order things happened. Every scene opens with a wide or arriving shot of the place, has a small conflict, question, or joke, and ends on a reaction or a line that pulls you into the next one.
- REACTIONS matter as much as lines: laughs, looks, silence after something awkward. Keep them.
- CAST: people are introduced with a name tag the first time they speak in a confessional: their name, and a dry one-line joke or role under it.
- ENDING: everyone's last word on the trip, over the best looking shots, then out on a button (a laugh, a look, one last joke).
Stay truthful: never cut words together so that someone appears to say something they didn't, and never aim a reaction at a moment it wasn't about in a way that makes someone look bad.`,
    coldOpen: { share: 0.06, max: 50 },
    confessionalShare: 0.35,
    pause: { scene: 4, confessional: 1.3 },
    visual: { min: 1.8, max: 4 },
    nameTags: true, placeCards: true, sfx: true,
    color: { brightness: 0.01, contrast: 1.07, saturation: 1.12, warmth: 0.15 },
    length: { share: 0.4, min: 90, max: 25 * 60 },
  },
  {
    id: "documentary",
    name: "Documentary",
    match: /\bdocumentar(?:y|ies)\b|\bdoc(?:u)?[- ]?(?:style|series)\b|\bdocuseries\b/i,
    craft: `This is a documentary. Interviews carry the story and the footage proves it.
- Open with one striking line or image, then the title.
- Let people finish their thoughts. Interview passages run 8 to 30 seconds.
- Whenever someone describes something, show it: cut to footage while they keep talking.
- Scenes breathe. Hold good shots, keep natural sound, avoid fast cutting and jokes in the editing.
- Build from a question to an answer: where it starts, what got hard, what changed.
- End on a quiet image or a reflective line.
Never cut words together so that someone appears to say something they didn't.`,
    coldOpen: { share: 0.04, max: 25 },
    confessionalShare: 0.5,
    pause: { scene: 6, confessional: 2 },
    visual: { min: 3, max: 6 },
    nameTags: true, placeCards: true, sfx: false,
    color: { brightness: 0, contrast: 1.05, saturation: 0.95, warmth: 0.05 },
    length: { share: 0.4, min: 120, max: 40 * 60 },
  },
  {
    id: "vlog",
    name: "Travel vlog",
    match: /\b(?:travel |trip |daily |weekend )?vlog\b/i,
    craft: `This is a travel vlog. It should feel like being there with friends.
- Open with 10 to 20 seconds of the best moments, then a short title.
- Someone talking to camera tells us where we are and what is next; everything else is showing it.
- Keep it moving: short shots, quick montages of food, views and rides, then stop for the funny or real moments.
- Go in order through the days, one place at a time.
- End with a short wrap-up to camera.`,
    coldOpen: { share: 0.05, max: 20 },
    confessionalShare: 0.3,
    pause: { scene: 2.5, confessional: 0.9 },
    visual: { min: 1.2, max: 3 },
    nameTags: false, placeCards: true, sfx: true,
    color: { brightness: 0.02, contrast: 1.05, saturation: 1.15, warmth: 0.1 },
    length: { share: 0.35, min: 60, max: 20 * 60 },
  },
];

export const playbook = (id?: string) => PLAYBOOKS.find((p) => p.id === id);
/** The format someone asked for in plain words, if any. */
export const formatIn = (text?: string) => (text ? PLAYBOOKS.find((p) => p.match.test(text)) : undefined);
