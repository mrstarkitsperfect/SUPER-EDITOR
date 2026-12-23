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
- OPENING: get to the people right away. If the notes say how it starts, that is the opening. A teaser with moments from later is only for makers who ask for one; without it, it reads as random clips.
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
    color: { brightness: 0, contrast: 1.06, saturation: 1.05, warmth: 0.05 },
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
  {
    id: "recap",
    name: "Event recap",
    match: /\b(?:event|wedding|birthday|party|family|holiday|trip|game day|highlights?) (?:recap|reel|highlights?|memories|montage)\b|\b(?:recap|highlight reel|montage|sizzle reel|memories video)\b/i,
    craft: `This is a recap: the feeling of an event in a few minutes, carried by music.
- Open on the best looking arrival or the place itself, then the title.
- Go in the order of the day: getting there, setting up, people, the main thing, the laughs, the end.
- Mostly pictures: short shots of faces, hands, food, decorations, hugs and movement, cut so each one shows something new.
- Let a real voice through now and then: a toast, a joke, a cheer, a line that says what this day was. Never talk for long.
- Every important person is seen at least twice.
- End on the warmest moment and hold it.`,
    coldOpen: { share: 0, max: 0 },
    confessionalShare: 0.15,
    pause: { scene: 1.5, confessional: 0.8 },
    visual: { min: 1.4, max: 3.2 },
    nameTags: false, placeCards: false, sfx: false,
    color: { brightness: 0.02, contrast: 1.05, saturation: 1.1, warmth: 0.12 },
    length: { share: 0.2, min: 45, max: 6 * 60 },
  },
  {
    id: "scripted",
    name: "Skit or short film",
    match: /\b(?:skit|short film|sketch comedy|comedy sketch|scripted|movie scene|web ?series)\b/i,
    craft: `This is a scripted piece: people play parts, and the clips are takes and angles of written scenes.
- Work out the script from the lines. Clips with the same lines are takes of the same moment: use the best one once, never two takes of a line.
- Put scenes in the order the story needs, which may not be the order they were filmed in. A setup comes before its payoff.
- Leave out slates, "action", "cut", laughing between takes and people asking what the line was.
- In a conversation, cut to whoever is speaking, and to the other person for a reaction that matters.
- Comedy: cut out of a scene right on the laugh line. Drama: hold a beat longer than feels comfortable.
- No name tags, no captions explaining the joke. Sound effects only where something on screen makes them.`,
    coldOpen: { share: 0, max: 0 },
    confessionalShare: 0,
    pause: { scene: 2, confessional: 1.5 },
    visual: { min: 1.5, max: 5 },
    nameTags: false, placeCards: false, sfx: false,
    color: { brightness: 0, contrast: 1.08, saturation: 0.98, warmth: 0.03 },
    length: { share: 0.6, min: 20, max: 30 * 60 },
  },
];

export const playbook = (id?: string) => PLAYBOOKS.find((p) => p.id === id);
/** The format someone asked for in plain words, if any. */
export const formatIn = (text?: string) => (text ? PLAYBOOKS.find((p) => p.match.test(text)) : undefined);
