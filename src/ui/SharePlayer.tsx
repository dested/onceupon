import { useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, RotateCcw } from 'lucide-react'
import { z } from 'zod'
import { API_ORIGIN } from '~/backend/config'
import { CrayonAudio } from '~/engine/audio'
import { Scene } from '~/engine/scene'
import { Stage } from '~/engine/stage'
import { Director } from '~/llm/director'
import { isDialectId, makeDialect } from '~/llm/dialect'
import { Replayer } from '~/story/replay'
import { parseStoryRecord, type StoryRecord } from '~/story/storage'
import tutorialRecord from '~/tutorial/tutorial-record.json'
import { primeAudio, VoicePlayer } from '~/story/voice'
import { BRAND } from '../../packages/shared/src/brand'
import { IconButton, PaperCard, StickerButton } from './bits'
import './share-player.css'

const publicShareSchema = z.object({
  id: z.string(),
  title: z.string(),
  childName: z.string().nullable(),
  record: z.unknown(),
  hasVoice: z.boolean(),
  voiceUrl: z.string().nullable(),
  voiceMime: z.string().nullable(),
  coverUrl: z.string().nullable(),
  createdAt: z.string(),
  expiresAt: z.string(),
})

interface Ready {
  childName: string | null
  record: StoryRecord
  hasVoice: boolean
  voiceUrl: string | null
  voiceMime: string | null
  totalMs: number
}

/** Why the player has nothing to show: a share that's gone, or an admin replay it can't open. */
type Gone = 'gone' | 'signin' | 'nopicture' | 'error'
type LoadState = { k: 'loading' } | { k: 'gone'; why: Gone } | { k: 'ready'; data: Ready }

const GONE_TEXT: Record<Gone, string> = {
  gone: 'This story has gone back on the shelf',
  signin: 'Sign in to the admin first',
  nopicture: 'No picture for this story',
  error: "Couldn't open this story",
}

/** What the player shows: a public share, or (`admin:<sessionId>`) one story's picture for the admin. */
export type PlayerSource = { k: 'share'; id: string } | { k: 'admin'; sessionId: string }

export function parsePlayerParam(param: string): PlayerSource {
  return param.startsWith('admin:')
    ? { k: 'admin', sessionId: param.slice('admin:'.length) }
    : { k: 'share', id: param }
}

class LoadError extends Error {
  constructor(readonly why: Gone) {
    super(why)
  }
}

/** GET the PublicShare behind a source. The admin replay rides the admin's cookie and counts no views. */
async function fetchShare(source: PlayerSource): Promise<z.infer<typeof publicShareSchema>> {
  const res =
    source.k === 'admin'
      ? await fetch(`${API_ORIGIN}/api/admin/replay/${encodeURIComponent(source.sessionId)}`, {
          credentials: 'include',
        })
      : await fetch(`${API_ORIGIN}/api/share/${source.id}`)
  if (!res.ok) {
    if (source.k === 'admin' && res.status === 401) throw new LoadError('signin')
    if (source.k === 'admin' && res.status === 404) throw new LoadError('nopicture')
    throw new LoadError(source.k === 'admin' ? 'error' : 'gone')
  }
  return publicShareSchema.parse(await res.json())
}

function voiceTotalMs(record: StoryRecord): number {
  return record.voice ? record.voice.clips.reduce((m, c) => Math.max(m, c.t + c.ms), 0) : 0
}

/** Owns the stage/director/replayer for one record; replays it with the child's voice in step. */
function useRecordPlayer(record: StoryRecord | null, voice: VoicePlayer | null) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const engineRef = useRef<{ stage: Stage; director: Director } | null>(null)
  const replayerRef = useRef<Replayer | null>(null)
  // The crayon scratch and page flips, as in the app. Silent until a tap unlocks the playback context.
  const audioRef = useRef<CrayonAudio | null>(null)
  audioRef.current ??= new CrayonAudio()
  const audio = audioRef.current
  const [playing, setPlaying] = useState(false)
  const [caption, setCaption] = useState('')
  const [pos, setPos] = useState(0)
  const len = record?.events.length ?? 0

  const dialectId =
    record?.dialect && isDialectId(record.dialect) ? record.dialect : ('lines' as const)

  const newDirector = (stage: Stage): Director => {
    const scene = new Scene()
    stage.onPageSnapshot = () => undefined
    return new Director({
      scene,
      stage,
      dialect: makeDialect(dialectId, scene, { moderation: true }),
      getProvider: () => null,
      onEvent: () => undefined,
    })
  }

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !record) return
    const stage = new Stage(canvas, { seed: record.seed, audio })
    const director = newDirector(stage)
    stage.start()
    engineRef.current = { stage, director }
    const ro = new ResizeObserver(() => stage.resize())
    ro.observe(canvas)
    return () => {
      ro.disconnect()
      replayerRef.current?.stop()
      replayerRef.current = null
      stage.stop()
      voice?.dispose()
      engineRef.current = null
    }
    // A new record or voice rebuilds the whole player; newDirector and audio are stable enough for that.
  }, [record, voice])

  /**
   * Call synchronously inside the tap that starts or resumes playback: iOS Safari only lets sound start
   * from a tap. primeAudio unlocks the shared playback context (and asks for the playback audio
   * session so the silent switch can't mute it); start() hangs the crayon scratch on it.
   */
  const unlockSound = (): void => {
    primeAudio()
    void audio.start()
  }

  const makeReplayer = (eng: { stage: Stage; director: Director }): Replayer => {
    if (!record) throw new Error('no record')
    return new Replayer(
      record,
      eng.director,
      {
        onWords: (_final, chunk) => setCaption(chunk),
        onProgress: (i) => setPos(i),
        onEnd: (seed) => void eng.stage.finale(seed),
        onDone: () => setPlaying(false),
      },
      { voice }
    )
  }

  const play = (): void => {
    const eng = engineRef.current
    if (!eng || !record) return
    unlockSound()
    replayerRef.current?.stop()
    const r = makeReplayer(eng)
    replayerRef.current = r
    setPlaying(true)
    r.play()
  }

  const resume = (): void => {
    const eng = engineRef.current
    if (!eng || !record) return
    const r = replayerRef.current
    if (!r || r.position >= r.length) {
      again()
      return
    }
    unlockSound()
    setPlaying(true)
    r.play()
  }

  const pause = (): void => {
    replayerRef.current?.stop()
    setPlaying(false)
  }

  /** Wipe the page and replay from the very beginning (a fresh scene, like the shelf's "again"). */
  const again = (): void => {
    const eng = engineRef.current
    if (!eng || !record) return
    unlockSound()
    replayerRef.current?.stop()
    eng.director.stop()
    eng.stage.clear()
    const director = newDirector(eng.stage)
    engineRef.current = { stage: eng.stage, director }
    setCaption('')
    setPos(0)
    const r = makeReplayer({ stage: eng.stage, director })
    replayerRef.current = r
    setPlaying(true)
    r.play()
  }

  return { canvasRef, playing, caption, pos, len, play, resume, pause, again }
}

/**
 * `index.html?player=<id>`: the public story player behind every share link (phone-first).
 * `?player=admin:<sessionId>`: the admin's replay of one story's picture (no title, no install link).
 */
export function SharePlayer({ source }: { source: PlayerSource }) {
  const shareId = source.k === 'share' ? source.id : null
  const admin = source.k === 'admin'
  const sourceKey = source.k === 'share' ? source.id : `admin:${source.sessionId}`
  const [state, setState] = useState<LoadState>({ k: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [started, setStarted] = useState(false)

  useEffect(() => {
    let cancelled = false
    setState({ k: 'loading' })
    // The website's landing hero embeds the bundled tutorial story: no server round trip.
    if (shareId === 'tutorial') {
      const record = parseStoryRecord(tutorialRecord)
      setState(
        record
          ? {
              k: 'ready',
              data: { childName: null, record, hasVoice: false, voiceUrl: null, voiceMime: null, totalMs: 0 },
            }
          : { k: 'gone', why: 'gone' }
      )
      return
    }
    fetchShare(source)
      .then((share) => {
        if (cancelled) return
        const record = parseStoryRecord(share.record)
        if (!record) {
          setState({ k: 'gone', why: admin ? 'error' : 'gone' })
          return
        }
        setState({
          k: 'ready',
          data: {
            childName: share.childName,
            record,
            hasVoice: share.hasVoice,
            voiceUrl: share.voiceUrl,
            voiceMime: share.voiceMime,
            totalMs: voiceTotalMs(record),
          },
        })
      })
      .catch((e: unknown) => {
        if (!cancelled)
          setState({ k: 'gone', why: e instanceof LoadError ? e.why : admin ? 'error' : 'gone' })
      })
    return () => {
      cancelled = true
    }
    // sourceKey stands for source (a fresh object each render).
  }, [sourceKey, attempt])

  const ready = state.k === 'ready' ? state.data : null
  const record = ready?.record ?? null

  const voice = useMemo(() => {
    if (!ready || !ready.hasVoice || !ready.voiceUrl || !ready.voiceMime) return null
    // fromUrl fetches and decodes the whole file (Web Audio), so the route's lack of byte ranges
    // doesn't matter; Replayer.play() waits for it to be decoded.
    return VoicePlayer.fromUrl(API_ORIGIN + ready.voiceUrl, ready.voiceMime, ready.totalMs)
  }, [ready])

  const player = useRecordPlayer(record, voice)
  const atEnd = player.len > 0 && player.pos >= player.len

  const onFirstPlay = (): void => {
    setStarted(true)
    player.play()
  }

  const onInstall = (e: React.MouseEvent<HTMLAnchorElement>): void => {
    e.preventDefault()
    if (shareId !== null && shareId !== 'tutorial')
      void fetch(`${API_ORIGIN}/api/share/${shareId}/install`, { method: 'POST', keepalive: true })
    window.location.href = BRAND.appStoreUrl || BRAND.origin
  }

  if (state.k === 'loading')
    return (
      <div className="story-studio grid !grid-rows-1 place-items-center">
        <p className="animate-pulse font-scrawl text-2xl text-ink-soft">Opening the storybook…</p>
      </div>
    )

  if (state.k === 'gone')
    return (
      <div className="story-studio grid !grid-rows-1 place-items-center px-6">
        <PaperCard className="flex flex-col items-center gap-4 text-center">
          <span className="font-scrawl text-2xl text-ink" data-testid="share-gone">
            {GONE_TEXT[state.why]}
          </span>
          <div className="flex items-center gap-3">
            <StickerButton tone="paper" tilt={2} onClick={() => setAttempt((a) => a + 1)}>
              <RotateCcw size={18} strokeWidth={2.5} /> try again
            </StickerButton>
            {!admin && (
              <a
                href={BRAND.origin}
                className="inline-flex items-center rounded-2xl border-[3px] border-ink bg-crayon-yellow px-4 py-2 font-hand text-xl leading-none shadow-[3px_4px_0_0_rgba(59,47,47,0.35)]">
                {BRAND.name}
              </a>
            )}
          </div>
        </PaperCard>
      </div>
    )

  const title = ready?.childName ? `${ready.childName} made this story` : 'A story by a young storyteller'
  // The website draws its own storybook around the iframe: embed mode is just the paper and the controls.
  // The admin replay is always that (no title, no install link, nothing of the share page).
  const embed = admin || new URLSearchParams(window.location.search).get('embed') === '1'

  // Once the story has ended, a bare "The End" subtitle repeats the drawn finale title: drop it.
  const caption = started && !(atEnd && /^\s*the end[\s.!]*$/i.test(player.caption)) ? player.caption : ''

  const paper = (
    <div className="story-paper">
      <canvas ref={player.canvasRef} className="story-canvas" data-testid="share-stage" />

      {caption && (
        <div className="share-caption-over pointer-events-none absolute top-6 right-0 left-0 flex flex-col items-center gap-2 px-6">
          <p
            key={caption}
            className="max-w-2xl rounded-2xl bg-paper/90 px-5 py-2 text-center font-scrawl text-2xl leading-snug text-ink shadow-[3px_4px_0_0_rgba(59,47,47,0.25)]">
            {caption}
          </p>
        </div>
      )}

      {!started && (
        <div className="absolute inset-0 grid place-items-center">
          <StickerButton
            tone="yellow"
            tilt={-2}
            className="share-play"
            onClick={onFirstPlay}
            data-testid="share-play">
            <Play size={28} strokeWidth={3} fill="currentColor" /> Play
          </StickerButton>
        </div>
      )}

      {embed && started && (
        <div className="absolute right-4 bottom-4">
          {atEnd ? (
            <div className="share-again-over">
              <StickerButton tone="yellow" tilt={0} className="!text-lg" onClick={player.again}>
                <RotateCcw size={18} strokeWidth={3} /> Watch it again
              </StickerButton>
            </div>
          ) : (
            <IconButton
              label={player.playing ? 'Pause' : 'Play'}
              active={player.playing}
              onClick={() => (player.playing ? player.pause() : player.resume())}>
              {player.playing ? <Pause size={22} strokeWidth={3} /> : <Play size={22} strokeWidth={3} />}
            </IconButton>
          )}
        </div>
      )}
    </div>
  )

  if (embed)
    return (
      <div className="share-embed" data-testid="share-player-embed">
        {paper}
        {/* Shown only when the frame is taller than the picture (a portrait phone): share-player.css. */}
        <div className="share-under" aria-live="polite">
          {started && atEnd ? (
            <StickerButton tone="yellow" tilt={-1} onClick={player.again} data-testid="share-again">
              <RotateCcw size={22} strokeWidth={3} /> Watch it again
            </StickerButton>
          ) : caption ? (
            <p key={caption} className="share-under-caption">
              {caption}
            </p>
          ) : null}
        </div>
      </div>
    )

  return (
    <div className="story-studio" data-testid="share-player">
      <header className="studio-header !justify-center">
        <div className="share-player-title rounded-2xl bg-paper/90 px-5 py-2 text-center font-scrawl text-ink shadow-[3px_4px_0_0_rgba(59,47,47,0.25)]">
          {title}
        </div>
      </header>

      <main className="storybook" aria-label="Shared storybook">
        <div className="book-binding" aria-hidden="true">
          <span />
          <span />
          <span />
          <span />
          <span />
        </div>
        {paper}
      </main>

      <footer className="story-controls">
        <div className="flex w-full flex-wrap items-center justify-center gap-4">
          {atEnd ? (
            <StickerButton tone="yellow" tilt={0} onClick={player.again} data-testid="share-again">
              <RotateCcw size={22} strokeWidth={3} /> Watch it again
            </StickerButton>
          ) : (
            started && (
              <IconButton
                label={player.playing ? 'Pause' : 'Play'}
                active={player.playing}
                onClick={() => (player.playing ? player.pause() : player.resume())}>
                {player.playing ? (
                  <Pause size={22} strokeWidth={3} />
                ) : (
                  <Play size={22} strokeWidth={3} />
                )}
              </IconButton>
            )
          )}
          <a
            href={BRAND.appStoreUrl || BRAND.origin}
            onClick={onInstall}
            className="ml-auto font-hand text-lg text-ink-soft underline decoration-2 underline-offset-4"
            data-testid="share-install">
            {BRAND.madeWith}
          </a>
        </div>
      </footer>
    </div>
  )
}
