/** WAI-ARIA Tabs keyboard model: the tab a key moves to, or undefined when the key does nothing. */
export function tabForKey<T>(order: readonly T[], current: T, key: string): T | undefined {
  const at = order.indexOf(current)
  if (key === 'ArrowRight') return order[(at + 1) % order.length]
  if (key === 'ArrowLeft') return order[(at + order.length - 1) % order.length]
  if (key === 'Home') return order[0]
  if (key === 'End') return order[order.length - 1]
  return undefined
}
