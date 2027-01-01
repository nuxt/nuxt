/**
 * Resolve what `create` does for a key once, keeping the `max` keys used last. A rejection
 * is not kept.
 *
 * @internal
 */
export function createAsyncCache<T> (max: number): (key: string, create: () => Promise<T>) => Promise<T> {
  const entries = new Map<string, Promise<T>>()

  return (key, create) => {
    let entry = entries.get(key)
    if (entry) {
      entries.delete(key)
      entries.set(key, entry)
      return entry
    }
    if (entries.size >= max) {
      entries.delete(entries.keys().next().value!)
    }
    entry = create()
    entries.set(key, entry)
    entry.catch(() => {
      if (entries.get(key) === entry) {
        entries.delete(key)
      }
    })
    return entry
  }
}
