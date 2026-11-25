import { CrayonAudio } from '~/engine/audio'
import { BG_ID, Scene } from '~/engine/scene'
import { Stage } from '~/engine/stage'
import { Director, type DirectorEvent } from '~/llm/director'
import { makeHostedProvider, makeProvider, type LlmProvider } from '~/llm/providers'
import {
  CHROME_TRACKER,
  createRecognizer,
  DEEPGRAM_TRACKER,
  LIVE_TRACKER,
  PHRASE_TRACKER,
  speechSupported,
  TranscriptTracker,
  type Recognizer,
  type RecognizerHandlers,
  type SttTraceKind,
  type TrackerOptions,
} from '~/speech/recognition'
import { trackerOptionsFor, VOICE_HOLD_MS, VOICE_LEVEL } from '~/speech/beat-rules'
import { buildDebugReport } from './debug-report'
import { appStore, resolveStt, type Settings, type SttKind } from './store'
import { createOpenAiRealtimeRecognizer, isLiveModel } from '~/speech/openai-realtime'
import { createDeepgramRecognizer } from '~/speech/deepgram'
import { appleEars, appleErrorCode, createAppleRecognizer, type AppleEngine, type AppleRecognizer } from '~/speech/apple'
import { currentMicStream, warmMic } from '~/speech/pcm-mic'
import {
  getStory,
  listStories,
  newStoryId,
  putVoiceClip,
  saveStory,
  titleFromWords,
  type StoryEvent,
  type StoryRecord,
} from './storage'
import { Replayer } from './replay'
import { exposeDebugHandle, type DebugHandle } from '~/debug-handle'
import { isDialectId, makeDialect } from '~/llm/dialect'
import { cleanText, setModeration } from './clean'
import { splitTheEnd } from './the-end'
import { APP_SHELL, HOSTED } from '~/backend/config'
import { ApiError } from '~/backend/api'
import { track } from '~/backend/track'
import { consentRequired } from '~/backend/consent'
import { openPaywall } from '~/ui/hosted'
import { StoryMeter, type MeterHandlers } from '~/backend/meter'
import { primeAudio, VoicePlayer, VoiceRecorder } from '~/story/voice'
import { playCoachLine } from '~/tutorial/coach'
import { SLEEPY_AT_SEC } from '../../packages/shared/src/packs'
import type { EarsToken, EarsVendor, EndReason, SessionStart } from '../../packages/shared/src/api'

let lineCounter = 0
/** The last mic permission result sent this launch: `mic_permission` goes out when it changes. */
let micPermissionSent: 'granted' | 'denied' | null = null
function micPermission(result: 'granted' | 'denied'): void {
  if (micPermissionSent === result) return
  micPermissionSent = result
  track('mic_permission', { result })
}
/** An ears error as our own short code (never a vendor's free text). */
function earsCode(kind: SttKind | null, err: string): string {
  if (kind === 'apple') return appleErrorCode(err) ?? 'failed'
  if (/not-allowed|permission|NotAllowed/i.test(err)) return 'not-allowed'
  return /^[a-z][a-z-]{0,31}$/.test(err) ? err : 'failed'
}
let traceCounter = 0

/*
 * Ears trouble shows once, in the dock (never as a centre toast): `micProblem` for "can't hear you yet"
 * (+ Open Settings), `earsNote` for a line under the mic title. The 15 s first-use model download is
 * just the dock's "Getting ready…".
 */
/** On-device ears stopped and the quiet restart did not bring them back: the dock's own hint says it. */
const KEEP_GOING_NOTE = ''
/** Minutes are talking time: after this much quiet the meter stops counting until the child is heard again. */
const METER_QUIET_MS = 8_000
const TRY_AGAIN_NOTE = 'Try again in a moment.'
/** A beat whose drawing failed for good (after the relay's one retry). */
const SLIPPED_NOTE = 'Oops, the crayon slipped. Say that part again?'
const GIVE_UP_AFTER_MS = 60_000
/** Words heard from the coach's own clip (it plays through the speaker into the mic) are dropped until this long after it ends. */
const COACH_ECHO_MS = 500

/** Stands in for words the model skipped, so a replay is honest about the gap. */
export const SKIPPED_MARK = '(the crayon skipped a part)'

/**
 * The canvas's VoiceOver label after a beat: the page and the things on it, by the names the model
 * gave them ("Page 2, flying a kite: girl, kite, tree"). Generated ids ("c1", "thing2") are left out.
 */
function sceneLabel(scene: Scene): string {
  const names = new Set<string>()
  for (const o of scene.objects.values()) {
    if (o.id === BG_ID) continue
    const name = o.id
      .replace(/[\d_-]+/g, ' ')
      .trim()
      .toLowerCase()
    if (name.length >= 3 && name !== 'thing') names.add(name)
  }
  const page = scene.pages[scene.pages.length - 1]
  if (!page) return ''
  const where = page.title ? `Page ${page.index}, ${page.title}` : `Page ${page.index}`
  return names.size ? `${where}: ${[...names].join(', ')}` : where
}

function pushDirectorEvent(e: DirectorEvent): void {
  switch (e.k) {
    case 'status':
      appStore.set({ status: e.status, drawingWords: e.drawing, queuedWords: e.queued })
      break
    case 'line':
      appStore.set((s) => ({
        lines: [
          ...s.lines.slice(-199),
          { id: ++lineCounter, t: performance.now(), line: e.line, ok: e.ok, error: e.error },
        ],
      }))
      break
    case 'call':
      appStore.set((s) => {
        const others = s.calls.filter((c) => c.id !== e.stat.id)
        const st = e.stat
        // The completion event is the one with doneMs set; count spend once, there.
        // A restarted call (aborted early, no usage) is not a call worth counting.
        const spend =
          st.doneMs === null || (st.error !== null && st.usage === null)
            ? s.spend
            : {
                calls: s.spend.calls + 1,
                unpriced: s.spend.unpriced + (st.costUsd === null ? 1 : 0),
                input: s.spend.input + (st.usage?.input ?? 0) + (st.usage?.cacheWrite ?? 0),
                cached: s.spend.cached + (st.usage?.cacheRead ?? 0),
                output: s.spend.output + (st.usage?.output ?? 0),
                usd: s.spend.usd + (st.costUsd ?? 0),
                firstTokenTotalMs: s.spend.firstTokenTotalMs + (st.firstTokenMs ?? 0),
                firstTokenSamples: s.spend.firstTokenSamples + (st.firstTokenMs === null ? 0 : 1),
                audioMs: s.spend.audioMs,
              }
        return { calls: [...others.slice(-19), st], spend }
      })
      break
    case 'warn':
      appStore.set((s) => ({ warnings: [...s.warnings.slice(-9), e.message] }))
      break
    case 'restart':
      // words = the combined text being re-sent; empty = that re-sent call finished.
      appStore.set({ note: e.words ? 'hold on... drawing all of that' : '' })
      break
  }
}

/** The meter of the live session, read lazily by the relay provider so it always has the session id. */
let activeMeter: StoryMeter | null = null
const relayProvider = makeHostedProvider(() => activeMeter?.sessionId ?? null)

function currentProvider(): LlmProvider | null {
  if (HOSTED) return relayProvider
  const { settings } = appStore.get()
  return makeProvider(settings.provider, settings.model, settings.keys)
}

/** The on-device recognizers speak en-US for now (the app ships in English). */
const EARS_LOCALE = 'en-US'
/** After a failed on-device engine is let go, wait this long for the shell to finish with it before the next one starts. */
const ENGINE_SWITCH_MS = 300

/**
 * SpeechAnalyzer finalizes a segment at each pause and streams the tail like the live cloud models;
 * SFSpeechRecognizer rewrites one growing segment the way Chrome does, and so does Whistle's live
 * tail (the whole utterance is decoded again every ~0.4 s until a pause commits it).
 */
function appleTrackerOptions(engine: AppleEngine): TrackerOptions {
  return engine === 'analyzer' ? DEEPGRAM_TRACKER : CHROME_TRACKER
}

/**
 * The story's last server reading as the device balance, when it is the fresher of the two (the chip
 * shows balanceSec once a new story clears remainingSec; without this it went back to the boot value).
 */
function carriedBalance(s: { remainingSec: number | null; remainingAt: number; balanceAt: number }): {
  balanceSec?: number
  balanceAt?: number
} {
  return s.remainingSec !== null && s.remainingAt >= s.balanceAt ? { balanceSec: s.remainingSec, balanceAt: s.remainingAt } : {}
}

/** Tracker rules for the ears the relay handed us (hosted mode; the vendor is not in settings). */
function hostedTrackerOptions(ears: EarsToken | null): TrackerOptions {
  if (!ears) return CHROME_TRACKER
  if (ears.vendor === 'openai') return isLiveModel(ears.model) ? LIVE_TRACKER : PHRASE_TRACKER
  return DEEPGRAM_TRACKER
}

/** A live storytelling session bound to one canvas: mic in, crayon out, story log saved as it goes. */
export class LiveSession {
  readonly scene = new Scene()
  readonly stage: Stage
  readonly director: Director
  readonly audio = new CrayonAudio()
  private recognizer: Recognizer | null = null
  /** The on-device (shell) recognizer when that is the one listening; it also records the voice clip. */
  private appleRec: AppleRecognizer | null = null
  /** On-device ears already restarted once this listening span (after an interruption or engine error). */
  private appleRetried = false
  /** That restart is under way: late errors from the old span are ignored. */
  private appleRestarting = false
  /** The engine the on-device ears run (the shell's pick, or the next one after a failed start). */
  private appleEngine: AppleEngine | null = null
  /** Every engine the shell offered for this story, in its order. */
  private appleEngines: AppleEngine[] = []
  /** On-device engines that failed to start or broke this story; the next tap skips them. */
  private readonly failedAppleEngines = new Set<AppleEngine>()
  /** The 15 s "learning to listen" note and the 60 s give-up, while on-device ears are not ready yet. */
  private readyTimers: number[] = []
  /** Bumped by every tap and every stop, so a start still awaiting the shell or server can tell it was cancelled. */
  private startToken = 0
  /** The start in flight (one at a time: a second tap while it runs does not start twice). */
  private starting: Promise<void> | null = null
  /** Recognizer results are the coach's own voice until then (performance.now ms). */
  private coachMuteUntil = 0
  /** The current recognizer reported ready since the last mic tap. */
  private earsReady = false
  /** Cloud ears that died before ever listening this story (no credits, bad key, blocked socket). */
  private readonly failedEars = new Set<SttKind>()
  private lastEarsError = ''
  /** Bumped per recognizer built, so a dead recognizer's late callbacks are ignored. */
  private earsGen = 0
  private tracker: TranscriptTracker
  private tickTimer = 0
  /** Last time the mic level read as a voice (streaming recognizers only; Chrome reports no level). */
  private lastLoudAt = 0
  private saveTimer = 0
  private noteTimer = 0
  private listenT0 = 0
  private wantListening = false
  private story: StoryRecord
  private t0 = performance.now()
  private covers: string[] = []
  /** The child said "The End": stop taking words, play the finale, show the closing card. */
  private ended = false
  private directorIdle = true
  private pendingFinale = false
  /** Hosted metering (null in bring-your-own-key builds). */
  private readonly meter: StoryMeter | null
  private readonly voice = new VoiceRecorder()
  private voiceClipIndex = 0
  /** When words last arrived; drives the silence nudge and auto-end. */
  private lastWordsAt = performance.now()
  /** When the interim transcript last changed (the child is mid-sentence); keeps the meter counting. */
  private lastHeardAt = 0
  /** When the child's words last arrived (not reset when the ears come up): the meter counts from here, not from the mic tap. */
  private lastSpokeAt = 0
  private lastInterim = ''
  private nudged = false
  private endReason: EndReason = 'the-end'

  constructor(canvas: HTMLCanvasElement) {
    const seed = Math.floor(Math.random() * 1e9)
    // Hosted mode may override the drawing language via server config; else the local setting.
    const dialect = appStore.get().config?.dialect ?? appStore.get().settings.dialect
    setModeration(appStore.get().settings.moderation)
    this.story = {
      id: newStoryId(),
      title: '',
      createdAt: Date.now(),
      updatedAt: Date.now(),
      seed,
      cover: null,
      dialect,
      events: [],
    }
    this.stage = new Stage(canvas, { seed, audio: this.audio })
    this.stage.onPageSnapshot = (thumb, pageIndex) => {
      const title = this.scene.pages[pageIndex - 1]?.title ?? ''
      appStore.set((s) => ({ pages: [...s.pages, { index: pageIndex, title, thumb }] }))
      this.covers.push(thumb)
      track('page_turn', { page: pageIndex + 1 })
    }
    this.director = new Director({
      scene: this.scene,
      stage: this.stage,
      dialect: makeDialect(dialect, this.scene, { moderation: appStore.get().settings.moderation }),
      getProvider: currentProvider,
      canRetry: (err) => err instanceof ApiError && err.code === 'upstream',
      onEvent: (e) => {
        pushDirectorEvent(e)
        if (e.k === 'call') this.lastCallMs = e.stat.doneMs
        if (e.k === 'failed') this.drawFailed(e.error)
        if (e.k === 'status') {
          this.directorIdle = e.status === 'idle'
          if (e.status === 'idle') appStore.set({ sceneLabel: sceneLabel(this.scene) })
          if (this.pendingFinale && this.directorIdle) this.playFinale()
        }
        if (e.k === 'line' && e.ok && e.line !== 'skip') {
          this.record({ k: 'cmd', t: this.now(), line: e.line })
          if (!appStore.get().drawn) appStore.set({ drawn: true })
        }
        if (e.k === 'skip') this.skip(e.words)
      },
    })
    this.tracker = new TranscriptTracker(
      {
        // The coach line plays through the speaker into the open mic: those words are not the child's.
        emit: (words) => {
          if (!this.coachMuted()) this.feed(words)
        },
        correct: (released, actual) => this.correct(released, actual),
      },
      CHROME_TRACKER
    )
    this.meter = HOSTED ? new StoryMeter(this.story.id, this.meterHandlers()) : null
    activeMeter = this.meter
    appStore.set({
      // Hosted ears come from the server (cloud) or the shell (on-device), never only Web Speech.
      micSupported: HOSTED || speechSupported() || resolveStt(appStore.get().settings) !== 'browser',
      status: 'idle',
      ending: false,
      ended: false,
      transcriptFinal: '',
      transcriptInterim: '',
      pages: [],
      warnings: [],
      endReason: null,
      remainingSec: null,
      // The chip falls back to balanceSec once remainingSec clears: carry the story's last reading over.
      ...carriedBalance(appStore.get()),
      sleepy: false,
      sceneLabel: '',
      drawn: false,
    })
    this.stage.start()
    this.audio.setEnabled(appStore.get().settings.sound)
    const handle: DebugHandle = {
      scene: this.scene,
      stage: this.stage,
      director: this.director,
      story: () => this.story,
      t0: this.t0,
      listenT0: () => this.listenT0,
      report: () => buildDebugReport(appStore.get(), handle),
    }
    exposeDebugHandle(handle)
    if (resolveStt(appStore.get().settings) !== 'browser')
      void warmMic(appStore.get().settings.micDeviceId)
  }

  private now(): number {
    return Math.round(performance.now() - this.t0)
  }

  private record(ev: StoryEvent): void {
    this.story.events.push(ev)
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => this.save(), 1500)
  }

  /**
   * The model said the latest words are not for a picture book. Pull them out of the saved story
   * and the transcript, leave a marker so a replay shows a part was skipped, and say so on screen.
   */
  private skip(words: string): void {
    const events = this.story.events
    let i = events.length - 1
    let joined = ''
    const drop: number[] = []
    while (i >= 0 && joined.length < words.length) {
      const ev = events[i]
      if (ev?.k === 'words') {
        joined = joined ? `${ev.text} ${joined}` : ev.text
        drop.push(i)
      }
      i--
    }
    if (joined !== words) return
    for (const idx of drop) events.splice(idx, 1)
    this.record({ k: 'words', t: this.now(), text: SKIPPED_MARK })
    appStore.set({
      transcriptFinal: this.transcriptFromEvents(),
      note: 'the crayon skipped that part',
    })
    clearTimeout(this.noteTimer)
    this.noteTimer = window.setTimeout(() => appStore.set({ note: '' }), 4000)
  }

  /** The running transcript as saved: every `words` event's text, in order. */
  private transcriptFromEvents(): string {
    return this.story.events
      .filter((e) => e.k === 'words')
      .map((e) => (e.k === 'words' ? e.text : ''))
      .join(' ')
  }

  /**
   * A final disagreed with interim words already drawn (Deepgram rewrote them). The model already
   * drew from the old words, which is fine; fix the record and transcript so the replay is honest.
   * Walk the `words` events backwards until their joined text ends with `released`, then swap that
   * trailing text for `actual`, collapsing the span into one event at the earliest time.
   */
  private correct(released: string, actual: string): void {
    const target = cleanText(released)
    const replacement = cleanText(actual)
    const normWords = (s: string): string[] =>
      s
        .toLowerCase()
        .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean)
    const tgt = normWords(target)
    if (tgt.length === 0) return
    const events = this.story.events
    const spanIdx: number[] = []
    let acc: string[] = []
    let found = false
    for (let i = events.length - 1; i >= 0; i--) {
      const ev = events[i]
      if (!ev || ev.k !== 'words' || ev.text === SKIPPED_MARK) continue
      spanIdx.unshift(i)
      acc = [...normWords(ev.text), ...acc]
      if (acc.length >= tgt.length && tgt.every((w, j) => acc[acc.length - tgt.length + j] === w)) {
        found = true
        break
      }
    }
    if (!found) return
    const rawWords: string[] = []
    for (const idx of spanIdx) {
      const ev = events[idx]
      if (ev && ev.k === 'words') rawWords.push(...ev.text.split(/\s+/).filter(Boolean))
    }
    const keep = rawWords.slice(0, Math.max(0, rawWords.length - tgt.length))
    const replWords = replacement.split(/\s+/).filter(Boolean)
    const newText = [...keep, ...replWords].join(' ').trim()
    const earliest = spanIdx[0]
    if (earliest === undefined) return
    for (let k = spanIdx.length - 1; k >= 1; k--) {
      const idx = spanIdx[k]
      if (idx !== undefined) events.splice(idx, 1)
    }
    const e = events[earliest]
    if (e && e.k === 'words') {
      if (newText) e.text = newText
      else events.splice(earliest, 1)
    }
    appStore.set({ transcriptFinal: this.transcriptFromEvents() })
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => this.save(), 1500)
  }

  private feed(raw: string): void {
    if (this.ended) return
    const { before, ended } = splitTheEnd(cleanText(raw))
    if (before) {
      this.lastWordsAt = performance.now()
      this.lastSpokeAt = this.lastWordsAt
      this.record({ k: 'words', t: this.now(), text: before })
      appStore.set((s) => ({
        transcriptFinal: s.transcriptFinal ? `${s.transcriptFinal} ${before}` : before,
      }))
      this.director.feed(before)
    }
    if (ended) this.endStory('the-end')
  }

  private meterHandlers(): MeterHandlers {
    return {
      onRemaining: (sec) => {
        const wasSleepy = appStore.get().sleepy
        const sleepy = sec <= SLEEPY_AT_SEC
        appStore.set({ remainingSec: sec, remainingAt: Date.now(), sleepy })
        if (sleepy && !wasSleepy) this.showNote('the crayon is getting sleepy…', 5000)
      },
      onExhausted: () => this.endStory('sleepy'),
      onError: (code, message) => {
        appStore.set((s) => ({ warnings: [...s.warnings.slice(-9), `meter: ${message} (${code})`] }))
        if (code === 'consent_required') this.consentLost()
      },
    }
  }

  private showNote(text: string, ms: number): void {
    appStore.set({ note: text })
    clearTimeout(this.noteTimer)
    this.noteTimer = window.setTimeout(() => appStore.set({ note: '' }), ms)
  }

  /**
   * End the story. `the-end` records the phrase; `sleepy` (out of minutes) and `silence` (no words for
   * a long time) do not. All three record the `end` event, play the finale, then settle the meter.
   */
  private endStory(reason: EndReason = 'the-end'): void {
    if (this.ended) return
    this.ended = true
    this.stopListening()
    if (reason === 'the-end') {
      this.record({ k: 'words', t: this.now(), text: 'The End' })
      appStore.set((s) => ({
        transcriptFinal: s.transcriptFinal ? `${s.transcriptFinal} The End` : 'The End',
      }))
    }
    this.endReason = reason
    appStore.set({ ending: true })
    this.pendingFinale = true
    if (this.directorIdle) this.playFinale()
  }

  private playFinale(): void {
    if (!this.pendingFinale) return
    this.pendingFinale = false
    this.record({ k: 'end', t: this.now() })
    this.audio.pageFlip()
    void this.stage.finale(this.story.seed).then(() => {
      appStore.set({ ending: false, ended: true, endReason: this.endReason })
      this.save()
      if (this.endReason === 'sleepy')
        this.showNote('the crayon fell asleep… ask a grown-up for more minutes', 6000)
      void this.meter?.stop(this.endReason)
    })
  }

  /** Stop the voice recorder and save the finished clip beside the record. */
  private async captureVoice(): Promise<void> {
    const clip = await this.voice.stop()
    if (!clip) return
    const file = await putVoiceClip(this.story.id, ++this.voiceClipIndex, clip.blob, clip.blob.type)
    this.story.voice = {
      mime: clip.blob.type,
      clips: [...(this.story.voice?.clips ?? []), { t: clip.t, ms: clip.ms, file }],
    }
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => this.save(), 1500)
  }

  /** The id of the story being told, so the closing card can open its replay. */
  get storyId(): string {
    return this.story.id
  }

  save(): void {
    // A story nobody told (no words), or one with nothing drawn yet (minutes ran out first), is not worth a shelf slot.
    if (!this.story.events.some((e) => e.k === 'words')) return
    if (!this.story.events.some((e) => e.k === 'cmd')) return
    const words = this.story.events
      .filter((e) => e.k === 'words')
      .map((e) => (e.k === 'words' ? e.text : ''))
      .filter((t) => t !== SKIPPED_MARK && t !== 'The End')
      .join(' ')
    this.story.title = titleFromWords(words)
    this.story.updatedAt = Date.now()
    this.story.cover = this.stage.thumbnail() || this.covers[this.covers.length - 1] || null
    saveStory(this.story)
    appStore.set({ stories: listStories() })
  }

  resize(): void {
    this.stage.resize()
  }

  setSound(on: boolean): void {
    this.audio.setEnabled(on)
  }

  /**
   * Typed words draw exactly like spoken ones. They never count as listening time; in hosted mode each
   * message is charged as talking time by the server from its words (a lone "The End" is free).
   */
  typeWords(raw: string): void {
    // Typed sentences end with punctuation, so the next one doesn't run into it ("in the park The balloon").
    const trimmed = raw.trim()
    if (!trimmed) return
    const text = /[.!?…]["'”’)]*$/.test(trimmed) ? trimmed : `${trimmed}.`
    void this.audio.start()
    const meter = HOSTED ? this.meter : null
    if (meter) {
      void meter
        .ensureStarted('browser')
        .then(() => {
          if (this.ended) return
          const { before } = splitTheEnd(cleanText(text))
          this.feed(text)
          if (before) void meter.typed(before)
        })
        .catch((e: unknown) => this.handleStartError(e))
      return
    }
    this.feed(text)
  }

  private sttKind: SttKind | null = null
  /** How long the last drawing call took (the director reports it just before a failure). */
  private lastCallMs: number | null = null

  private recognizerHandlers(streaming: boolean): RecognizerHandlers {
    const gen = ++this.earsGen
    const stale = (): boolean => gen !== this.earsGen
    return {
      onResult: (results) => {
        this.tracker.onResult(results, performance.now())
        if (!this.coachMuted()) appStore.set({ transcriptInterim: cleanText(this.tracker.interim) })
      },
      onEnd: () => {
        if (stale()) return
        if (this.wantListening && this.sttKind === 'apple') {
          // The shell stopped listening without us asking (or never started).
          if (this.earsReady) this.appleLost()
          else if (this.tryNextAppleEngine()) return
          else if (this.appleRetried) this.giveUp(KEEP_GOING_NOTE)
          else this.cannotHear('unavailable')
          return
        }
        if (this.wantListening && streaming && !this.earsReady) {
          this.earsFailed()
        } else if (this.wantListening) {
          this.tracker.reset()
          window.setTimeout(
            () => {
              if (this.wantListening) this.safeStart()
            },
            streaming ? 800 : 120
          )
        } else appStore.set({ listening: false, micStarting: false, micLevel: 0 })
      },
      onReady: () => {
        if (stale()) return
        this.earsReady = true
        this.appleRestarting = false
        this.clearReadyTimers()
        track('ears', { vendor: this.sttKind ?? 'browser', action: 'ready', code: null })
        micPermission('granted')
        if (this.wantListening) appStore.set({ listening: true, micStarting: false, micProblem: null })
        // Minutes are talking time: the meter starts when the child is first heard (tick), not at the tap.
        this.meter?.setListening(false)
        if (this.appleRec) this.voice.startExternal(this.appleRec, this.now())
        else {
          const stream = currentMicStream()
          if (stream) this.voice.start(stream, this.now())
        }
        this.lastWordsAt = performance.now()
        this.nudged = false
      },
      onAudio: (ms) => {
        appStore.set((s) => ({ spend: { ...s.spend, audioMs: s.spend.audioMs + ms } }))
      },
      onLevel: (level) => {
        if (level >= VOICE_LEVEL) this.lastLoudAt = performance.now()
        appStore.set({ micLevel: level })
      },
      onTrace: (kind: SttTraceKind, text: string) => {
        const t = Math.round(performance.now() - this.listenT0)
        appStore.set((s) => ({
          sttLog: [...s.sttLog.slice(-59), { id: ++traceCounter, t, kind, text }],
        }))
      },
      onError: (err) => {
        if (stale()) return
        this.lastEarsError = err
        const code = earsCode(this.sttKind, err)
        track('ears', { vendor: this.sttKind ?? 'browser', action: 'error', code })
        if (code === 'not-allowed') micPermission('denied')
        if (this.sttKind === 'apple') {
          this.appleError(err)
          return
        }
        if (
          err === 'not-allowed' ||
          err === 'service-not-allowed' ||
          /permission|NotAllowed/i.test(err)
        ) {
          this.wantListening = false
          appStore.set((s) => ({
            listening: false,
            warnings: [...s.warnings, 'microphone permission denied'],
          }))
        } else if (streaming) {
          appStore.set((s) => ({ warnings: [...s.warnings, `speech: ${err}`] }))
        }
      },
    }
  }

  /** Build (or reuse) the recognizer for `kind`, aborting the previous one if the kind changed. */
  private setRecognizer(kind: SttKind, make: () => Recognizer | null, tracker: TrackerOptions): void {
    if (this.recognizer && this.sttKind !== kind) {
      this.recognizer.abort()
      this.recognizer = null
    }
    if (this.recognizer) return
    this.recognizer = make()
    if (!this.recognizer) return
    this.tracker.configure(tracker)
    this.sttKind = kind
  }

  /** The ears a bring-your-own-key story listens with: the setting, minus any that failed this story. */
  private byoEars(settings: Settings): SttKind | null {
    if (settings.stt !== 'auto') return this.failedEars.has(settings.stt) ? null : settings.stt
    const chain: SttKind[] = []
    if (settings.keys.openai) chain.push('openai')
    if (settings.keys.deepgram) chain.push('deepgram')
    chain.push('browser')
    return chain.find((k) => !this.failedEars.has(k)) ?? null
  }

  /**
   * Cloud ears died before they ever listened. Without this the mic sat on "just a little moment"
   * for good. Bring-your-own-key on auto moves to the next ears; otherwise the mic stops and says so.
   */
  private earsFailed(): void {
    const kind = this.sttKind
    const why = this.lastEarsError.slice(0, 90)
    if (kind) this.failedEars.add(kind)
    this.recognizer?.abort()
    this.recognizer = null
    this.earsGen++
    const next = HOSTED ? null : this.byoEars(appStore.get().settings)
    if (next && (next !== 'browser' || speechSupported())) {
      this.showNote(`${kind ?? 'cloud'} ears did not start (${why}); using ${next}`, 7000)
      void this.startListening()
      return
    }
    this.stopListening()
    track('ears', { vendor: kind ?? 'browser', action: 'error', code: 'no-start' })
    if (HOSTED) appStore.set({ earsNote: TRY_AGAIN_NOTE })
    else this.showNote(`ears did not start: ${why}`, 7000)
  }

  /** The relay could not draw a beat. Consent and minutes have their own states; anything else gets a kind note. */
  private drawFailed(err: unknown): void {
    if (this.ended) return
    // The relay's error chunks arrive as ApiError(0, code); a fetch that never got through is 'offline'.
    const code =
      err instanceof ApiError
        ? err.message === 'offline'
          ? 'network'
          : err.code
        : err instanceof TypeError
          ? 'network'
          : 'unknown'
    track('draw_error', { code, afterMs: Math.round(this.lastCallMs ?? 0) })
    if (err instanceof ApiError && err.code === 'consent_required') this.consentLost()
    else if (err instanceof ApiError && err.code === 'exhausted') this.endStory('sleepy')
    else this.showNote(SLIPPED_NOTE, 7000)
  }

  /** The server has no grown-up yes for this device: stop and show the "Not now" state. */
  private consentLost(): void {
    this.stopListening()
    consentRequired()
  }

  private handleStartError(e: unknown): void {
    if (e instanceof ApiError && e.code === 'consent_required') {
      this.consentLost()
    } else if (e instanceof ApiError && e.code === 'exhausted') {
      appStore.set({ balanceSec: 0, balanceAt: Date.now() })
      openPaywall(false)
    } else if (e instanceof ApiError && (e.code === 'paused' || e.code === 'read_only')) {
      this.showNote('the crayon is taking a nap, try again soon', 5000)
    } else {
      const msg = e instanceof Error ? e.message : String(e)
      appStore.set((s) => ({ warnings: [...s.warnings.slice(-9), `session: ${msg}`] }))
    }
  }

  /**
   * Tap → listening. One start at a time (a second tap while the shell or server is still answering is
   * ignored), and `micStarting` shows from the first moment. A stop in the meantime cancels it.
   */
  startListening(): Promise<void> {
    if (this.starting) return this.starting
    appStore.set({ micStarting: true, micProblem: null, earsNote: '' })
    const token = ++this.startToken
    const run = this.startListeningNow(token).finally(() => {
      if (this.starting === run) this.starting = null
      // Nothing started (cancelled, refused, no ears): the mic goes back to idle.
      if (!this.wantListening) appStore.set({ micStarting: false })
    })
    this.starting = run
    return run
  }

  private async startListeningNow(token: number): Promise<void> {
    void this.audio.start()
    const settings = appStore.get().settings
    if (HOSTED && this.meter && APP_SHELL) {
      await this.startShellEars(this.meter, token)
      return
    }
    if (HOSTED && this.meter) {
      // The website: the server's cloud ears, else the browser's own recognizer.
      const cfg = appStore.get().config
      let start: SessionStart
      try {
        start = await this.meter.ensureStarted(cfg?.earsVendor ?? 'browser')
      } catch (e) {
        this.handleStartError(e)
        return
      }
      if (token !== this.startToken) return
      const ears = start.ears
      const kind: SttKind = ears ? ears.vendor : 'browser'
      this.setRecognizer(
        kind,
        () => {
          const handlers = this.recognizerHandlers(kind !== 'browser')
          this.appleRec = null
          if (kind === 'openai')
            return createOpenAiRealtimeRecognizer(handlers, {
              apiKey: ears?.token ?? '',
              model: ears?.model || settings.sttModel,
              prompt: '',
              silenceMs: 350,
              maxTurnMs: 2500,
              deviceId: settings.micDeviceId,
            })
          if (kind === 'deepgram')
            return createDeepgramRecognizer(handlers, {
              auth: { kind: 'bearer', value: ears?.token ?? '' },
              model: ears?.model || settings.deepgramModel,
              deviceId: settings.micDeviceId,
            })
          return createRecognizer(handlers)
        },
        hostedTrackerOptions(ears)
      )
      if (!this.recognizer) {
        appStore.set((s) => ({ warnings: [...s.warnings, 'speech recognition needs Chrome'] }))
        return
      }
      this.beginListening()
      return
    }

    const kind = this.byoEars(settings) ?? resolveStt(settings)
    this.setRecognizer(
      kind,
      () => {
        const handlers = this.recognizerHandlers(kind === 'openai' || kind === 'deepgram')
        if (kind === 'openai')
          return createOpenAiRealtimeRecognizer(handlers, {
            apiKey: settings.keys.openai,
            model: settings.sttModel,
            prompt: '',
            silenceMs: 350,
            maxTurnMs: 2500,
            deviceId: settings.micDeviceId,
          })
        if (kind === 'deepgram')
          return createDeepgramRecognizer(handlers, {
            auth: { kind: 'token', value: settings.keys.deepgram },
            model: settings.deepgramModel,
            deviceId: settings.micDeviceId,
          })
        return createRecognizer(handlers)
      },
      trackerOptionsFor(settings, kind)
    )
    if (!this.recognizer) {
      appStore.set((s) => ({
        warnings: [
          ...s.warnings,
          'speech recognition needs Chrome, an OpenAI key, or a Deepgram key',
        ],
      }))
      return
    }
    this.beginListening()
  }

  /**
   * The app (Kids Category): only the shell's on-device ears, never cloud or browser recognizers, so
   * no child audio leaves the device. Permission off or no engine → the grown-up message; typing
   * still works. The server's `onDeviceEars` flag and the old Grown-ups ears setting do not apply here.
   */
  private async startShellEars(meter: StoryMeter, token: number): Promise<void> {
    const offer = await appleEars(EARS_LOCALE)
    if (token !== this.startToken) return
    if (offer.permission === 'denied') {
      this.cannotHear('denied')
      return
    }
    this.appleEngines = offer.engines.length ? offer.engines : offer.engine ? [offer.engine] : []
    const engine = this.nextAppleEngine(offer.engine)
    if (!engine) {
      this.cannotHear('unavailable')
      return
    }
    try {
      await meter.ensureStarted('apple')
    } catch (e) {
      this.handleStartError(e)
      return
    }
    if (token !== this.startToken) return
    this.listenWithApple(engine, engine !== offer.engine)
  }

  /** The shell's pick unless it failed this story, else the first offered engine that hasn't. */
  private nextAppleEngine(preferred: AppleEngine | null): AppleEngine | null {
    if (preferred && !this.failedAppleEngines.has(preferred)) return preferred
    return this.appleEngines.find((e) => !this.failedAppleEngines.has(e)) ?? null
  }

  /**
   * Listen with on-device `engine`. `named`: ask the shell for it by name (a fallback); otherwise the
   * shell runs its own pick. A recognizer built for another engine is dropped first.
   */
  private listenWithApple(engine: AppleEngine, named: boolean): void {
    if (this.appleRec && this.appleEngine !== engine) {
      // Stale the old recognizer's callbacks before it ends, so its speech.end isn't read as a loss.
      this.earsGen++
      this.recognizer?.abort()
      this.recognizer = null
      this.appleRec = null
    }
    this.appleEngine = engine
    this.setRecognizer(
      'apple',
      () => {
        const rec = createAppleRecognizer(this.recognizerHandlers(true), {
          locale: EARS_LOCALE,
          record: true,
          ...(named ? { engine } : {}),
        })
        this.appleRec = rec
        return rec
      },
      appleTrackerOptions(engine)
    )
    this.appleRetried = false
    this.appleRestarting = false
    this.beginListening()
    this.armReadyTimers()
  }

  /**
   * The current engine failed to start or broke (not a permission, interruption or model problem):
   * drop it for this story and listen with the next offered engine. False when none is left.
   * (The simulator offers sfspeech, which fails at once with "Failed to initialize recognizer".)
   */
  private tryNextAppleEngine(): boolean {
    const failed = this.appleEngine
    if (!failed || !this.wantListening) return false
    this.failedAppleEngines.add(failed)
    const next = this.nextAppleEngine(null)
    if (!next) return false
    appStore.set((s) => ({ warnings: [...s.warnings.slice(-9), `ears: ${failed} failed, trying ${next}`] }))
    // Stale the failed span's callbacks and let go of it; its late speech.end must not reach the new span.
    this.earsGen++
    this.recognizer?.abort()
    this.recognizer = null
    this.appleRec = null
    this.earsReady = false
    this.meter?.setListening(false)
    appStore.set({ listening: false, micStarting: true, micLevel: 0 })
    const token = this.startToken
    void this.captureVoice()
      .catch(() => undefined)
      .then(() => {
        window.setTimeout(() => {
          if (token === this.startToken && this.wantListening) this.listenWithApple(next, true)
        }, ENGINE_SWITCH_MS)
      })
    return true
  }

  /** On-device ears reported an error (`"<code>: <message>"`, see SpeechErrorCode). */
  private appleError(err: string): void {
    appStore.set((s) => ({ warnings: [...s.warnings.slice(-9), `ears: ${err}`] }))
    if (!this.wantListening) return
    const code = appleErrorCode(err) ?? 'failed'
    if (code === 'not-allowed') this.cannotHear('denied')
    else if (code === 'interrupted' || code === 'transcriber') {
      if (this.earsReady) this.appleLost()
      // The old span reporting after its own speech.end already started the restart.
      else if (!this.appleRestarting) this.giveUp(KEEP_GOING_NOTE)
    } else if (code === 'model') this.giveUp(this.appleRetried ? KEEP_GOING_NOTE : TRY_AGAIN_NOTE)
    else if (this.tryNextAppleEngine()) return
    else if (this.appleRetried) this.giveUp(KEEP_GOING_NOTE)
    else this.cannotHear('unavailable')
  }

  /**
   * A call, Siri, an alarm, a route change or an engine reset stopped the ears after they were
   * listening. Restart once, quietly (no minutes while it comes back); a second loss stops listening.
   */
  private appleLost(): void {
    const rec = this.recognizer
    if (this.appleRetried || !rec) {
      this.giveUp(KEEP_GOING_NOTE)
      return
    }
    this.appleRetried = true
    this.appleRestarting = true
    this.earsReady = false
    this.meter?.setListening(false)
    appStore.set({ listening: false, micStarting: true, micLevel: 0 })
    // stop() then start() chains: the new span starts once the shell has let go of the old one.
    rec.stop()
    void this.captureVoice()
    this.tracker.reset()
    rec.start()
    this.armReadyTimers()
  }

  /** Stop listening and say why, kindly, in the dock. */
  private giveUp(note: string): void {
    this.stopListening()
    appStore.set({ earsNote: note })
  }

  /** The shell cannot listen: permission off (`denied`, with a gated Open Settings) or no engine. */
  private cannotHear(problem: 'denied' | 'unavailable'): void {
    if (problem === 'denied') micPermission('denied')
    this.stopListening()
    appStore.set({ micProblem: problem })
  }

  private armReadyTimers(): void {
    this.clearReadyTimers()
    this.readyTimers = [
      window.setTimeout(() => {
        if (this.wantListening && !this.earsReady) this.giveUp(TRY_AGAIN_NOTE)
      }, GIVE_UP_AFTER_MS),
    ]
  }

  private clearReadyTimers(): void {
    for (const t of this.readyTimers) clearTimeout(t)
    this.readyTimers = []
  }

  private coachMuted(): boolean {
    return performance.now() < this.coachMuteUntil
  }

  /** Play a coach line and ignore what the open mic hears of it, until COACH_ECHO_MS after it ends. */
  private playCoach(n: 1 | 2 | 3 | 4): void {
    this.coachMuteUntil = Number.POSITIVE_INFINITY
    this.tracker.setMuted(true)
    void playCoachLine(n).then(() => {
      this.coachMuteUntil = performance.now() + COACH_ECHO_MS
      window.setTimeout(() => {
        this.tracker.discardPending()
        this.tracker.setMuted(false)
      }, COACH_ECHO_MS)
    })
  }

  private beginListening(): void {
    this.wantListening = true
    this.earsReady = false
    this.tracker.reset()
    this.listenT0 = performance.now()
    appStore.set({ micStarting: true, sttLog: [], micLevel: 0 })
    this.safeStart()
    clearInterval(this.tickTimer)
    this.tickTimer = window.setInterval(() => this.tick(), 250)
  }

  private tick(): void {
    const now = performance.now()
    // The mic was loud a moment ago: the child is still talking, hold the quiet-window release.
    this.tracker.tick(now, now - this.lastLoudAt < VOICE_HOLD_MS)
    if (!this.coachMuted()) appStore.set({ transcriptInterim: cleanText(this.tracker.interim) })
    // Silence only counts while the ears are actually listening (not during a model download or a restart).
    if (!this.wantListening || !this.earsReady) return
    const cfg = appStore.get().config
    const nudgeMs = cfg?.silenceNudgeMs ?? 30_000
    const endMs = cfg?.silenceEndMs ?? 60_000
    const silent = now - this.lastWordsAt
    const interim = this.tracker.interim
    if (interim !== this.lastInterim) {
      this.lastInterim = interim
      if (interim) this.lastHeardAt = now
    }
    const heard = Math.max(this.lastSpokeAt, this.lastHeardAt, this.lastLoudAt)
    this.meter?.setListening(now - heard < METER_QUIET_MS)
    if (!this.nudged && silent > nudgeMs) {
      this.nudged = true
      this.showNote('all done? just say "The End"', 8000)
      this.playCoach(4)
    }
    if (silent > endMs) this.endStory('silence')
  }

  private safeStart(): void {
    try {
      this.recognizer?.start()
    } catch {
      // already started; Chrome throws if start() overlaps
    }
  }

  stopListening(): void {
    this.wantListening = false
    // Cancels a start still waiting on the shell or the server.
    this.startToken++
    this.clearReadyTimers()
    clearInterval(this.tickTimer)
    this.recognizer?.stop()
    this.meter?.setListening(false)
    void this.captureVoice()
    appStore.set({ listening: false, micStarting: false, transcriptInterim: '' })
  }

  destroy(): void {
    exposeDebugHandle(null)
    this.stopListening()
    this.director.stop()
    this.stage.stop()
    // Stop this session's scratch loop: it is on the shared playback context and would outlive the screen.
    this.audio.dispose()
    clearTimeout(this.saveTimer)
    this.save()
    if (!this.ended) void this.meter?.stop(null)
    if (activeMeter === this.meter) activeMeter = null
  }
}

/** Plays a saved story back on its own canvas. */
export class ReplaySession {
  readonly stage: Stage
  private director: Director
  private replayer: Replayer | null = null
  private record: StoryRecord | null
  /** The crayon scratch and page flips, on the shared playback context like live play and the share page. */
  private readonly audio = new CrayonAudio()
  /** The child's recorded voice for this story, loaded once; null when there is none. */
  private voice: Promise<VoicePlayer | null>
  private voicePlayer: VoicePlayer | null = null
  private disposed = false
  /** Bumped by every play/pause/resume/seek so a pending async voice-load play doesn't override intent. */
  private playToken = 0

  constructor(canvas: HTMLCanvasElement, storyId: string) {
    this.record = getStory(storyId)
    const seed = this.record?.seed ?? 1
    this.stage = new Stage(canvas, { seed, audio: this.audio })
    this.audio.setEnabled(appStore.get().settings.sound)
    this.director = this.freshDirector()
    this.voice = this.record ? VoicePlayer.load(this.record) : Promise.resolve(null)
    void this.voice.then((v) => {
      this.voicePlayer = v
    })
    this.stage.start()
    appStore.set({
      transcriptFinal: '',
      transcriptInterim: '',
      pages: [],
      replayCaption: '',
      replayPos: 0,
      replayLen: this.record?.events.length ?? 0,
    })
  }

  /** A clean scene + director for this record's dialect; the stage's page snapshots follow it. */
  private freshDirector(): Director {
    const scene = new Scene()
    const dialectId = this.record?.dialect
    const director = new Director({
      scene,
      stage: this.stage,
      dialect: makeDialect(dialectId && isDialectId(dialectId) ? dialectId : 'lines', scene, {
        moderation: appStore.get().settings.moderation,
      }),
      getProvider: () => null,
      onEvent: () => undefined,
    })
    this.stage.onPageSnapshot = (thumb, pageIndex) => {
      const title = scene.pages[pageIndex - 1]?.title ?? ''
      appStore.set((s) => ({ pages: [...s.pages, { index: pageIndex, title, thumb }] }))
    }
    return director
  }

  private makeReplayer(record: StoryRecord): Replayer {
    return new Replayer(
      record,
      this.director,
      {
        onWords: (final, chunk) => appStore.set({ transcriptFinal: final, replayCaption: chunk }),
        onProgress: (i) => appStore.set({ replayPos: i }),
        onEnd: (seed) => void this.stage.finale(seed),
        onDone: () => appStore.set({ replayPlaying: false }),
      },
      { voice: this.voicePlayer }
    )
  }

  /**
   * Call synchronously in the tap that starts or continues a replay: unlocks the shared playback
   * context (iOS lets sound start only from a tap) and hangs the crayon sounds on it.
   */
  private unlockSound(): void {
    primeAudio()
    void this.audio.start()
  }

  play(): void {
    if (!this.record) return
    const record = this.record
    this.unlockSound()
    const token = ++this.playToken
    this.replayer?.stop()
    appStore.set({ replayPlaying: true })
    // Wait for the recorded voice before the first play so it is heard; guard unmount / pause races.
    void this.voice.then((voice) => {
      if (this.disposed || token !== this.playToken) return
      this.voicePlayer = voice
      this.replayer = this.makeReplayer(record)
      this.replayer.play()
    })
  }

  pause(): void {
    this.playToken++
    this.replayer?.stop()
    appStore.set({ replayPlaying: false })
  }

  resume(): void {
    if (!this.record) return
    this.unlockSound()
    this.playToken++
    if (!this.replayer) this.replayer = this.makeReplayer(this.record)
    if (this.replayer.position >= this.replayer.length) this.seek(0)
    appStore.set({ replayPlaying: true })
    this.replayer.play()
  }

  /**
   * Scrub: rebuild the page instantly through event i (fresh scene, every line re-executed with
   * the stage settling at the end) and continue from there in whatever play state we were in.
   */
  seek(i: number): void {
    if (!this.record) return
    this.playToken++
    const playing = appStore.get().replayPlaying
    if (playing) this.unlockSound()
    this.replayer?.stop()
    this.director.stop()
    // The rebuild turns every page up to i at once: no burst of page flips.
    this.audio.setEnabled(false)
    this.stage.clear()
    appStore.set({ pages: [] })
    this.director = this.freshDirector()
    const events = this.record.events
    const to = Math.max(0, Math.min(events.length, i))
    const words: string[] = []
    this.stage.setInstant(true)
    for (let k = 0; k < to; k++) {
      const ev = events[k]
      if (!ev) break
      if (ev.k === 'words') words.push(ev.text)
      else if (ev.k === 'end') this.stage.finale(this.record.seed)
      else this.director.execute(ev.line)
    }
    this.stage.settle()
    this.stage.setInstant(false)
    this.audio.setEnabled(appStore.get().settings.sound)
    appStore.set({
      transcriptFinal: words.join(' '),
      replayCaption: words[words.length - 1] ?? '',
      replayPos: to,
    })
    this.replayer = this.makeReplayer(this.record)
    this.replayer.seek(to)
    if (playing && to < events.length) this.replayer.play()
    else if (to >= events.length) appStore.set({ replayPlaying: false })
  }

  resize(): void {
    this.stage.resize()
  }

  destroy(): void {
    this.disposed = true
    this.playToken++
    this.replayer?.stop()
    this.stage.stop()
    this.audio.dispose()
    void this.voice.then((v) => v?.dispose())
    appStore.set({ replayPlaying: false })
  }
}
