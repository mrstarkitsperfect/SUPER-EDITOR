// Talk to edit: turns a spoken sentence into something the editor can do right away.
// Only a sentence that is exactly one of these is instant; anything else goes to the prompt planner.

export type Say =
  | { do: 'play' } | { do: 'pause' } | { do: 'undo' } | { do: 'redo' } | { do: 'cancel' } | { do: 'yes' } | { do: 'no' } | { do: 'sleep' }
  | { do: 'goto'; at: number } | { do: 'end' } | { do: 'move'; by: number } | { do: 'cut'; dir: 1 | -1 }
  | { do: 'find'; words: string }
  | { do: 'split' } | { do: 'delete' } | { do: 'trim'; side: 'start' | 'end' } | { do: 'pauses' } | { do: 'duplicate' }
  | { do: 'volume'; by: number } | { do: 'mute' } | { do: 'zoom'; by: number }
  | { do: 'title'; text: string }
  | { do: 'ask'; text: string; big: boolean }

const ONES: Record<string, number> = { zero: 0, a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, 'a couple': 2, 'a couple of': 2, 'a few': 3, half: 0.5, 'half a': 0.5 }
const N = '(\\d+(?:\\.\\d+)?|a couple(?: of)?|a few|half an?|half|zero|an?|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty)'
const num = (s: string) => (/^\d/.test(s) ? Number(s) : ONES[s.replace(/^half an$/, 'half')] ?? 1)

/** "1:30", "two minutes and ten seconds", "45 seconds", "minute three". Null when it isn't a time. */
export function spokenTime(s: string): number | null {
  let m = /^(?:(\d+):)?(\d{1,2}):(\d{2})$/.exec(s)
  if (m) return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3])
  m = new RegExp(`^(?:minute|the) ${N}(?: minute mark)?$`).exec(s)
  if (m) return num(m[1]) * 60
  m = new RegExp(`^(?:${N} minutes?)?(?:(?: and)? ?${N} seconds?)?(?: mark| in)?$`).exec(s)
  return m && (m[1] || m[2]) ? (m[1] ? num(m[1]) * 60 : 0) + (m[2] ? num(m[2]) : 0) : null
}

const WAKE = /^(?:(?:hey|ok|okay|yo) )?(?:chopp?a|chopper|chop) /
const FILLER = /^(?:(?:um+|uh+|okay|ok|so|now|and|then|please|alright|all right|can you|could you|let's|go ahead and|just|actually|wait) )+/
const THIS = '(?: (?:this|that|it|the|this one|the current|this clip|that clip|the clip|this shot|that shot|the shot|this part))?(?: clip| shot| part| one)?'

/**
 * Reads one spoken sentence. While the video plays, its own voices reach the microphone too, so then only
 * "stop"/"pause" and sentences that start with "Choppa" count. Returns null for speech that isn't for the editor.
 */
export function understand(raw: string, playing: boolean): Say | null {
  let s = raw.toLowerCase().replace(/[.,!?;]+(?=\s|$)/g, '').replace(/\s+/g, ' ').trim() + ' '
  const called = WAKE.test(s)
  s = s.replace(WAKE, '').replace(FILLER, '').trim().replace(/ (?:please|now|for me|thanks|thank you)$/, '')
  if (!s) return null
  const is = (re: string) => new RegExp(`^(?:${re})$`).exec(s)
  if (is('stop|pause|hold on|hold up|stop it|stop there|pause it|pause there|stop playing|right there')) return { do: 'pause' }
  if (playing && !called) return null
  if (is('play|play it|play that|play from here|keep going|resume|continue')) return { do: 'play' }
  if (is('undo|undo that|undo it|go back to before|put it back|take that back|scratch that')) return { do: 'undo' }
  if (is('redo|redo that|redo it')) return { do: 'redo' }
  if (is('cancel|cancel that|never ?mind|forget it|forget that')) return { do: 'cancel' }
  if (is("yes|yeah|yep|yup|do it|sure|go for it|confirm|yes do it")) return { do: 'yes' }
  if (is("no|nope|don't|don't do it|no don't")) return { do: 'no' }
  if (is('stop listening|go to sleep|mic off|turn off the mic|stop the mic')) return { do: 'sleep' }

  if (is('(?:go|jump|skip|take me)(?: back)? to the (?:start|beginning|top)|start over from the top|from the top|back to the (?:start|beginning)')) return { do: 'goto', at: 0 }
  if (is('(?:go|jump|skip|take me) to the end|the end')) return { do: 'end' }
  let m = is(`(?:go|jump|skip|move|rewind)? ?(?:back|backwards?|rewind)(?: by)? ${N} seconds?`) ?? is(`${N} seconds? back`)
  if (m) return { do: 'move', by: -num(m[1]) }
  m = is(`(?:go|jump|skip|move)? ?(?:forward|ahead|skip)(?: by)? ${N} seconds?`) ?? is(`${N} seconds? (?:forward|ahead)`)
  if (m) return { do: 'move', by: num(m[1]) }
  if (is('go back|back up|rewind|back up a (?:bit|little)|go back a (?:bit|little)')) return { do: 'move', by: -5 }
  if (is('(?:(?:go|jump|skip) to )?(?:the )?next (?:cut|clip|shot|one)|next')) return { do: 'cut', dir: 1 }
  if (is('(?:(?:go|jump|skip)(?: back)? to )?(?:the )?(?:previous|last) (?:cut|clip|shot|one)|previous')) return { do: 'cut', dir: -1 }
  m = is('(?:go|jump|skip|take me|find|show me)(?: back)?(?: to)? (?:the )?(?:part|bit|place|moment|spot)? ?(?:where|when) (?:(?:she|he|they|i|we|somebody|someone|\\w+) (?:says?|said|talks? about|talked about|mentions?|mentioned)) (.+)')
  if (m) return { do: 'find', words: m[1] }
  m = is('(?:go|jump|skip|take me) to (?:the )?(.+)')
  if (m) { const at = spokenTime(m[1]) ?? spokenTime(`the ${m[1]}`); if (at != null) return { do: 'goto', at } }

  if (is(`(?:cut|split|slice|chop)${THIS}(?: right)?(?: here| there)?|make a cut(?: here)?|split it`)) return { do: 'split' }
  if (is(`(?:delete|remove|lose|get rid of|cut out|take out)${THIS}|cut (?:this|that|it) out|take (?:this|that|it) out`)) return { do: 'delete' }
  if (is('(?:start|begin) (?:it |the clip |this clip )?here|cut everything before (?:this|here)|trim the start(?: to here)?')) return { do: 'trim', side: 'start' }
  if (is('end (?:it |the clip |this clip )?here|cut the rest(?: off)?|trim the end(?: to here)?')) return { do: 'trim', side: 'end' }
  if (is(`(?:cut|remove|take out|tighten) (?:the |all the )?(?:pauses|silences?|dead air|gaps)(?: in this clip| here| in this)?`)) return /this|here/.test(s) ? { do: 'pauses' } : { do: 'ask', text: raw.trim(), big: false }
  if (is(`(?:duplicate|copy|repeat)${THIS}`)) return { do: 'duplicate' }
  if (is(`(?:make |turn )?${'(?:this |that |it |this clip |that clip )?'}(?:a (?:bit|little) )?(?:louder|up)|turn (?:it|this|that) up(?: a (?:bit|little))?`)) return { do: 'volume', by: 1.35 }
  if (is(`(?:make |turn )?(?:this |that |it |this clip |that clip )?(?:a (?:bit|little) )?(?:quieter|softer|down)|turn (?:it|this|that) down(?: a (?:bit|little))?`)) return { do: 'volume', by: 0.74 }
  if (is(`mute${THIS}`)) return { do: 'mute' }
  if (is(`(?:zoom|punch|push) in(?: on (?:this|that|it|her|him|them)| here)?(?: a (?:bit|little))?(?: more)?|closer`)) return { do: 'zoom', by: 0.12 }
  if (is(`(?:zoom|pull) (?:back )?out(?: a (?:bit|little))?(?: here)?|wider`)) return { do: 'zoom', by: -0.12 }
  if (is('(?:add|put)(?: a| the)? (?:title|text|words)(?: here)?(?: that says| saying)? (.+)')) {
    const t = /(?:title|text|words)(?: here)?(?: that says| saying)? (.+?)[.!]?$/i.exec(raw.trim())
    // "a title that drops in from the top" describes a look, which the planner handles
    if (t && /that says|saying/i.test(raw)) return { do: 'title', text: t[1] }
  }
  const words = s.split(' ').length
  // two loose words are usually talk in the room, unless they start like an edit
  if (words < 2 || (words < 3 && !called && !/^(?:delete|remove|add|make|cut|put|change|move|fade|slow|speed|clear) /.test(s))) return null
  return { do: 'ask', text: raw.trim().replace(/^(?:(?:hey|ok|okay|yo),? )?(?:chopp?a|chopper|chop),? /i, ''), big: /\b(everything|start over|whole (?:thing|video|movie|edit)|all (?:the|of the) (?:clips|text|titles|captions|music)|from scratch|reality (?:show|style)|documentary|re-?do the (?:edit|movie|video))\b/.test(s) }
}

/** Finds where something is said: the best run of matching words, the next one after `from` first. */
export function findSaid(words: { text: string; start: number }[], query: string, from = -1): number | null {
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')
  const skip = new Set(['the', 'a', 'an', 'about', 'that', 'to', 'and', 'of', 'it', 'is', 'was'])
  const q = query.split(/\s+/).map(norm).filter((w) => w && !skip.has(w))
  if (!q.length) return null
  const same = (a: string, b: string) => a === b || (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)))
  const list = words.map((w) => ({ t: norm(w.text), at: w.start })).filter((w) => w.t)
  const hits: { at: number; n: number }[] = []
  list.forEach((w, i) => {
    if (!q.some((x) => same(w.t, x))) return
    const near = list.slice(i, i + q.length * 2 + 3)
    hits.push({ at: w.at, n: q.filter((x) => near.some((y) => same(y.t, x))).length })
  })
  const best = Math.max(0, ...hits.map((h) => h.n))
  if (best < Math.ceil(q.length * 0.6)) return null
  const good = hits.filter((h) => h.n === best)
  return (good.find((h) => h.at > from + 1) ?? good[0]).at
}
