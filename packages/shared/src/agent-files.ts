export type AgentFile = {
  id: string
  name: string
  mime: string
  bytes: number
  digest: string
  kind: 'file' | 'image' | 'artifact'
}

export const maxAgentFileBytes = 2 * 1024 * 1024
export const maxAgentFiles = 4

const formats = new Map([
  ['.txt', 'text/plain'],
  ['.md', 'text/markdown'],
  ['.csv', 'text/csv'],
  ['.json', 'application/json'],
  ['.png', 'image/png'],
  ['.jpg', 'image/jpeg'],
  ['.jpeg', 'image/jpeg'],
])
export const agentFileAccept = [...formats.keys()].join(',')

export function agentFileMime(name: string) {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? formats.get(name.slice(dot).toLowerCase()) : undefined
}
