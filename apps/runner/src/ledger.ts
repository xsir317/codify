import { closeSync, openSync } from 'node:fs'
import { join } from 'node:path'

export function attemptKey(id: string) {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id)) throw new Error('尝试标识无效')
  return id
}

// Reserve before starting. A missing receipt after a crash is not permission
// to repeat an attempt. It is reconciled with the control plane separately.
export function beginOnce(directory: string, id: string) {
  try {
    closeSync(openSync(join(directory, attemptKey(id) + '.started'), 'wx', 0o600))
    return true
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false
    throw e
  }
}
