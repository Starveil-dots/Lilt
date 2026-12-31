import type { Plan } from './core/plan'
export type OutputKind = 'png' | 'svg' | 'sequence' | 'mp4' | 'mov' | 'gif' | 'game' | 'html'
export type RemoteRequest = {
  cmd: string
  plan?: Plan
  time?: number
  layer?: string
  max?: number
  region?: number[]
  ink?: unknown
  guard?: unknown
  contacts?: unknown
  flash?: string
  mediaPath?: string
  full?: boolean
  detail?: boolean
  flat?: boolean
  cuts?: boolean
  src?: string
  name?: string
  revision?: number
  render?: unknown
  status?: 'open' | 'review' | 'done'
  since?: string
  waitSeconds?: number
  strokeId?: string
  agent?: string
  peer?: string
  documentId?: string
  layers?: string[]
  stack?: number
  combined?: boolean
  film?: boolean
  shot?: string
  raw?: boolean
  language?: 'zh' | 'en' | 'none'
  from?: number
  to?: number
  topic?: string
  mix?: unknown
  brief?: boolean
  phase?: 'begin' | 'append' | 'commit' | 'cancel' | 'heartbeat'
  id?: string
  reply?: string
  text?: string
  action?: string
  sheet?: unknown
  rect?: unknown
  project?: string
  offset?: number
  pixel?: boolean
  extend?: boolean
  still?: boolean
  fit?: boolean
  noAudio?: boolean
  noImages?: boolean
  payload?: unknown
}
export type AiJob = {
  id: string
  stream: boolean
  provider: 'codex' | 'api'
  prompt: string
  image?: string
  url?: string
  key?: string
  model?: string
}
export interface LiltAPI {
  fonts(op: 'list'): Promise<{ name: string; id: string }[]>
  fonts(op: 'axes', font: string): Promise<{ min: number; max: number; default: number } | null>
  fonts(
    op: 'outline',
    font: string,
    text: string,
    lettering?: boolean,
    weight?: number,
    fallback?: string,
  ): Promise<{ text: string }>
  catalog(kind: string, options?: unknown, text?: string): Promise<unknown>
  movie(kind: string, options?: unknown, data?: string | Uint8Array): Promise<unknown>
  media(kind: string, options: unknown): Promise<unknown>
  footage(kind: 'open' | 'frame' | 'choose', options: unknown): Promise<unknown>
  onMediaProgress(fn: (id: string, count: number, total: number) => void): () => void
  info(): Promise<{
    codex: boolean
    ffmpeg: boolean
    cli: string
    mcp: string
    version: string
    background: boolean
  }>
  open(): Promise<{ text: string; name: string; token: string } | null>
  launchFile(): Promise<{ text: string; name: string; token: string } | null>
  onLaunchFile(handler: () => void): () => void
  copyText(text: string): Promise<void>
  filePath(file: File): string
  saveBitmap(
    src: string,
    name: string,
    source?: string,
  ): Promise<{ name: string; path: string; backup: boolean } | null>
  save(
    data: string,
    name: string,
    token?: string,
    gzip?: boolean,
  ): Promise<{ token: string; name: string; path: string } | null>
  auto(pieces: string, layout: string): Promise<{ changed: number; slots: number; chars: number }>
  resume(): Promise<string | null>
  protectSession(): Promise<void>
  onClose(handler: () => void): () => void
  close(): void
  series(name?: string, subs?: { zh: string; en: string }): Promise<string | null>
  begin(o: {
    wav?: boolean
    variant?: 'zh' | 'en' | 'none'
    assembled?: boolean
    name: string
    kind: OutputKind | 'srt'
    fps: number
    frames?: number
    audio?: { data: string; offset: number }
  }): Promise<string | null>
  append(chunk: Uint8Array): Promise<void>
  nextFrame(index: number): Promise<void>
  finish(cancel: boolean, receipt?: string, wave?: string): Promise<string>
  reveal(): Promise<void>
  ai(job: AiJob): Promise<string>
  onStrokes(handler: (id: string, operations: unknown[]) => void): () => void
  stopAI(): Promise<void>
  onSegment(fn: (key: string, n: number) => void): () => void
  connect(on?: boolean): Promise<boolean>
  windowMode(
    mode: 'show' | 'hide' | 'watch' | 'swarm' | 'status',
  ): Promise<{ background: boolean; visible: boolean; version: string; isolated: boolean; profile?: string }>
  onVisibility(handler: (mode: 'show' | 'hide' | 'watch' | 'swarm') => void): () => void
  onRequest(
    handler: (
      req: RemoteRequest,
      write: (bytes: Uint8Array) => Promise<void>,
      onCancel: (fn: (reason?: string) => void) => void,
      progress: (p: import('./remote-work').WorkProgress) => void,
    ) => Promise<unknown>,
  ): () => void
}
declare global {
  interface Window {
    renderHelper?: {
      material: (token: string, index: number) => Promise<unknown>
      cache: (op: string, id?: string, data?: string) => Promise<unknown>
      progress: (n: number) => void
      run(
        fn: (
          meta: import('./core/production/video').FrameJob,
          text: string,
          write: import('./core/png').Sink,
        ) => Promise<import('./core/production/video').SegmentResult>,
      ): void
    }
    lilt?: LiltAPI
  }
}
