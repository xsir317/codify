export const openCodeModel = 'qianmian/kimi-k3.1-pro'
export type OpenCodeTransport = 'cli' | 'acp'
export type OpenCodeProgress = 'reading' | 'editing' | 'responding'
export interface OpenCodeJob {
  transport?: 'auto' | OpenCodeTransport
  requestId: string
  bindingId: string
  sessionId?: string
  mode: 'discuss' | 'edit'
  text: string
  page: string
  deadline: number
}
export type OpenCodeResult = { transport?: OpenCodeTransport; fallback?: boolean } & (
  | { ok: true; sessionId: string; actualModelId?: string; text: string; page: string; tools: string[] }
  | {
      ok: false
      reason: 'unavailable' | 'lost' | 'unknown' | 'cancelled' | 'invalid' | 'timeout'
      confirmedSessionId?: string
    }
)
