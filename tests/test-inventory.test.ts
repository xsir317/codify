import test from 'node:test'
import assert from 'node:assert/strict'
import { withTestInventory, type Inventory } from '../apps/runner/sandbox/test-inventory.ts'

test('DEV-03 并发用例只能读写分配的模拟库存，失败和正常退出都清除数据', async () => {
  let fromA!: Inventory
  let fromB!: Inventory
  let resume!: () => void
  const started = new Promise<void>((resolve) => {
    resume = resolve
  })
  const a = withTestInventory(async (inventory) => {
    fromA = inventory
    assert.equal(inventory.request(), 1)
    await started
    assert.equal(inventory.count(), 1)
    throw new Error('用例中途失败')
  })
  const b = withTestInventory(async (inventory) => {
    fromB = inventory
    assert.equal(inventory.count(), 0)
    assert.equal(inventory.request(), 1)
    assert.equal(inventory.request(), 2)
    resume()
    await assert.rejects(a, /中途失败/)
    assert.throws(() => fromA.request(), /回收/)
    assert.equal(inventory.count(), 2)
  })
  await b
  assert.throws(() => fromB.count(), /回收/)
  await withTestInventory(async (inventory) => assert.equal(inventory.count(), 0))
})
