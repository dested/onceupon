import { createHmac } from 'node:crypto'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { env } from './env'
import { log } from './logger'

/**
 * The word-free copy of a drawing call (`CallLog.picture`) that the admin's story replay plays.
 *
 * The model answers in a tiny drawing language (the kit and sketch dialects: src/llm/kit/prompt.ts,
 * src/llm/sketch/prompt.ts; the relay forwards no other). Some of it can carry what the child said:
 * - `say <id> <words>` speech bubbles: the whole line is dropped;
 * - double-quoted strings: kit `place … "title"`, `<kind> … "name"`, `ent … "name"`; sketch
 *   `ent … "name"`, `scene … "<place>"`: blanked;
 * - ids: the model names a character after the story (`dinosaur sprinkles 600`, `move sprinkles …`,
 *   `keep=sprinkles`, `in=sprinkles`, `sprinkles.cape …`): every word that is not drawing vocabulary
 *   becomes an opaque per-session token (`n` + 8 hex, an HMAC of the session id and the word), the same
 *   token everywhere in the session so every later reference still lands;
 * - `# comments`, stray prose and code fences: comments and fences are dropped, and prose is masked
 *   word by word by the same rule (it never parsed anyway);
 * - `skip …` (and a whole-line `# nothing`): kept as a bare `skip`.
 * What is left: verbs, numbers, path letters, colors, and words from the drawing vocabulary (catalog
 * kinds, places, moods, poses, sizes, wear, effects...). Nothing else a child said can survive.
 *
 * The vocabulary is read from the studio's own modules at boot (computed-path imports, as
 * prompt-allowlist.ts does), so a new kit kind or crayon is known without touching this file. Keeping a
 * word never changes what a line means; masking a grammar word would. So the vocabulary errs wide, and
 * picture.test.ts runs both prompts' examples, stripped, through the studio's real parsers.
 */

// ---------------------------------------------------------------- what the studio executed

/** A whole line meaning "nothing fit to draw" (relay.ts SKIP_LINE; the studio's KIT_SKIP_RE). */
const SKIP_LINE = /^(skip\b|#\s*nothing[\s.!]*$)/i

/**
 * The lines of one call as the studio's Director executed them (src/llm/director.ts):
 * - every complete line, the moment it landed (an aborted or failed call keeps what it drew: a
 *   restart throws the call away but never takes lines off the page);
 * - the unterminated last line only when the call finished cleanly (the Director runs its trailing
 *   buffer after the stream ends, not when it throws);
 * - nothing from a skip line on (the Director stops the call there).
 * `text` is what reached the studio (the relay passes only what it wrote before the client went away).
 */
export function seenLines(text: string, completed: boolean): string[] {
  const parts = text.split('\n')
  // The last part is unterminated ('' when the text ended with a newline).
  if (!completed) parts.pop()
  const out: string[] = []
  for (const raw of parts) {
    const line = raw.trim()
    if (!line) continue
    if (SKIP_LINE.test(line)) break
    out.push(line)
  }
  return out
}

// ---------------------------------------------------------------- strip the words

/** Drop `say` lines, blank double-quoted strings, drop comments and fences. Lines in, lines out. */
export function stripWords(lines: string[]): string[] {
  const out: string[] = []
  for (const raw of lines) {
    let line = raw.trim().replace(/^```\w*/, '').replace(/```$/, '').trim()
    if (!line) continue
    if (SKIP_LINE.test(line)) {
      out.push('skip')
      continue
    }
    if (line.startsWith('#') || line.startsWith('//')) continue
    if (/^say\b/i.test(line)) continue
    line = line.replace(/"[^"]*"/g, '')
    // An unclosed quote (a cut-off line) hides everything after it.
    const open = line.indexOf('"')
    if (open >= 0) line = line.slice(0, open)
    line = line.replace(/\s+/g, ' ').trim()
    if (line) out.push(line)
  }
  return out
}

// ---------------------------------------------------------------- mask the names

export interface PictureVocab {
  /** Lowercase grammar and catalog words a line may keep. */
  words: ReadonlySet<string>
  /** Catalog kinds and their aliases (lowercase), for findKit-style matches (`bunny2`, `bunnies`). */
  kinds: ReadonlySet<string>
}

/**
 * Grammar words of the kit and sketch dialects that no studio module exports as a list. Over-wide on
 * purpose: an extra grammar word here can't leak a name; a missing one breaks that word's replay.
 */
const GRAMMAR = [
  // verbs (kit, sketch, ops)
  'place', 'move', 'mv', 'pose', 'say', 'fx', 'effect', 'rm', 'remove', 'hide', 'recolor', 'color', 'pass', 'wait', 'skip',
  'ent', 'entity', 'draw', 'face', 'bg', 'turn', 'flip', 'line', 'scene', 'page', 'nothing',
  // time, weather, skies and grounds
  'day', 'sunset', 'night', 'dawn', 'storm', 'indoor', 'space', 'underwater', 'paper', 'rain', 'snow',
  'grass', 'sand', 'water', 'floor', 'road', 'moon', 'dirt', 'none',
  // moods and poses, with the kit's aliases
  'scared', 'shocked', 'crying', 'mad', 'tired', 'smiling', 'excited',
  'sitting', 'sits', 'sleeping', 'asleep', 'lying', 'flying', 'swimming', 'standing', 'awake', 'stand',
  // sizes, facing, gestures, move styles
  'tiny', 'small', 'big', 'huge', 'giant', 'left', 'right', 'front',
  'shake', 'jump', 'spin', 'celebrate', 'glide', 'walk', 'hop',
  // effects (prompt names and engine names)
  'burst', 'smoke', 'sparkles', 'hearts', 'fire', 'stars', 'poof', 'explode', 'sparkle',
  // idles and layers
  'idle', 'breathe', 'float', 'sway', 'still', 'back', 'far', 'bounce', 'bob', 'wobble', 'wiggle', 'swing', 'hover', 'bobbing',
  // shapes and fills
  'circle', 'oval', 'ellipse', 'rect', 'poly', 'blob', 'curve', 'path', 'stamp', 'mirror', 'hollow', 'stripes', 'spots', 'dots',
  // scene
  'clear', 'keep',
  // default part names the parsers fall back to (sketch `face <id>` without a part means `head`)
  'head', 'body',
  // wear aliases (src/llm/kit/library/wear.ts keeps them private)
  'sunhat', 'cowboyhat', 'witchhat', 'wizard', 'party', 'piratehat', 'baseballcap', 'shades', 'patch', 'tie', 'fairywings',
]

const here = path.dirname(fileURLToPath(import.meta.url))
const STUDIO = path.resolve(here, '../../../src')

/** One export of a studio module, read as `unknown`. */
async function studioExport(file: string, name: string): Promise<unknown> {
  const mod: unknown = await import(path.join(STUDIO, file))
  return typeof mod === 'object' && mod !== null ? Reflect.get(mod, name) : undefined
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])
const keysOf = (v: unknown): string[] => (typeof v === 'object' && v !== null && !Array.isArray(v) ? Object.keys(v) : [])
/** `name` (and `aliases`) of each object in an exported list (KITS kinds, PLACES names). */
function names(v: unknown, field: string): string[] {
  if (!Array.isArray(v)) return []
  const out: string[] = []
  for (const item of v) {
    if (typeof item !== 'object' || item === null) continue
    const name: unknown = Reflect.get(item, field)
    if (typeof name === 'string') out.push(name)
    out.push(...strings(Reflect.get(item, 'aliases')))
  }
  return out
}

async function loadVocab(): Promise<PictureVocab> {
  const [kits, places, wear, kitColors, sketchColors, crayons, stamps, moods, poses] = await Promise.all([
    studioExport('llm/kit/library/index.ts', 'KITS'),
    studioExport('llm/kit/library/places.ts', 'PLACES'),
    studioExport('llm/kit/library/wear.ts', 'WEAR'),
    studioExport('llm/kit/palette.ts', 'KIT_COLORS'),
    studioExport('llm/sketch/palette.ts', 'SKETCH_COLORS'),
    studioExport('engine/colors.ts', 'CRAYONS'),
    studioExport('engine/stamps.ts', 'STAMP_NAMES'),
    studioExport('llm/kit/types.ts', 'MOODS'),
    studioExport('llm/kit/types.ts', 'POSES'),
  ])
  const kinds = names(kits, 'kind').map((k) => k.toLowerCase())
  if (kinds.length === 0) throw new Error('picture vocab: no kit kinds (src/llm/kit/library KITS)')
  const words = [
    ...GRAMMAR,
    ...names(places, 'name'),
    ...strings(wear),
    ...keysOf(kitColors),
    ...keysOf(sketchColors),
    ...keysOf(crayons),
    ...strings(stamps),
    ...strings(moods),
    ...strings(poses),
  ].map((w) => w.toLowerCase())
  return { words: new Set(words), kinds: new Set(kinds) }
}

/** Without the studio's catalog every kind would be masked: replays break, but no word leaks. */
const FALLBACK_VOCAB: PictureVocab = { words: new Set(GRAMMAR), kinds: new Set() }

let vocab: Promise<PictureVocab> | null = null

/** The drawing vocabulary, loaded once (FALLBACK_VOCAB, logged, if the studio's modules won't load). */
export function pictureVocab(): Promise<PictureVocab> {
  vocab ??= loadVocab().catch((e: unknown) => {
    log.error(`[picture] vocabulary failed to load, kinds will be masked: ${e instanceof Error ? e.message : String(e)}`)
    return FALLBACK_VOCAB
  })
  return vocab
}

/** A catalog kind as the kit parser's findKit reads it, plus a numbered copy (`bunny2`, `cat_1`). */
function isKindish(word: string, kinds: ReadonlySet<string>): boolean {
  const w = word.toLowerCase().replace(/[-_]?\d+$/, '').replace(/_/g, '')
  return kinds.has(w) || (w.endsWith('s') && kinds.has(w.slice(0, -1)))
}

const NUMERIC = /^[-+]?[\d.,]+$/
const HEX = /^#[0-9a-f]{3,8}$/i
/** An SVG path command glued to its numbers (`M10,20`). */
const PATH_GLUED = /^[MLHVCSQTAZmlhvcsqtaz][-+\d.,]+$/
const KV = /^([A-Za-z]+)=(.*)$/

/** The opaque stand-in for a name: the same in every call of one session, meaningless outside it. */
export function maskWord(sessionId: string, word: string): string {
  return `n${createHmac('sha256', env.DEVICE_TOKEN_SECRET).update(`picture:${sessionId}:${word}`).digest('hex').slice(0, 8)}`
}

function maskToken(tok: string, v: PictureVocab, sessionId: string): string {
  if (tok.length <= 1 || NUMERIC.test(tok) || HEX.test(tok) || PATH_GLUED.test(tok)) return tok
  if (v.words.has(tok.toLowerCase()) || isKindish(tok, v.kinds)) return tok
  // `<id>.<part>`: each side on its own (a part named like the default `head` stays readable).
  const dot = tok.indexOf('.')
  if (dot > 0 && dot < tok.length - 1) {
    return `${maskToken(tok.slice(0, dot), v, sessionId)}.${maskToken(tok.slice(dot + 1), v, sessionId)}`
  }
  return maskWord(sessionId, tok)
}

/**
 * Replace every word that isn't drawing vocabulary with its per-session token. `key=a,b` values are
 * masked one by one (keep=, in=, on=, at=, wear=); a `name=` option is dropped whole.
 */
export function maskIds(lines: string[], v: PictureVocab, sessionId: string): string[] {
  const out: string[] = []
  for (const line of lines) {
    const toks: string[] = []
    for (const tok of line.split(/\s+/)) {
      if (!tok) continue
      const kv = KV.exec(tok)
      if (kv) {
        const key = kv[1] ?? ''
        if (key.toLowerCase() === 'name') continue
        const vals = (kv[2] ?? '').split(',').map((x) => (x ? maskToken(x, v, sessionId) : x))
        toks.push(`${key}=${vals.join(',')}`)
      } else toks.push(maskToken(tok, v, sessionId))
    }
    if (toks.length > 0) out.push(toks.join(' '))
  }
  return out
}

/**
 * `CallLog.picture` for one call: the lines the studio drew, every word stripped, joined with
 * newlines; null when nothing is left. Never throws (the call log must land regardless).
 */
export async function pictureFor(lines: string[], sessionId: string): Promise<string | null> {
  try {
    const kept = maskIds(stripWords(lines), await pictureVocab(), sessionId)
    return kept.length > 0 ? kept.join('\n') : null
  } catch (e) {
    log.error(`[picture] strip failed: ${e instanceof Error ? e.message : String(e)}`)
    return null
  }
}
