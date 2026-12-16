import { lstatSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { safePath } from '../../../packages/shared/src/scope.ts'
import type { ProjectFile } from '../../../packages/shared/src/artifacts.ts'

const utf8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export function readPlain(file: string, maxBytes = 65536) {
  const info = lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) throw new Error('无法确认普通文件')
  return utf8.decode(readFileSync(file))
}

// Called only after the worker has exited. Never run a project command here.
export function collect(work: string): ProjectFile[] {
  const files: ProjectFile[] = []
  let entries = 0
  let remaining = 65536
  function walk(sub: string) {
    for (const name of readdirSync(join(work, sub)).sort()) {
      if (!sub && name === '.git') continue
      const path = sub + name
      if (!safePath(path) || ++entries > 200) throw new Error('无法核对路径或文件数量')
      const full = join(work, path)
      const stat = lstatSync(full)
      if (stat.isDirectory()) walk(path + '/')
      else {
        const text = readPlain(full, remaining)
        remaining -= Buffer.byteLength(text)
        if (text.includes('\0')) throw new Error('未支持的文件格式')
        files.push({ path, mode: stat.mode & 0o111 ? '100755' : '100644', text })
      }
    }
  }
  walk('')
  return files.sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
}
