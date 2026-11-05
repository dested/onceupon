import { useEffect, useRef, type CSSProperties, type ReactNode } from 'react'

/**
 * Crayon marks the page draws on itself (underlines, a loop round the App Store badge, ticks, an
 * arrow, a squiggle between sections). Inline SVG strokes with a wax filter, drawn in by CSS
 * (`.crayon` in app.css) once they scroll into view. Without script, or with reduced motion, they are
 * simply there. The pictures themselves are the engine's (src/draw); these are only the margins.
 */

/** The wax filter every mark uses: wobbly edges and the paper's tooth showing through. Render once. */
export function CrayonDefs() {
  return (
    <svg aria-hidden width="0" height="0" style={{ position: 'absolute' }}>
      <defs>
        <filter id="wax" x="-10%" y="-30%" width="120%" height="160%">
          <feTurbulence type="fractalNoise" baseFrequency="0.7" numOctaves="2" seed="7" result="wobble" />
          <feDisplacementMap in="SourceGraphic" in2="wobble" scale="2.6" xChannelSelector="R" yChannelSelector="G" result="edge" />
          <feTurbulence type="fractalNoise" baseFrequency="1.9" numOctaves="1" seed="3" result="tooth" />
          <feColorMatrix in="tooth" type="matrix" values="0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -2.2 1.75" result="grain" />
          <feComposite in="edge" in2="grain" operator="in" />
        </filter>
      </defs>
    </svg>
  )
}

/** Sets `data-drawn` on the element the first time most of it is on screen. */
export function useDrawIn<T extends Element>(threshold = 0.6) {
  const ref = useRef<T | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        el.setAttribute('data-drawn', '')
        io.disconnect()
      },
      { threshold }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [threshold])
  return ref
}

interface MarkProps {
  className?: string
  color?: string
  /** Seconds before the stroke starts once in view. */
  delay?: number
  style?: CssVars
}

/** Inline style with CSS custom properties (`--delay`, `--dur`), typed. */
type CssVars = CSSProperties & Partial<Record<`--${string}`, string>>

function vars(delay: number, dur: number, style?: CssVars): CssVars {
  return { '--delay': `${delay}s`, '--dur': `${dur}s`, ...style }
}

/** A loose underline under a word; sits in the line's descender space. */
export function Underline({ className = '', color = 'var(--color-coral)', delay = 0.2, style }: MarkProps) {
  const ref = useDrawIn<SVGSVGElement>(0.9)
  return (
    <svg
      ref={ref}
      aria-hidden
      viewBox="0 0 200 24"
      preserveAspectRatio="none"
      className={`crayon ${className}`}
      style={vars(delay, 0.7, style)}>
      <path
        pathLength={1}
        d="M4 15 C 38 8, 74 17, 112 11 S 168 7, 196 12"
        stroke={color}
        strokeWidth={6}
      />
      <path
        pathLength={1}
        d="M22 19 C 60 14, 118 18, 172 14"
        stroke={color}
        strokeWidth={3.5}
        style={vars(delay + 0.55, 0.5)}
      />
    </svg>
  )
}

/** A loop scribbled round something (the App Store badge), overshooting where it closes. */
export function Loop({ className = '', color = 'var(--color-crayon-red)', delay = 0.4, style }: MarkProps) {
  const ref = useDrawIn<SVGSVGElement>(0.9)
  return (
    <svg
      ref={ref}
      aria-hidden
      viewBox="0 0 260 110"
      preserveAspectRatio="none"
      className={`crayon ${className}`}
      style={vars(delay, 1.1, style)}>
      <path
        pathLength={1}
        d="M40 22 C 90 4, 200 2, 238 26 C 262 44, 248 88, 160 98 C 80 106, 16 96, 8 66 C 2 38, 46 16, 118 10 C 160 7, 196 12, 214 20"
        stroke={color}
        strokeWidth={4}
      />
    </svg>
  )
}

/** A crayon tick. */
export function Tick({ className = '', color = 'var(--color-crayon-green)', delay = 0, style }: MarkProps) {
  return (
    <svg aria-hidden viewBox="0 0 36 32" className={`crayon ${className}`} style={vars(delay, 0.45, style)}>
      <path pathLength={1} d="M4 17 C 8 20, 11 24, 14 28 C 18 18, 24 9, 33 3" stroke={color} strokeWidth={5} />
    </svg>
  )
}

/** A hand-drawn arrow sweeping down and to the left, at whatever it sits beside. */
export function Arrow({ className = '', color = 'var(--color-purple)', delay = 0.9, style }: MarkProps) {
  return (
    <svg aria-hidden viewBox="0 0 70 44" className={`crayon ${className}`} style={vars(delay, 0.55, style)}>
      <path pathLength={1} d="M66 6 C 52 2, 30 6, 12 30" stroke={color} strokeWidth={3.2} />
      <path pathLength={1} d="M7 17 L 11 32 L 25 28" stroke={color} strokeWidth={3.2} style={vars(delay + 0.5, 0.25)} />
    </svg>
  )
}

/** A wavy crayon line across the page between two sections. */
export function Squiggle({ color = 'var(--color-ink-soft)', className = '' }: { color?: string; className?: string }) {
  const ref = useDrawIn<SVGSVGElement>(0.9)
  // A hand's wave: the bumps vary a little, from a fixed pattern (identical on server and client).
  const amp = [7, 9, 6, 10, 8, 7, 9, 6, 8, 10, 7, 9]
  let d = 'M4 16'
  amp.forEach((a, i) => {
    const x = 4 + (i + 1) * 49
    d += ` Q ${x - 24.5} ${i % 2 ? 16 + a : 16 - a}, ${x} 16`
  })
  return (
    <div className={`flex justify-center ${className}`}>
      <svg
        ref={ref}
        aria-hidden
        viewBox="0 0 600 32"
        className="crayon h-6 w-[min(560px,80%)]"
        style={vars(0, 1.4)}>
        <path pathLength={1} d={d} stroke={color} strokeWidth={3} />
      </svg>
    </div>
  )
}

/** A word with a crayon underline drawn under it. */
export function Underlined({ children, color, delay }: { children: ReactNode; color?: string; delay?: number }) {
  return (
    <span className="relative inline-block whitespace-nowrap">
      {children}
      <Underline
        color={color}
        delay={delay}
        className="pointer-events-none absolute -bottom-[0.12em] left-[-4%] h-[0.32em] w-[108%]"
      />
    </span>
  )
}
