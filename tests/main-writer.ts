import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { textGit } from '../apps/runner/src/git.ts'
import type { Runner } from '../apps/runner/src/run.ts'
import { sampleRemote } from '../apps/runner/src/sample-remote.ts'

// Simulate someone else merging a change, without adding any objects to the
// runner's immutable fixture. Only the bare repository knows the new SHA.
export function mainWriter(runner: Runner) {
  const remote = sampleRemote(runner)
  const writer = join(runner.state, 'maintainer')
  textGit(runner.state, 'clone', '--no-local', remote, writer)
  return (style: string) => {
    writeFileSync(join(writer, 'activity/page/style.css'), style)
    textGit(writer, 'commit', '-am', 'Edit button on main')
    textGit(writer, 'push', 'origin', 'main')
    return textGit(remote, 'rev-parse', 'refs/heads/main')
  }
}
