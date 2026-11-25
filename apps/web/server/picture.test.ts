import './test/setup'
import { describe, expect, test } from 'bun:test'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { maskIds, maskWord, pictureFor, pictureVocab, seenLines, stripWords } from './picture'

const STUDIO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../src')

/** One export of a studio module, read as `unknown` (apps/web's `~/` alias can't reach the studio). */
async function studio(file: string, name: string): Promise<unknown> {
  const mod: unknown = await import(path.join(STUDIO, file))
  return typeof mod === 'object' && mod !== null ? Reflect.get(mod, name) : undefined
}

async function prompt(file: string, name: string): Promise<string> {
  const v = await studio(file, name)
  if (typeof v !== 'string') throw new Error(`no ${name}`)
  return v
}

/** The `# Example` section's model lines (no NEW STORY lines). */
function exampleLines(system: string): string[] {
  return system
    .slice(system.indexOf('# Example'))
    .split('\n')
    .slice(1)
    .filter((l) => l.trim() && !l.startsWith('NEW STORY'))
}

type Parse = (line: string) => { ok: boolean; error: string | null }

/**
 * The studio's real dialect parser over one scene, as the Director runs it: each line's commands are
 * applied to the scene before the next line parses.
 */
async function studioParser(dialectFile: string, className: string): Promise<Parse> {
  const SceneCls = await studio('engine/scene.ts', 'Scene')
  const ClockCls = await studio('engine/clock.ts', 'VirtualClock')
  const DialectCls = await studio(dialectFile, className)
  if (typeof SceneCls !== 'function' || typeof ClockCls !== 'function' || typeof DialectCls !== 'function') {
    throw new Error('studio parser did not import')
  }
  const scene: unknown = Reflect.construct(SceneCls, [])
  const clock: unknown = Reflect.construct(ClockCls, [])
  const dialect: unknown = Reflect.construct(DialectCls, [scene, { moderation: true, clock }])
  const apply: unknown = Reflect.get(Object(scene), 'apply')
  const parse: unknown = Reflect.get(Object(dialect), 'parse')
  if (typeof apply !== 'function' || typeof parse !== 'function') throw new Error('no parse/apply')
  const applyAll = (cmds: unknown): void => {
    if (Array.isArray(cmds)) for (const c of cmds) Reflect.apply(apply, scene, [c])
  }
  Reflect.set(Object(dialect), 'later', applyAll)
  return (line) => {
    const r: unknown = Reflect.apply(parse, dialect, [line])
    const ok = Reflect.get(Object(r), 'ok') === true
    if (ok) applyAll(Reflect.get(Object(r), 'cmds'))
    const error: unknown = Reflect.get(Object(r), 'error')
    return { ok, error: typeof error === 'string' ? error : null }
  }
}

const SID = 'sess_test_1'

describe('stripWords', () => {
  test('drops say lines, blanks quoted strings, drops comments and fences, keeps skip bare', () => {
    expect(
      stripWords([
        'place meadow "the bunny\'s meadow"',
        'say dragon I\'m hungry',
        '  Say bunny hi  ',
        'ent bunny 340 h=280 "white bunny" back',
        'scene clear keep=bunny "inside the house"',
        '# the dragon is called Sprinkles',
        '// note',
        '```kit',
        '```',
        'skip because the words were about Lily',
        '# Nothing.',
        'bunny 380 "Lily',
        '""',
        '',
      ])
    ).toEqual([
      'place meadow',
      'ent bunny 340 h=280 back',
      'scene clear keep=bunny',
      'skip',
      'skip',
      'bunny 380',
    ])
  })
})

describe('seenLines (what the studio executed)', () => {
  test('a clean call keeps its unterminated last line', () => {
    expect(seenLines('place meadow\nbunny 380\nhouse 850 red', true)).toEqual(['place meadow', 'bunny 380', 'house 850 red'])
  })
  test('a failed or aborted call drops the cut-off last line but keeps every complete one', () => {
    expect(seenLines('place meadow\nbunny 380\nhouse 8', false)).toEqual(['place meadow', 'bunny 380'])
    expect(seenLines('place meadow\nbunny 380\n', false)).toEqual(['place meadow', 'bunny 380'])
  })
  test('nothing from a skip line on', () => {
    expect(seenLines('bunny 380\nskip\nhouse 850', true)).toEqual(['bunny 380'])
    expect(seenLines('# nothing\nbunny 380', true)).toEqual([])
  })
})

describe('maskIds', () => {
  test('names become per-session tokens, vocabulary stays, references still line up', async () => {
    const v = await pictureVocab()
    const s = maskWord(SID, 'sprinkles')
    const bg = maskWord(SID, 'badguy')
    expect(s).toMatch(/^n[0-9a-f]{8}$/)
    expect(
      maskIds(
        [
          'dinosaur sprinkles 600 purple big',
          'move sprinkles 700 525 2 glide',
          'sprinkles 800 surprised',
          'man badguy 1000 black angry left',
          'place bedroom night keep=sprinkles,bunny',
          'bunny2 600 sleep sleepy in=bed',
          'draw sprinkles.spikes red red poly -60 -190 60 -190',
          'ent lily 600 name=Lily idle=float',
          'fx burst 1000 400 80',
          'recolor bunny white pink',
        ],
        v,
        SID
      )
    ).toEqual([
      `dinosaur ${s} 600 purple big`,
      `move ${s} 700 525 2 glide`,
      `${s} 800 surprised`,
      `man ${bg} 1000 black angry left`,
      `place bedroom night keep=${s},bunny`,
      'bunny2 600 sleep sleepy in=bed',
      `draw ${s}.${maskWord(SID, 'spikes')} red red poly -60 -190 60 -190`,
      `ent ${maskWord(SID, 'lily')} 600 idle=float`,
      'fx burst 1000 400 80',
      'recolor bunny white pink',
    ])
  })

  test('the token depends on the session', () => {
    expect(maskWord('a', 'sprinkles')).not.toBe(maskWord('b', 'sprinkles'))
  })

  test('stray prose keeps no word outside the vocabulary', async () => {
    const v = await pictureVocab()
    const [line] = maskIds(['Here is Lily the brave knight'], v, SID)
    expect(line).toBeDefined()
    for (const w of ['Here', 'is', 'Lily', 'brave']) expect(line?.split(' ')).not.toContain(w)
  })
})

describe('the stripped prompt examples still parse in the studio', () => {
  test('kit: the dragon story', async () => {
    const lines = exampleLines(await prompt('llm/kit/prompt.ts', 'KIT_SYSTEM_PROMPT'))
    expect(lines.length).toBeGreaterThan(20)
    const picture = await pictureFor(lines, SID)
    expect(picture).not.toBeNull()
    const out = (picture ?? '').split('\n')
    // say lines and quoted titles are gone; no line carries the speech
    expect(out.some((l) => l.startsWith('say'))).toBe(false)
    expect(out.join('\n')).not.toContain('"')
    expect(out.join('\n')).not.toContain('hungry')
    expect(out.join('\n')).not.toContain('sleepover')
    expect(out).toContain('place meadow')
    expect(out).toContain(`man ${maskWord(SID, 'badguy')} 1000 black angry left`)
    const parse = await studioParser('llm/kit/dialect.ts', 'KitDialect')
    const bad = out.map((l) => ({ l, r: parse(l) })).filter((x) => !x.r.ok)
    expect(bad).toEqual([])
  })

  test('sketch: the bunny and the exploding house', async () => {
    const lines = exampleLines(await prompt('llm/sketch/prompt.ts', 'SKETCH_SYSTEM_PROMPT'))
    expect(lines.length).toBeGreaterThan(15)
    const picture = await pictureFor(lines, SID)
    const out = (picture ?? '').split('\n')
    expect(out.join('\n')).not.toContain('"')
    expect(out.join('\n')).not.toContain('uh oh')
    expect(out).toContain('scene clear keep=bunny')
    expect(out).toContain('ent bunny 340 h=280')
    const parse = await studioParser('llm/sketch/dialect.ts', 'SketchDialect')
    const bad = out.map((l) => ({ l, r: parse(l) })).filter((x) => !x.r.ok)
    expect(bad).toEqual([])
  })
})
