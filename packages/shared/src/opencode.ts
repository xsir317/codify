export const openCodeModel = 'qianmian/kimi-k3.1-pro'
export interface OpenCodeJob {
  requestId: string
  bindingId: string
  sessionId?: string
  mode: 'discuss' | 'edit'
  text: string
  page: string
  deadline: number
}
export type OpenCodeResult =
  | { ok: true; sessionId: string; actualModelId?: string; text: string; page: string; tools: string[] }
  | { ok: false; reason: 'unavailable' | 'lost' | 'unknown' | 'cancelled' | 'invalid' | 'timeout' }
