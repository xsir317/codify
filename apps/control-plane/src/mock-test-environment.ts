import type { Role } from '../../../packages/shared/src/model.ts'
import type { ReleasePointer } from '../../../packages/shared/src/releases.ts'
import { ApiError } from './api-error.ts'

// Synthetic, read-only view. Its fields, sample account and operation are
// fixed here. No caller supplies a target, account identifier or query text.
const campaign = { regions: ['NZ', 'PT'], accountRegion: 'JP' } as const

export interface TestQueryRef {
  projectId: string
  actorId: string
  grant: number
  generation: number
  deliveryId?: string
}

export function changeTestRead(manager: Role, member: Role, enabled: boolean, revision: number): Role {
  if (!manager.active || !manager.manage || !member.active || manager.projectId !== member.projectId)
    throw new ApiError(403, '需要当前项目管理权和有效成员。')
  if ((member.demoTestRevision ?? 0) !== revision)
    throw new ApiError(409, '查询授权已更新，请刷新后重试。')
  if (!!member.demoTestRead === enabled) return member
  // Keep this independent of code access and delivery policy.
  return { ...member, demoTestRead: enabled, demoTestRevision: revision + 1 }
}

export function queryIntent(text: string) {
  return /^(?:请)?(?:帮我)?(?:排查|查|核对)(?:一下)?测试账号(?:的)?活动资格[。？?！!]?$/.test(
    text.trim(),
  )
}

export function testRef(role: Role, pointer: ReleasePointer): TestQueryRef | undefined {
  if (!role.active || !role.demoTestRead || pointer.other || (pointer.generation && !pointer.number))
    return
  return {
    projectId: role.projectId,
    actorId: role.actorId,
    grant: role.demoTestRevision ?? 0,
    generation: pointer.generation,
    deliveryId: pointer.deliveryId,
  }
}

export function testAnswer(role: Role, ref: TestQueryRef, pointer: ReleasePointer, global = false) {
  if (
    !role.active ||
    !role.demoTestRead ||
    role.actorId !== ref.actorId ||
    role.projectId !== ref.projectId ||
    (role.demoTestRevision ?? 0) !== ref.grant
  )
    return '测试数据查询权限已变化，原结果已隐藏。请在获准后重新排查。'
  if (
    ref.generation !== pointer.generation ||
    ref.deliveryId !== pointer.deliveryId ||
    !testRef(role, pointer)
  )
    return '共享测试环境的版本已变化，原结果已隐藏。请重新核对测试版本。'
  const version = pointer.number
    ? '当前提测版本为 V' + pointer.number + '，第 ' + pointer.generation + ' 次部署'
    : '尚未提测，仅核对初始样本，不代表当前草稿'
  const audience = global ? '所有地区' : campaign.regions.join('、')
  return (
    '模拟测试环境只读查询。' +
    version +
    '。活动开放地区为 ' +
    audience +
    '，测试账号地区为 ' +
    campaign.accountRegion +
    (global ? '，满足地区条件。' : '，不在开放范围内，无法参与活动。')
  )
}
