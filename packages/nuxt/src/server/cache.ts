/**
 * Resolve what `create` does for a key once, keeping the `max` keys used last. A rejection
 * is not kept.
 *
 * @internal
 */
export function createAsyncCache<T> (max: number): (key: string, create: () => Promise<T>) => Promise<T> {
  if (!Number.isInteger(max) || max < 0) {
    throw new RangeError('Cache size must be a non-negative integer.')
  }
  if (max === 0) {
    return (_key, create) => Promise.resolve().then(create)
  }

  const entries = new Map<string, Promise<T>>()
  const inFlight = new Map<string, Promise<T>>()

  return (key, create) => {
    const existing = entries.get(key)
    if (existing) {
      entries.delete(key)
      entries.set(key, existing)
      return existing
    }
    const pending = inFlight.get(key)
    if (pending) {
      return pending
    }
    let entry: Promise<T>
    try {
      entry = Promise.resolve(create())
    } catch (error) {
      return Promise.reject(error)
    }
    inFlight.set(key, entry)
    entry.then(
      () => {
        if (inFlight.get(key) === entry) {
          inFlight.delete(key)
          entries.delete(key)
          while (entries.size >= max) {
            entries.delete(entries.keys().next().value!)
          }
          entries.set(key, entry)
        }
      },
      () => {
        if (inFlight.get(key) === entry) {
          inFlight.delete(key)
        }
      },
    )
    return entry
  }
}
