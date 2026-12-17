import assert from 'node:assert/strict'
import test from 'node:test'
import { brandStep } from '../apps/control-plane/src/release-brand.ts'
import { demoRoles } from '../apps/control-plane/src/roles.ts'

const checkpoint = {
  id: 'sample',
  status: 'PASS' as const,
  deploymentId: 'abc',
  data: {
    workflowVersion: 1,
    actorId: 'mira',
    roleVersion: 1,
    reviewer: 'carol',
    reviewerVersion: 1,
    candidateId: 'v1',
    digest: '123',
    generation: 1,
  },
}
test('FLOW-09 品牌验收绑定流程、本人权限版本、指定人员和候选，不能沿用旧部署的结果', () => {
  const input = { ...checkpoint.data }
  assert.equal(brandStep(input, checkpoint, demoRoles.carol)?.status, 'PASS')
  assert.equal(brandStep(input, checkpoint, demoRoles.mira), undefined)
  assert.equal(brandStep(input, checkpoint, { ...demoRoles.carol, active: false }), undefined)
  for (const changed of [
    { candidateId: 'v2' },
    { workflowVersion: 2 },
    { roleVersion: 2 },
    { generation: 3 },
    { digest: '321' },
  ]) {
    assert.equal(brandStep({ ...input, ...changed }, checkpoint, demoRoles.carol)?.status, undefined)
  }
  assert.equal(brandStep(input, checkpoint, { ...demoRoles.carol, version: 2 }), undefined)
})
