export type Inventory = { request: () => number; count: () => number }

// Synthetic request counters are private to a test. Neither the shared
// campaign settings nor another test's key are exposed to the caller.
const counters = new Map<symbol, number>()

export async function withTestInventory<T>(run: (inventory: Inventory) => Promise<T>) {
  const key = Symbol()
  counters.set(key, 0)
  function count() {
    const value = counters.get(key)
    if (value === undefined) throw new Error('临时库存数据已回收')
    return value
  }
  function request() {
    const next = count() + 1
    counters.set(key, next)
    return next
  }
  try {
    return await run({ request, count })
  } finally {
    counters.delete(key)
  }
}
