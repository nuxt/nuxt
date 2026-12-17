import type { EXPERIMENTAL_RouteRecordNormalized } from 'vue-router/experimental'

const mountedRecords = new WeakMap<EXPERIMENTAL_RouteRecordNormalized, number>()

export function trackRenderedRecord (record: EXPERIMENTAL_RouteRecordNormalized): () => void {
  mountedRecords.set(record, (mountedRecords.get(record) ?? 0) + 1)
  return () => {
    const count = (mountedRecords.get(record) ?? 0) - 1
    if (count > 0) {
      mountedRecords.set(record, count)
    } else {
      mountedRecords.delete(record)
    }
  }
}

export function isRecordRendered (record: EXPERIMENTAL_RouteRecordNormalized): boolean {
  return (mountedRecords.get(record) ?? 0) > 0
}
