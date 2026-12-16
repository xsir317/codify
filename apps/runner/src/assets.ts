import type { ImportJob, Metadata } from '../../../packages/shared/src/assets.ts'
import { textGit } from './git.ts'
import type { Runner } from './run.ts'

export function readAssets(
  node: Pick<Runner, 'repo' | 'fixture' | 'projectId'>,
  job: ImportJob,
): Metadata {
  const sha = node.fixture.head
  if (
    job.projectId !== node.projectId ||
    job.baseCommitSha !== sha ||
    job.repository !== 'registered-sample'
  )
    throw new Error('资产来源与登记的项目不匹配')
  const directories = textGit(node.repo, 'ls-tree', '--name-only', '-d', sha).split('\n').filter(Boolean)
  const selected = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'].find(
    (name) => textGit(node.repo, 'ls-tree', '--name-only', sha, '--', name) === name,
  )
  const owners = selected ? textGit(node.repo, 'show', sha + ':' + selected) : null
  if ((owners?.length ?? 0) > 16384) throw new Error('归属清单过大')
  return { directories, owners }
}
