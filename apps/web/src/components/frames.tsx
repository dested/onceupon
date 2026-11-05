import type { ReactNode } from 'react'
import { BRAND } from '../../../../packages/shared/src/brand'

/**
 * What a drawn picture sits in: the studio's storybook (coral cover, stitched spine, cream page),
 * grandma's phone showing the share page, or a page taped to the table. Each gives its child a
 * 16:10 paper box (the engine's world is 160x100) positioned for an absolutely placed canvas.
 */

const PAPER = 'relative min-w-0 flex-1 overflow-hidden bg-paper aspect-[16/10]'

/** The studio's storybook (values from root src/styles/app.css `.storybook`, same as StudioFrame). */
export function BookFrame({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={`relative flex rounded-[17px_23px_23px_17px] border-2 border-[#876351] bg-coral p-[6px_6px_8px_0] shadow-[2px_5px_0_#c4b59e,3px_9px_0_#d9ccba] sm:p-[8px_8px_10px_0] ${className}`}>
      <div
        aria-hidden
        className="flex w-[22px] flex-[0_0_22px] flex-col items-center justify-around py-4 sm:w-[30px] sm:flex-[0_0_30px] sm:py-6"
        style={{ backgroundImage: 'repeating-linear-gradient(0deg, transparent 0 3px, #995c4312 3px 4px)' }}>
        {[0, 1, 2, 3, 4].map((i) => (
          <span
            key={i}
            className="h-5 w-2.5 -rotate-[7deg] rounded-[50%] border-x-2 border-l-[#f9dbbf] border-r-[#a66c55] sm:h-7 sm:w-3"
          />
        ))}
      </div>
      <div className={`${PAPER} rounded-[6px_14px_13px_5px] border border-[#cbbb9f] shadow-[inset_8px_0_10px_#694d2c0b]`}>
        {children}
      </div>
    </div>
  )
}

/** Grandma's phone (blue, as in the hero ad) open on a share link: the picture and the words under it. */
export function PhoneFrame({ picture, words, className = '' }: { picture: ReactNode; words: ReactNode; className?: string }) {
  return (
    <div
      className={`relative mx-auto w-[min(300px,82vw)] rounded-[44px] border-[3px] border-ink bg-[#a9c6e8] p-[10px] shadow-[6px_8px_0_0_rgba(59,47,47,0.28)] ${className}`}>
      <div className="relative flex aspect-[9/18.5] flex-col overflow-hidden rounded-[34px] border-2 border-ink/70 bg-paper">
        <div aria-hidden className="mx-auto mt-2.5 h-[22px] w-[34%] rounded-full bg-ink" />
        <div className="flex items-center justify-between px-4 pt-3 pb-1">
          <span aria-hidden className="font-scrawl text-[15px] leading-none text-ink">
            {BRAND.name.toLowerCase()}
            <span className="text-coral align-super text-[9px]">✦</span>
          </span>
          <span aria-hidden className="rounded-lg border-2 border-ink px-1.5 py-0.5 font-hand text-[11px] leading-none text-ink">
            Menu
          </span>
        </div>
        <p className="px-4 pt-3 text-center font-scrawl text-[17px] leading-tight text-ink">A story by a young storyteller</p>
        <div className="mx-3 mt-3 overflow-hidden rounded-xl border-2 border-ink/80">
          <div className={PAPER}>{picture}</div>
        </div>
        <div className="px-4 pt-3 font-hand text-[15px] leading-snug text-ink">{words}</div>
        <div aria-hidden className="mt-auto flex flex-col items-center gap-2 px-4 pb-6 text-center">
          <span className="font-hand text-[13px] text-ink">Made with {BRAND.name}. Your kid’s turn:</span>
          <span className="-rotate-2 rounded-xl border-2 border-ink bg-crayon-yellow px-3 py-1.5 font-hand text-[13px] leading-none text-ink shadow-[2px_3px_0_0_rgba(59,47,47,0.35)]">
            Get it on the App Store
          </span>
        </div>
      </div>
    </div>
  )
}

/** A page taped to the table, slightly turned. */
export function TapedFrame({ children, tilt = -1.5, className = '' }: { children: ReactNode; tilt?: number; className?: string }) {
  return (
    <div className={`relative ${className}`} style={{ transform: `rotate(${tilt}deg)` }}>
      <div className="rounded-[6px] bg-[#fffdf7] p-2.5 shadow-[0_1px_0_#d9ccba,4px_8px_0_rgba(59,47,47,0.16)] sm:p-3.5">
        <div className={`${PAPER} rounded-[3px]`}>{children}</div>
      </div>
      <span aria-hidden className="tape absolute -top-3 left-[12%] h-7 w-24 -rotate-6" />
      <span aria-hidden className="tape absolute -top-3 right-[10%] h-7 w-20 rotate-[5deg]" />
    </div>
  )
}
