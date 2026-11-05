import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Link } from 'react-router-dom'
import { Play as PlayIcon, RotateCcw } from 'lucide-react'
import { Arrow, Loop, Squiggle, Tick, Underlined, useDrawIn } from '~/components/crayon'
import { BookFrame, PhoneFrame, TapedFrame } from '~/components/frames'
import { StoryCanvas, StoryWords, useReel, warmUp, type ReelHandle } from '~/draw/story'
import type { ReelId } from '~/draw/reels'
import type { Phase } from '~/draw/player'
import { BRAND } from '../../../../packages/shared/src/brand'
import { PACKS, formatUsd } from '../../../../packages/shared/src/packs'
import { Head } from './seo'

/**
 * The home page draws itself: every picture is a real story drawn by the studio's engine (src/draw),
 * stroke by stroke as it scrolls into view, with the child's words under it. The text is plain
 * server-rendered HTML; the drawing is laid on top.
 */
export function HomePage() {
  return (
    <>
      <Head title="Tell a story, watch it draw" />
      <Hero />
      <Squiggle />
      <HowItWorks />
      <Squiggle />
      <Film />
      <Squiggle />
      <Grandma />
      <Squiggle />
      <Safe />
      <Squiggle />
      <Price />
      <Squiggle />
      <TheEnd />
    </>
  )
}

// The hero's story is on screen at first paint: fetch the engine and its commands while React hydrates.
if (typeof window !== 'undefined' && window.location.pathname === '/') warmUp('dragon')

const H2 = 'font-scrawl text-[clamp(30px,7.6vw,52px)] leading-[1.12] tracking-tight text-ink'

/** One of the page's drawn stories: its picture box and its player. */
function useStory(id: ReelId): ReelHandle & {
  root: RefObject<HTMLDivElement | null>
  canvas: RefObject<HTMLCanvasElement | null>
} {
  const root = useRef<HTMLDivElement | null>(null)
  const canvas = useRef<HTMLCanvasElement | null>(null)
  const handle = useReel(id, root, canvas)
  return { ...handle, root, canvas }
}

/** "Draw it again": shows once a story has finished. */
function Again({ phase, onClick, className = '' }: { phase: Phase; onClick: () => void; className?: string }) {
  if (phase !== 'done') return null
  return (
    <button
      type="button"
      onClick={onClick}
      className={`inline-flex items-center gap-2 rounded-2xl border-[3px] border-ink bg-crayon-yellow px-3.5 py-1.5 font-hand text-lg leading-none text-ink shadow-[3px_4px_0_0_rgba(59,47,47,0.35)] transition active:translate-y-[2px] active:shadow-[1px_2px_0_0_rgba(59,47,47,0.35)] ${className}`}
      style={{ transform: 'rotate(-3deg)' }}>
      <RotateCcw size={18} strokeWidth={2.75} />
      Draw it again
    </button>
  )
}

/** Apple's badge, with a crayon loop scribbled round it. */
function AppStoreBadge({ size = 'lg', loop = true }: { size?: 'md' | 'lg'; loop?: boolean }) {
  const h = size === 'lg' ? 'h-[56px] sm:h-[64px]' : 'h-[48px]'
  return (
    <span className="relative inline-block px-5 py-4">
      {loop ? <Loop className="pointer-events-none absolute inset-0 h-full w-full" /> : null}
      <a href={BRAND.appStoreUrl} target="_blank" rel="noreferrer" className="relative block">
        <img src="/app-store-badge-black.svg" alt="Download on the App Store" className={`${h} w-auto`} width={120} height={40} />
      </a>
    </span>
  )
}

/* ---------------------------------------------------------------- hero: the purple dragon */

function Hero() {
  const story = useStory('dragon')
  const cta = useDrawIn<HTMLDivElement>(0.5)
  // Phones: heading, picture, words, badge. Desktop: the heading across the top, then a picture-book
  // spread, the picture on the left page and the words with the badge on the right.
  return (
    <section className="pt-2 pb-8 sm:pt-4 lg:pt-10 lg:pb-14">
      <h1 className="font-scrawl text-[clamp(44px,12.4vw,96px)] leading-[1.04] tracking-tight text-ink lg:text-[80px] xl:text-[92px]">
        Tell a story, watch it <Underlined>draw</Underlined>
      </h1>
      <div className="mt-5 grid gap-x-14 gap-y-4 lg:mt-8 lg:grid-cols-[1.45fr_1fr] lg:items-center">
        <div ref={story.root} data-phase={story.state.phase} className="relative">
          <BookFrame>
            <StoryCanvas id="dragon" canvasRef={story.canvas} />
          </BookFrame>
          <Again phase={story.state.phase} onClick={story.replay} className="absolute -right-1 -bottom-4" />
        </div>
        <div>
          <StoryWords
            id="dragon"
            state={story.state}
            className="mt-1 font-hand text-[21px] leading-snug text-ink sm:text-2xl lg:mt-0 lg:text-[30px] lg:leading-[1.35]"
          />
          <div ref={cta} className="mt-6 flex items-center lg:mt-8">
            <div className="-ml-5 shrink-0">
              <AppStoreBadge />
            </div>
            <div className="-ml-1 flex flex-col items-start">
              <p className="ml-6 -rotate-6 font-scrawl text-[19px] leading-[1.05] text-purple sm:text-[22px]">
                First story
                <br />
                free
              </p>
              <Arrow className="mt-1 h-[34px] w-[54px]" />
            </div>
          </div>
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- how it works: the sleepy owl */

const STEPS: { title: string; body: string; phases: Phase[] }[] = [
  {
    title: 'Tell it out loud',
    body: 'Tap the microphone and start talking. No reading needed, and stories can be typed too.',
    phases: ['telling', 'waiting'],
  },
  {
    title: 'The crayon draws along',
    body: 'The owl, the moon, every star: each one appears on the page as the words come.',
    phases: ['drawing'],
  },
  {
    title: 'Say The End',
    body: 'The story is saved as a little book that plays back in your child’s own voice.',
    phases: ['ending', 'done'],
  },
]

function HowItWorks() {
  const story = useStory('owl')
  const live = story.state.phase !== 'waiting'
  return (
    <section className="py-10 sm:py-16">
      <h2 className={H2}>They talk, the crayon draws</h2>
      <div className="mt-8 grid gap-x-12 gap-y-8 lg:grid-cols-[7fr_5fr] lg:items-center">
        <div>
          <div ref={story.root} data-phase={story.state.phase} className="relative">
            <BookFrame>
              <StoryCanvas id="owl" canvasRef={story.canvas} />
            </BookFrame>
            <Again phase={story.state.phase} onClick={story.replay} className="absolute -right-1 -bottom-4" />
          </div>
          <StoryWords id="owl" state={story.state} className="mt-5 font-hand text-[21px] leading-snug text-ink sm:text-2xl" />
        </div>
        <ol className="flex flex-col gap-6">
          {STEPS.map((s, i) => {
            const on = live && s.phases.includes(story.state.phase)
            return (
              <li key={s.title} className="flex items-start gap-4">
                <span
                  className={`grid h-12 w-12 shrink-0 place-items-center rounded-full border-[3px] border-ink font-scrawl text-2xl leading-none text-ink shadow-[2px_3px_0_0_rgba(59,47,47,0.3)] transition-[background-color,transform] duration-300 ${on ? 'bg-crayon-yellow' : 'bg-paper'}`}
                  style={{ transform: `rotate(${on ? -8 : i % 2 ? 3 : -3}deg) scale(${on ? 1.1 : 1})` }}>
                  {i + 1}
                </span>
                <div>
                  <h3 className="font-scrawl text-[26px] leading-tight text-ink lg:text-[30px]">{s.title}</h3>
                  <p className="mt-1 font-hand text-xl leading-snug text-ink lg:text-[22px]">{s.body}</p>
                </div>
              </li>
            )
          })}
        </ol>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- the hero ad */

function Film() {
  const video = useRef<HTMLVideoElement | null>(null)
  // Native controls until hydration (so the film plays without script), then a crayon play button
  // until the first tap; the sound only ever starts from that tap.
  const [hydrated, setHydrated] = useState(false)
  const [started, setStarted] = useState(false)
  // The poster (150 KB) loads when the film is a screen away, not alongside the page's first bytes.
  const [near, setNear] = useState(false)
  useEffect(() => {
    setHydrated(true)
    const el = video.current
    if (!el) return
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return
        setNear(true)
        io.disconnect()
      },
      { rootMargin: '100% 0px 100% 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  const play = (): void => {
    setStarted(true)
    void video.current?.play()
  }
  return (
    <section className="py-10 sm:py-16">
      <h2 className={H2}>From once upon a time to The End</h2>
      <div className="relative mt-8" style={{ transform: 'rotate(-0.6deg)' }}>
        <video
          ref={video}
          className="block aspect-video w-full rounded-[22px] border-[3px] border-ink bg-table shadow-[6px_8px_0_0_rgba(59,47,47,0.25)]"
          src="/media/squiggletale-hero.mp4"
          poster={near ? '/media/squiggletale-hero.jpg' : undefined}
          controls={!hydrated || started}
          playsInline
          preload="none"
        />
        {hydrated && !started ? (
          <button
            type="button"
            onClick={play}
            aria-label="Play the film"
            className="group absolute inset-0 grid place-items-center rounded-[22px] bg-ink/10">
            <span className="grid h-20 w-20 -rotate-6 place-items-center rounded-full border-[3px] border-ink bg-crayon-yellow shadow-[4px_5px_0_0_rgba(59,47,47,0.4)] transition-transform group-hover:scale-105 group-active:translate-y-[2px] sm:h-24 sm:w-24">
              <PlayIcon size={34} fill="currentColor" strokeWidth={2.5} className="ml-1.5 text-ink" />
            </span>
          </button>
        ) : null}
        <span aria-hidden className="tape absolute -top-3 left-[8%] h-7 w-24 -rotate-6" />
        <span aria-hidden className="tape absolute -top-3 right-[8%] h-7 w-24 rotate-[4deg]" />
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- grandma: the little turtle */

function Grandma() {
  const story = useStory('turtle')
  return (
    <section className="grid items-center gap-x-12 gap-y-8 py-10 sm:py-16 md:grid-cols-2">
      <div>
        <h2 className={H2}>Send it to grandma</h2>
        <p className="mt-5 font-hand text-[22px] leading-snug text-ink">
          Make a link and send it to family. The story draws itself again in their browser, in your child’s
          own voice, with no app to install.
        </p>
        <p className="mt-4 font-hand text-[22px] leading-snug text-ink">The link stays live for 90 days.</p>
      </div>
      <div ref={story.root} data-phase={story.state.phase} className="relative" style={{ transform: 'rotate(2deg)' }}>
        <PhoneFrame
          picture={<StoryCanvas id="turtle" canvasRef={story.canvas} />}
          words={<StoryWords id="turtle" state={story.state} />}
        />
        <div className="mt-6 flex h-10 justify-center">
          <Again phase={story.state.phase} onClick={story.replay} />
        </div>
      </div>
    </section>
  )
}

/* ---------------------------------------------------------------- safety */

const SAFE: ReactNode[] = [
  'Speech turns into words on the iPhone or iPad itself',
  'The recording of your child’s voice stays on the device unless a grown-up shares a story with it',
  'Buying, links and settings sit behind a grown-up question',
  'No accounts and no ads',
  'The crayon skips anything that doesn’t belong in a picture book',
]

function Safe() {
  const list = useDrawIn<HTMLUListElement>(0.3)
  return (
    <section className="py-10 sm:py-16">
      <h2 className={H2}>Made for children, set up by grown-ups</h2>
      <ul ref={list} className="mt-8 grid gap-x-10 gap-y-5 md:grid-cols-2">
        {SAFE.map((line, i) => (
          <li key={i} className="flex items-start gap-3 font-hand text-[22px] leading-snug text-ink">
            <Tick className="mt-0.5 h-8 w-9 shrink-0" delay={0.15 + i * 0.25} />
            <span>{line}</span>
          </li>
        ))}
      </ul>
      <Link to="/privacy" className="mt-8 inline-block font-hand text-xl text-purple underline decoration-2 underline-offset-4">
        Read the privacy policy
      </Link>
    </section>
  )
}

/* ---------------------------------------------------------------- price */

const TAG_TILTS = [-3, 2, -1.5]

function Price() {
  return (
    <section className="py-10 sm:py-16">
      <h2 className={H2}>The first story is free</h2>
      <p className="mt-5 max-w-[36em] font-hand text-[22px] leading-snug text-ink">
        Every Saturday there’s a free 3-minute story. For more, a grown-up buys a pack of minutes that
        never expire. No subscription.
      </p>
      <ul className="mt-8 grid grid-cols-3 gap-3 sm:max-w-[640px] sm:gap-6">
        {PACKS.map((p, i) => (
          <li
            key={p.id}
            className={`flex flex-col items-center rounded-2xl border-[3px] border-ink px-2 py-4 text-center shadow-[3px_5px_0_0_rgba(59,47,47,0.3)] sm:py-6 ${p.featured ? 'bg-crayon-yellow' : 'bg-paper'}`}
            style={{ transform: `rotate(${TAG_TILTS[i] ?? 0}deg)` }}>
            <span className="font-scrawl text-[clamp(30px,8vw,46px)] leading-none text-ink">{p.minutes}</span>
            <span className="mt-1 font-hand text-lg leading-none text-ink">minutes</span>
            <span className="mt-3 font-scrawl text-[clamp(18px,4.6vw,26px)] leading-none text-purple">{formatUsd(p.priceCents)}</span>
          </li>
        ))}
      </ul>
      <Link to="/pricing" className="mt-8 inline-block font-hand text-xl text-purple underline decoration-2 underline-offset-4">
        See pricing
      </Link>
    </section>
  )
}

/* ---------------------------------------------------------------- the end: the blue whale */

function TheEnd() {
  const story = useStory('whale')
  return (
    <section className="grid items-center gap-x-12 gap-y-8 pt-10 pb-4 sm:pt-16 lg:grid-cols-[6fr_5fr]">
      <div>
        <div ref={story.root} data-phase={story.state.phase} className="relative px-2">
          <TapedFrame tilt={-1.5}>
            <StoryCanvas id="whale" canvasRef={story.canvas} />
          </TapedFrame>
          <Again phase={story.state.phase} onClick={story.replay} className="absolute right-2 -bottom-4" />
        </div>
        <StoryWords id="whale" state={story.state} className="mt-6 px-2 font-hand text-[21px] leading-snug text-ink sm:text-2xl" />
      </div>
      <div>
        <h2 className={H2}>Get Squiggletale for iPhone and iPad</h2>
        <div className="mt-4 -ml-5">
          <AppStoreBadge />
        </div>
      </div>
    </section>
  )
}
