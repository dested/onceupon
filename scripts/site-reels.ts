/**
 * Build-time generator for the website's drawn pictures (apps/web/src/draw).
 *
 * Real story records (apps/web/src/draw/records/<id>.json, the studio's StoryRecord shape) go through
 * the real dialect they were recorded in (kit/ops/...), exactly as a replay would parse them, and come
 * out as typed command reels (apps/web/src/draw/reels/<id>.ts): the engine Commands each line became,
 * grouped into beats (the child's words, then what the crayon drew for them). The website then ships
 * only Scene + Stage (src/engine), never the dialects, their libraries or zod.
 *
 *   bun scripts/site-reels.ts            write apps/web/src/draw/reels/*.ts from every record
 *   bun scripts/site-reels.ts --check    exit 1 when the committed reels differ from a fresh build
 *   bun scripts/site-reels.ts --help
 *
 * Deterministic: the same records give byte-identical files (no clocks, no randomness, sorted ids).
 */
import { readFileSync, readdirSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { isDialectId, makeDialect } from '~/llm/dialect'
import { Scene } from '~/engine/scene'
import { VirtualClock, type Clock } from '~/engine/clock'
import type { Command } from '~/engine/types'
import { parseStoryRecord } from '~/story/storage'

const ROOT = resolve(import.meta.dir, '..')
const DRAW = join(ROOT, 'apps/web/src/draw')
const RECORDS = join(DRAW, 'records')
const REELS = join(DRAW, 'reels')
const RERUN = 'bun scripts/site-reels.ts'

/** Gaps between lines inside one beat are capped: a reel starts drawing as soon as its beat does. */
const MAX_STEP_GAP_MS = 400

interface Step {
  at: number
  cmds: Command[]
}
interface Beat {
  words: string
  steps: Step[]
  end: boolean
}
interface Reel {
  id: string
  title: string
  seed: number
  beats: Beat[]
}

function usage(): string {
  return [
    'site-reels: story records -> typed command reels for the website (apps/web/src/draw/reels)',
    '',
    `  ${RERUN}            rebuild every reel from apps/web/src/draw/records/*.json`,
    `  ${RERUN} --check    exit 1 if any committed reel differs from a fresh build`,
    `  ${RERUN} --help     this text`,
    '',
    'A record is a studio StoryRecord (src/story/storage.ts) saved as JSON; its file name is the reel id',
    '(lowercase letters, digits and dashes). Exit codes: 0 ok, 1 failure or --check drift, 2 bad usage.',
  ].join('\n')
}

/**
 * The value as TypeScript source: like JSON, but numbers rounded to 3 decimals (world units: smaller
 * files, invisible on the page) and keys whose value is `undefined` kept, because the engine's
 * Command types spell them out (`bg.ground: string | undefined`).
 */
function toSource(v: unknown): string {
  if (v === undefined) return 'undefined'
  if (typeof v === 'number') return String(Math.round(v * 1000) / 1000)
  if (typeof v === 'string' || typeof v === 'boolean' || v === null) return JSON.stringify(v)
  if (Array.isArray(v)) return `[${v.map(toSource).join(',')}]`
  if (typeof v === 'object') {
    return `{${Object.entries(v)
      .map(([k, x]) => `${/^[A-Za-z_$][\w$]*$/.test(k) ? k : JSON.stringify(k)}:${toSource(x)}`)
      .join(',')}}`
  }
  throw new Error(`cannot write a ${typeof v} into a reel`)
}

function compile(id: string, file: string): Reel {
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'))
  const rec = parseStoryRecord(raw)
  if (!rec) throw new Error(`${file}: not a StoryRecord (src/story/storage.ts storyRecordSchema)`)
  const dialectId = rec.dialect ?? 'lines'
  if (!isDialectId(dialectId)) throw new Error(`${file}: unknown dialect "${dialectId}"`)

  const virtual = new VirtualClock()
  // Delayed commands (a pose flip after a move) belong to the beat whose line scheduled them.
  let beatNow = -1
  let firingBeat: number | null = null
  const clock: Clock = {
    now: () => virtual.now(),
    after: (ms, fn) => {
      const owner = beatNow
      return virtual.after(ms, () => {
        firingBeat = owner
        fn()
        firingBeat = null
      })
    },
    cancel: (timer) => virtual.cancel(timer),
  }
  const scene = new Scene()
  const dialect = makeDialect(dialectId, scene, { moderation: true, clock })
  const problems: string[] = []
  const apply = (cmds: Command[]): void => {
    for (const cmd of cmds) for (const ev of scene.apply(cmd)) if (ev.k === 'warn') problems.push(ev.message)
  }

  const beats: { words: string[]; steps: { t: number; cmds: Command[] }[]; end: boolean }[] = []
  const beat = (i: number) => {
    const b = beats[i]
    if (!b) throw new Error(`${file}: a command came before any words`)
    return b
  }
  dialect.later = (cmds) => {
    const owner = firingBeat ?? beatNow
    beat(owner).steps.push({ t: virtual.now(), cmds })
    apply(cmds)
  }

  for (const ev of rec.events) {
    virtual.advanceTo(ev.t)
    if (ev.k === 'words') {
      const open = beats[beatNow]
      // Words that arrive before anything was drawn for the beat are the same sentence still being said.
      if (open && open.steps.length === 0 && !open.end) open.words.push(ev.text)
      else {
        beats.push({ words: [ev.text], steps: [], end: false })
        beatNow = beats.length - 1
      }
    } else if (ev.k === 'end') {
      beat(beatNow).end = true
    } else {
      const res = dialect.parse(ev.line)
      if (!res.ok) throw new Error(`${file}: line does not parse in ${dialectId}: ${ev.line} (${res.error})`)
      beat(beatNow).steps.push({ t: ev.t, cmds: res.cmds })
      apply(res.cmds)
    }
  }
  virtual.advanceTo(Number.MAX_SAFE_INTEGER)
  if (problems.length) throw new Error(`${file}: the scene warned:\n  ${problems.join('\n  ')}`)

  return {
    id,
    title: rec.title,
    seed: rec.seed,
    beats: beats.map((b) => {
      const steps = [...b.steps].sort((x, y) => x.t - y.t)
      let at = 0
      let prev = steps[0]?.t ?? 0
      return {
        words: b.words.join(' ').replace(/\s+/g, ' ').trim(),
        end: b.end,
        steps: steps.map((s) => {
          at += Math.min(MAX_STEP_GAP_MS, Math.max(0, s.t - prev))
          prev = s.t
          return { at, cmds: s.cmds }
        }),
      }
    }),
  }
}

function reelModule(reel: Reel): string {
  return [
    `// Generated by scripts/site-reels.ts from apps/web/src/draw/records/${reel.id}.json. Do not edit.`,
    `// Rerun: ${RERUN}`,
    `import type { Reel } from '../reel'`,
    ``,
    `export const reel: Reel = ${toSource(reel)}`,
    ``,
  ].join('\n')
}

function indexModule(reels: Reel[]): string {
  const ids = reels.map((r) => r.id)
  const words = reels.map((r) => `  ${JSON.stringify(r.id)}: ${JSON.stringify(r.beats.map((b) => b.words))},`)
  const titles = reels.map((r) => `  ${JSON.stringify(r.id)}: ${JSON.stringify(r.title)},`)
  const loaders = reels.map(
    (r) => `  ${JSON.stringify(r.id)}: () => import('./${r.id}').then((m) => m.reel),`
  )
  return [
    `// Generated by scripts/site-reels.ts from apps/web/src/draw/records/*.json. Do not edit.`,
    `// Rerun: ${RERUN}`,
    `import type { Reel } from '../reel'`,
    ``,
    `export const REEL_IDS = ${JSON.stringify(ids)} as const`,
    `export type ReelId = (typeof REEL_IDS)[number]`,
    ``,
    `/** Each beat's words, for the server-rendered captions (the commands load lazily). */`,
    `export const REEL_WORDS: Record<ReelId, readonly string[]> = {`,
    ...words,
    `}`,
    ``,
    `export const REEL_TITLES: Record<ReelId, string> = {`,
    ...titles,
    `}`,
    ``,
    `export const loadReel: Record<ReelId, () => Promise<Reel>> = {`,
    ...loaders,
    `}`,
    ``,
  ].join('\n')
}

function main(argv: string[]): number {
  const args = new Set(argv)
  if (args.has('--help') || args.has('-h')) {
    console.log(usage())
    return 0
  }
  const unknown = [...args].filter((a) => a !== '--check')
  if (unknown.length) {
    console.error(`site-reels: unknown argument ${unknown.join(' ')}\n\n${usage()}`)
    return 2
  }
  const check = args.has('--check')
  if (!existsSync(RECORDS)) {
    console.error(`site-reels: no records folder at ${RECORDS}`)
    return 1
  }
  const files = readdirSync(RECORDS)
    .filter((f) => f.endsWith('.json'))
    .sort()
  if (!files.length) {
    console.error(`site-reels: no records in ${RECORDS}`)
    return 1
  }
  const reels: Reel[] = []
  for (const f of files) {
    const id = f.replace(/\.json$/, '')
    if (!/^[a-z][a-z0-9-]*$/.test(id)) {
      console.error(`site-reels: ${f}: the file name must be a reel id (lowercase letters, digits, dashes)`)
      return 1
    }
    reels.push(compile(id, join(RECORDS, f)))
  }
  const outputs = new Map<string, string>()
  for (const r of reels) outputs.set(join(REELS, `${r.id}.ts`), reelModule(r))
  outputs.set(join(REELS, 'index.ts'), indexModule(reels))

  if (check) {
    const stale = [...outputs].filter(([path, text]) => !existsSync(path) || readFileSync(path, 'utf8') !== text)
    for (const [path] of stale) console.error(`site-reels: out of date: ${path}`)
    if (stale.length) {
      console.error(`site-reels: run ${RERUN}`)
      return 1
    }
    console.log(`site-reels: ${reels.length} reels up to date`)
    return 0
  }
  mkdirSync(REELS, { recursive: true })
  for (const [path, text] of outputs) writeFileSync(path, text)
  for (const r of reels) {
    const steps = r.beats.reduce((n, b) => n + b.steps.length, 0)
    const bytes = Buffer.byteLength(outputs.get(join(REELS, `${r.id}.ts`)) ?? '')
    console.log(`site-reels: ${r.id}  ${r.beats.length} beats  ${steps} steps  ${(bytes / 1024).toFixed(1)} KB`)
  }
  return 0
}

try {
  process.exit(main(process.argv.slice(2)))
} catch (err) {
  console.error(`site-reels: ${err instanceof Error ? err.message : String(err)}`)
  process.exit(1)
}
