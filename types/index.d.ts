export type Band = {
  session: string
  transcript: string
  startLoad: number
  startMeasured: boolean
  lastCtx: number
  cacheRead: number
  cacheWrite: number
  input: number
  output: number
  /** Model calls on the main thread. */
  messages: number
  /** The user's own messages. */
  prompts: number
  lastAt: number
  lapsed: boolean
  note: string
  busy: boolean
  /** Scheduled tasks to delete here once the new session is open. */
  pendingMove: { known: string[]; ids: string[] } | null
}

declare module 'claude-code' {
  interface PluginState {
    'context-band': { band: Band }
  }
}
