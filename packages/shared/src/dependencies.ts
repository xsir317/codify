// Project-owned definitions in the sample. The full relative path stays subject
// to GitScope as well, including for renames and parent candidate restoration.
const definitions = new Set([
  'package.json',
  'package-lock.json',
  'npm-shrinkwrap.json',
  '.npmrc',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  '.yarnrc.yml',
  'bun.lock',
  'bun.lockb',
  'composer.json',
  'composer.lock',
  'pom.xml',
  'build.gradle',
  'build.gradle.kts',
  'settings.gradle',
  'settings.gradle.kts',
  'gradle.lockfile',
  'requirements.txt',
  'pyproject.toml',
  'poetry.lock',
  'uv.lock',
  'go.mod',
  'go.sum',
  'cargo.toml',
  'cargo.lock',
])
export function protectedConfiguration(path: string) {
  const name = path.slice(path.lastIndexOf('/') + 1).toLowerCase()
  return (
    definitions.has(name) ||
    /^(?:dockerfile|\.env)(?:\..+)?$/.test(name) ||
    /^(?:docker-)?compose(?:\..+)?\.ya?ml$/.test(name)
  )
}

export const dependencyManifest = 'activity/page/package.json'
export const dependencyLockfile = 'activity/page/package-lock.json'
export type DependencyLock = 'missing' | 'invalid' | 'ready' | 'unavailable'
export type DependencyInstallation = {
  status: Exclude<DependencyLock, 'missing'>
  environmentVersion: number
  sha: string
}

// Local demonstration only. Simulate a catalog with a single available
// package. No registry access, lifecycle scripts, or writes to the repository.
export function inspectDependency(
  manifest: string | undefined,
  lock: string | undefined,
): DependencyLock {
  if (manifest === undefined) return 'missing'
  try {
    const requested = JSON.parse(manifest).dependencies?.exceljs
    if (requested === undefined) return 'missing'
    if (!lock || typeof requested !== 'string') return 'invalid'
    const packages = JSON.parse(lock).packages
    const source = packages?.['']?.dependencies?.exceljs
    const pinned = packages?.['node_modules/exceljs']?.version
    if (source !== undefined && source !== requested) return 'invalid'
    if (typeof pinned !== 'string' || !/^\d+\.\d+\.\d+$/.test(pinned)) return 'invalid'
    if (pinned !== requested && !(requested === '^4.4.0' && /^4\.4\.\d+$/.test(pinned))) return 'invalid'
    return pinned === '4.4.0' ? 'ready' : 'unavailable'
  } catch {
    return 'invalid'
  }
}
