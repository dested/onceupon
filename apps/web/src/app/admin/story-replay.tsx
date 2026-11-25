// Picture replay for one story session: the studio's share player in admin mode
// (`/app/?player=admin:<sessionId>&embed=1`), which reads GET /api/admin/replay/:sessionId with the
// admin's cookie. The replay carries the drawing only: no words, no voice.

import { useEffect, useState } from 'react'
import { PaperCard, StickerButton } from '~/components/paper'

export function replayUrl(sessionId: string): string {
  return `/app/?player=${encodeURIComponent(`admin:${sessionId}`)}&embed=1`
}

export function ReplayButton({ sessionId, disabled }: { sessionId: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <StickerButton
        tone="green"
        tilt={-1}
        disabled={disabled}
        onClick={() => setOpen(true)}>
        Replay
      </StickerButton>
      {open && <ReplayModal sessionId={sessionId} onClose={() => setOpen(false)} />}
    </>
  )
}

export function ReplayModal({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      window.removeEventListener('keydown', onKey)
      document.body.style.overflow = overflow
    }
  }, [onClose])

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Story replay"
      className="fixed inset-0 z-50 grid place-items-center overflow-y-auto bg-ink/45 p-4"
      onClick={onClose}>
      <PaperCard className="w-full max-w-[1000px] p-4!" tilt={0}>
        <div onClick={(e) => e.stopPropagation()}>
          <div className="mb-3 flex items-center justify-between gap-3">
            <h2 className="font-scrawl text-2xl leading-none text-ink">Replay</h2>
            <div className="flex items-center gap-2">
              <a
                href={replayUrl(sessionId)}
                target="_blank"
                rel="noreferrer"
                className="font-hand text-lg text-ink-soft underline underline-offset-2 hover:text-ink">
                Open in a tab
              </a>
              <StickerButton tone="paper" tilt={1} onClick={onClose}>
                Close
              </StickerButton>
            </div>
          </div>
          <div className="aspect-[16/10] w-full overflow-hidden rounded-2xl border-[3px] border-ink bg-paper-deep">
            <iframe
              title="Story replay"
              src={replayUrl(sessionId)}
              className="h-full w-full border-0"
              allow="autoplay"
            />
          </div>
        </div>
      </PaperCard>
    </div>
  )
}
