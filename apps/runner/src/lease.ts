export function lease(taskDeadline: number, manifestDeadline: number, initial: number) {
  let until = initial
  let offline = Infinity
  const limit = () => Math.min(until, taskDeadline, manifestDeadline, offline + 1500)
  const canBegin = (now: number) => offline === Infinity && now < limit()
  return {
    canBegin,
    limit,
    disconnect(now: number) {
      offline = Math.min(offline, now)
    },
    renew(next: number, now: number) {
      if (canBegin(now) && Number.isFinite(next)) until = next
    },
  }
}
