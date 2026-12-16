import { supports, workKinds, type Work } from '../../../packages/shared/src/dispatch.ts'
import type { Project, Role } from '../../../packages/shared/src/model.ts'
import { compileScope, type RepoGrant } from '../../../packages/shared/src/scope.ts'

export const demoProject = (baseCommitSha: string): Project => ({
  id: 'order-center',
  name: '订单中心',
  baseCommitSha,
  policyVersion: 1,
})

function member(actorId: string, name: string, title: string, repo: RepoGrant): Role {
  return {
    actorId,
    name,
    title,
    projectId: 'order-center',
    active: true,
    version: 1,
    repo,
    canCreate: true,
    createPr: repo.write.length > 0,
    observe: true,
  }
}
const limited = { read: ['activity/**'], write: [], history: false }
const full = { read: ['**'], write: [], history: true }
export const demoRoles = {
  bob: member('bob', 'Bob', '新人 · 只读', limited),
  lin: member('lin', '林夏', '产品经理', { ...limited, write: ['activity/page/**'] }),
  carol: { ...member('carol', 'Carol', '测试工程师', limited), testEvidence: true },
  alice: { ...member('alice', 'Alice', '研发负责人', { ...full, write: ['pricing/**'] }), manage: true },
  mira: member('mira', '米娅', '活动开发者', { ...limited, write: ['activity/**'] }),
  dave: {
    ...member('dave', 'Dave', '库存技术负责人', { ...full, write: ['activity/**'] }),
    decide: ['inventory'],
    contextRead: ['inventory'],
  },
  eve: {
    ...member('eve', 'Eve', '技术总监 · 本人特授', { ...full, write: ['activity/**'] }),
    decide: ['inventory'],
    decideOwn: ['inventory'],
    contextRead: ['inventory'],
  },
} satisfies Record<string, Role>

export function assertMember(project: Project, role: Role, actorId: string) {
  if (!role.active || role.projectId !== project.id || role.actorId !== actorId)
    throw new Error('当前项目授权不可用')
}
export function policyVersion(project: Project, role: Role) {
  return project.policyVersion + '.' + role.version
}
export function diagnosisScope(role: Role) {
  return compileScope(role.repo, { read: ['**'], write: [] })
}
export function scopeFor(role: Role, work: Work) {
  return work.kind === 'diagnose'
    ? diagnosisScope(role)
    : compileScope(role.repo, {
        read: ['**'],
        write: [
          work.kind === 'price'
            ? 'pricing/**'
            : work.kind === 'style' || work.kind === 'copy'
              ? 'activity/page/**'
              : 'activity/**',
        ],
      })
}
export function allowedWork(role: Role) {
  return workKinds.filter((kind) => supports({ kind }, scopeFor(role, { kind })))
}
