import type { Command } from '../../../../src/engine/types'

/**
 * A story the website draws: what the crayon drew for each thing the child said, as the engine's own
 * Commands (src/engine/types.ts). Built from real story records by `bun scripts/site-reels.ts`
 * (reels/*.ts are generated), so a change to the engine's command types turns this tsc red.
 */
export interface ReelStep {
  /** Ms after the beat starts drawing. */
  at: number
  cmds: Command[]
}

export interface ReelBeat {
  /** What the child said. */
  words: string
  steps: ReelStep[]
  /** The child said "The End" here: the finale follows the words. */
  end: boolean
}

export interface Reel {
  id: string
  title: string
  seed: number
  beats: ReelBeat[]
}
