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
    } else {
      entry = create()
      entry.then(() => {
        while (entries.get(key) === entry && entries.size > max) {
          entries.delete(entries.keys().next().value!)
        }
      }, () => {
        if (entries.get(key) === entry) {
          entries.delete(key)
        }
      })
    }
    entries.set(key, entry)
    return entry
  }
}
