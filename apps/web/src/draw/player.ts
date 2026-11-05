import { Scene } from '../../../../src/engine/scene'
import { Stage } from '../../../../src/engine/stage'
import type { Command } from '../../../../src/engine/types'
import type { Reel } from './reel'

/**
 * Plays a Reel on the real engine (src/engine Scene + Stage, the studio's renderer): the child's words
 * come out a word at a time, the crayon draws what they said stroke by stroke, the next beat waits for
 * the crayon, and "The End" gets the studio's finale. Driven by the shared ticker (`frame(now)`), on a
 * playhead that only moves while frames are drawn, so a picture scrolled away pauses mid-story.
 */

/** What a caption or a step list shows. */
export type Phase = 'waiting' | 'telling' | 'drawing' | 'ending' | 'done'

export interface PlayerState {
  phase: Phase
  /** Beat being told (-1 before the start). */
  beat: number
  /** Words of that beat said so far. */
  said: number
}

/** A child's pace, a little quick: about four words a second. */
const WORD_MS = 230
/** The first beat draws almost at once (the page promises a picture within ~300 ms of it showing up). */
const FIRST_DRAW_MS = 90
/** Later beats: the crayon starts partway through the sentence, as it does in the app. */
const DRAW_LEAD = 0.45
const DRAW_MAX_MS = 900
/** After the last line of a beat, moves and bubbles get this long before the next beat starts. */
const SETTLE_MS = 1100
const BEAT_PAUSE_MS = 650
/** A frame never advances the story by more than this (a tab coming back, a long scroll stall). */
const MAX_STEP_MS = 100

export function wordCount(words: string): number {
  return words.split(/\s+/).filter(Boolean).length
}

export class ReelPlayer {
  private readonly stage: Stage
  private scene = new Scene()
  private state: PlayerState = { phase: 'waiting', beat: -1, said: 0 }
  private playing = false
  /** Story ms: advances only while frames run. */
  private playhead = 0
  private lastNow = 0
  private beatAt = 0
  private stepIdx = 0
  private lastStepAt = 0
  private finaleAsked = false
  private nextBeatAt: number | null = null
  private dirty = true

  constructor(
    canvas: HTMLCanvasElement,
    private readonly reel: Reel,
    private readonly onState: (s: PlayerState) => void
  ) {
    this.stage = new Stage(canvas, { seed: reel.seed })
  }

  /** Frames per second this picture wants right now: full while the story runs, half while it only lives. */
  get fps(): number {
    if (this.calm) return this.dirty ? 60 : 0
    return this.playing ? 60 : 30
  }

  private get calm(): boolean {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  }

  get phase(): Phase {
    return this.state.phase
  }

  /** Tell the story from the first word. */
  play(now: number): void {
    this.reset()
    this.playing = true
    this.lastNow = now
    this.startBeat(0)
  }

  /** Reduced motion: the finished picture at once, no crayon. */
  finishNow(): void {
    this.reset()
    this.stage.showCursor = false
    let ended = false
    for (const beat of this.reel.beats) {
      for (const step of beat.steps) this.apply(step.cmds)
      ended ||= beat.end
    }
    this.stage.settle()
    if (ended) {
      void this.stage.finale(this.reel.seed)
      this.stage.settle()
    }
    const last = this.reel.beats.length - 1
    this.emit({ phase: 'done', beat: last, said: wordCount(this.reel.beats[last]?.words ?? '') })
    this.dirty = true
  }

  resize(): void {
    this.stage.resize()
    this.dirty = true
  }

  frame(now: number): void {
    const dt = Math.min(MAX_STEP_MS, Math.max(0, now - this.lastNow))
    this.lastNow = now
    if (this.playing) {
      this.playhead += dt
      this.advance()
    }
    this.stage.renderAt(now)
    this.dirty = false
  }

  private reset(): void {
    this.stage.clear()
    this.scene = new Scene()
    this.stage.showCursor = true
    this.playing = false
    this.playhead = 0
    this.stepIdx = 0
    this.finaleAsked = false
    this.nextBeatAt = null
  }

  private emit(next: PlayerState): void {
    const s = this.state
    if (s.phase === next.phase && s.beat === next.beat && s.said === next.said) return
    this.state = next
    this.onState(next)
  }

  private apply(cmds: readonly Command[]): void {
    for (const cmd of cmds) for (const ev of this.scene.apply(cmd)) this.stage.handle(ev)
  }

  private startBeat(i: number): void {
    this.beatAt = this.playhead
    this.stepIdx = 0
    this.lastStepAt = this.playhead
    this.nextBeatAt = null
    this.emit({ phase: 'telling', beat: i, said: 0 })
  }

  private advance(): void {
    const i = this.state.beat
    const beat = this.reel.beats[i]
    if (!beat) return
    const t = this.playhead - this.beatAt
    const total = wordCount(beat.words)
    const said = Math.min(total, Math.floor(t / WORD_MS) + 1)
    const drawAt = i === 0 ? FIRST_DRAW_MS : Math.min(DRAW_MAX_MS, total * WORD_MS * DRAW_LEAD)

    for (let step = beat.steps[this.stepIdx]; step && t >= drawAt + step.at; step = beat.steps[this.stepIdx]) {
      this.apply(step.cmds)
      this.stepIdx++
      this.lastStepAt = this.playhead
    }

    const allSaid = said >= total
    const allDrawn = this.stepIdx >= beat.steps.length
    if (beat.end && allSaid && allDrawn && !this.finaleAsked && t >= total * WORD_MS + 250) {
      this.finaleAsked = true
      this.emit({ phase: 'ending', beat: i, said })
      void this.stage.finale(this.reel.seed).then(() => {
        this.playing = false
        this.emit({ phase: 'done', beat: i, said: total })
      })
      return
    }
    if (this.finaleAsked) return

    const drawing = this.stage.busy || !allDrawn
    this.emit({ phase: drawing ? 'drawing' : 'telling', beat: i, said })

    if (!allSaid || !allDrawn || this.stage.busy || this.playhead - this.lastStepAt < SETTLE_MS) return
    if (this.nextBeatAt === null) this.nextBeatAt = this.playhead + BEAT_PAUSE_MS
    if (this.playhead < this.nextBeatAt) return
    if (i + 1 < this.reel.beats.length) this.startBeat(i + 1)
    else {
      this.playing = false
      this.emit({ phase: 'done', beat: i, said: total })
    }
  }
}
