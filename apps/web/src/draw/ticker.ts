/**
 * One requestAnimationFrame loop for every picture on the page. A picture off screen gets no frames
 * at all; one that is only living (idle motion, blinks) gets about 30 fps; one being drawn gets every
 * frame. With nothing on screen the loop stops.
 */
export interface Tickable {
  /** On screen (or nearly). */
  visible: boolean
  /** Frames per second wanted right now; 0 = none until something changes. */
  readonly fps: number
  frame(now: number): void
}

const pictures = new Set<Tickable>()
const lastFrame = new WeakMap<Tickable, number>()
let raf = 0

function loop(now: number): void {
  raf = 0
  let any = false
  for (const p of pictures) {
    if (!p.visible) continue
    const fps = p.fps
    if (fps <= 0) continue
    any = true
    const last = lastFrame.get(p) ?? 0
    // A little slack so a 60 Hz screen's 33.3 ms rhythm still lands on every other frame at 30 fps.
    if (fps < 60 && now - last < 1000 / fps - 4) continue
    lastFrame.set(p, now)
    p.frame(now)
  }
  if (any) raf = requestAnimationFrame(loop)
}

/** Start (or keep) the loop: call after a picture comes on screen or wants frames again (resize, play). */
export function wake(): void {
  if (!raf) raf = requestAnimationFrame(loop)
}

export function addPicture(p: Tickable): () => void {
  pictures.add(p)
  wake()
  return () => {
    pictures.delete(p)
  }
}
