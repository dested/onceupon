import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import type { PlayerState, ReelPlayer } from './player'
import { REEL_WORDS, loadReel, type ReelId } from './reels'
import { addPicture, wake, type Tickable } from './ticker'

/**
 * The website's drawn pictures: a canvas the real engine draws a story into when it scrolls into view,
 * and the child's words under it. Server-rendered as plain HTML (the words are real text); the engine
 * and the story's commands load lazily, a screen before the picture arrives.
 */

const START: PlayerState = { phase: 'waiting', beat: -1, said: 0 }

/** Share of the picture that must be on screen before the crayon starts. */
const PLAY_AT = 0.3

function reducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** The canvas text (bubbles, "The End") needs the hand fonts loaded first; never wait more than 1.5 s. */
let fontsReady: Promise<unknown> | null = null
function handFonts(): Promise<unknown> {
  fontsReady ??= Promise.race([
    Promise.all([document.fonts.load('20px "Gloria Hallelujah"'), document.fonts.load('20px "Patrick Hand"')]),
    new Promise((r) => setTimeout(r, 1500)),
  ])
  return fontsReady
}

/**
 * Start fetching the engine and a story while the page is still hydrating (the home page calls this
 * when its module loads in the browser, for the picture already on screen at first paint). The chunk
 * download then overlaps hydration instead of following it.
 */
export function warmUp(id: ReelId): void {
  if (typeof window === 'undefined') return
  void import('./player')
  void loadReel[id]()
}

export interface ReelHandle {
  state: PlayerState
  /** Draw it again from the first word. */
  replay: () => void
}

export function useReel(
  id: ReelId,
  root: RefObject<HTMLElement | null>,
  canvas: RefObject<HTMLCanvasElement | null>
): ReelHandle {
  const [state, setState] = useState<PlayerState>(START)
  const player = useRef<ReelPlayer | null>(null)

  useEffect(() => {
    const el = root.current
    const cv = canvas.current
    if (!el || !cv) return
    let disposed = false
    let seen = false
    let loading: Promise<void> | null = null

    const tick: Tickable = {
      visible: false,
      get fps() {
        return player.current?.fps ?? 0
      },
      frame(now) {
        player.current?.frame(now)
      },
    }
    const remove = addPicture(tick)

    const start = (): void => {
      const p = player.current
      if (!p || !seen || p.phase !== 'waiting') return
      if (reducedMotion()) p.finishNow()
      else p.play(performance.now())
      wake()
    }

    const load = (): Promise<void> => {
      loading ??= Promise.all([import('./player'), loadReel[id](), handFonts()]).then(([mod, reel]) => {
        if (disposed) return
        player.current = new mod.ReelPlayer(cv, reel, setState)
        // Reduced motion shows the finished picture whether or not it has been scrolled to.
        if (reducedMotion()) player.current.finishNow()
        start()
        wake()
      })
      return loading
    }

    // A screen ahead: fetch the engine and this story so the crayon is ready when the picture arrives.
    const ahead = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) void load()
      },
      { rootMargin: '120% 0px 120% 0px' }
    )
    // On screen: frames.
    const onScreen = new IntersectionObserver((entries) => {
      const e = entries[entries.length - 1]
      tick.visible = e?.isIntersecting ?? false
      if (tick.visible) wake()
    })
    // Mostly in view: tell the story (once; "Draw it again" replays).
    const inView = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        seen = true
        inView.disconnect()
        void load().then(start)
      },
      { threshold: PLAY_AT }
    )
    ahead.observe(el)
    onScreen.observe(el)
    inView.observe(el)

    let resizeQueued = 0
    const resized = new ResizeObserver(() => {
      cancelAnimationFrame(resizeQueued)
      resizeQueued = requestAnimationFrame(() => {
        player.current?.resize()
        wake()
      })
    })
    resized.observe(cv)

    return () => {
      disposed = true
      ahead.disconnect()
      onScreen.disconnect()
      inView.disconnect()
      resized.disconnect()
      cancelAnimationFrame(resizeQueued)
      remove()
      player.current = null
    }
  }, [id, root, canvas])

  const replay = useCallback(() => {
    const p = player.current
    if (!p) return
    if (reducedMotion()) p.finishNow()
    else p.play(performance.now())
    wake()
  }, [])

  return { state, replay }
}

/**
 * The canvas the engine draws on: fills its (16:10) box; decorative, the words carry the meaning.
 * Without script the finished picture shows instead (public/draw/<id>.jpg, rendered by the same engine).
 */
export function StoryCanvas({ id, canvasRef }: { id: ReelId; canvasRef: RefObject<HTMLCanvasElement | null> }) {
  return (
    <>
      <canvas ref={canvasRef} aria-hidden className="absolute inset-0 block h-full w-full" />
      <noscript>
        <img src={`/draw/${id}.jpg`} alt="" className="absolute inset-0 block h-full w-full object-cover" />
      </noscript>
    </>
  )
}

/**
 * The child's words, as the studio shows them: said words in ink, the words the crayon is drawing on a
 * yellow highlight, words not said yet faint. Server-rendered in full; without script (or with reduced
 * motion) it is simply the story's text.
 */
export function StoryWords({ id, state, className = '' }: { id: ReelId; state: PlayerState; className?: string }) {
  const beats = REEL_WORDS[id]
  return (
    <p className={`story-words ${className}`}>
      {beats.map((words, b) => {
        const list = words.split(/\s+/).filter(Boolean)
        return (
          <span key={b} className="story-beat" data-drawing={b === state.beat && state.phase === 'drawing' ? '' : undefined}>
            {list.map((w, i) => {
              const said = b < state.beat || (b === state.beat && i < state.said) || state.phase === 'done'
              return (
                <span key={i} className="story-word" data-said={said ? '' : undefined}>
                  {w}
                  {i < list.length - 1 || b < beats.length - 1 ? ' ' : ''}
                </span>
              )
            })}
          </span>
        )
      })}
    </p>
  )
}
