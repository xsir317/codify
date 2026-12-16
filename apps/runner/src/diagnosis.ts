import { isDeepStrictEqual } from 'node:util'
import type { Fixture } from '../../../packages/sample/src/fixture.ts'

export function verifyDiagnosis(value: unknown, expected: Fixture, mode: 'full' | 'snapshot') {
  const verified = {
    file: expected.file,
    line: expected.line,
    intervalMs: 1000,
    commit: mode === 'full' ? expected.regression : null,
  }
  if (!isDeepStrictEqual(value, verified)) throw new Error('排障依据与样本或授权范围不一致')
  return verified
}
