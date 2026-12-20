import type { ServerResponse } from 'node:http'

export interface HeaderSnapshot {
  values: Map<string, string>
  cookies: string[]
}

export function snapshotHeaders (headers: Headers): HeaderSnapshot {
  const values = new Map<string, string>()
  for (const [name, value] of headers) {
    if (name !== 'set-cookie') {
      values.set(name, value)
    }
  }
  return { values, cookies: headers.getSetCookie?.() ?? [] }
}

/**
 * Revert `Headers` back to a snapshot taken before a listener whose body replacement was
 * dropped, so its discarded header writes do not leak onto the response or later listeners.
 */
export function restoreHeaders (snapshot: HeaderSnapshot, target: Headers): void {
  for (const name of [...target.keys()]) {
    if (name !== 'set-cookie' && !snapshot.values.has(name)) {
      target.delete(name)
    }
  }

  for (const [name, value] of snapshot.values) {
    if (target.get(name) !== value) {
      target.set(name, value)
    }
  }

  const currentCookies = target.getSetCookie?.() ?? []
  if (currentCookies.join('\n') !== snapshot.cookies.join('\n')) {
    target.delete('set-cookie')
    for (const cookie of snapshot.cookies) {
      target.append('set-cookie', cookie)
    }
  }
}

type NodeHeaderValue = number | string | string[]

export interface NodeResponseSnapshot {
  values: Map<string, NodeHeaderValue>
  sendDate: boolean
  statusCode: number
  statusMessage: string
}

export function getNodeResponse (event: unknown): ServerResponse | undefined {
  const raw = (event as { req?: { runtime?: { node?: { res?: ServerResponse } } } } | undefined)?.req?.runtime?.node?.res
  return raw && typeof raw.getHeaders === 'function' && typeof raw.setHeader === 'function' && typeof raw.removeHeader === 'function'
    ? raw
    : undefined
}

export function snapshotNodeResponse (res: ServerResponse): NodeResponseSnapshot {
  const values = new Map<string, NodeHeaderValue>()
  for (const [name, value] of Object.entries(res.getHeaders())) {
    if (value !== undefined) {
      values.set(name, Array.isArray(value) ? [...value] : value)
    }
  }
  return {
    values,
    sendDate: res.sendDate,
    statusCode: res.statusCode,
    statusMessage: res.statusMessage,
  }
}

/**
 * Revert an unsent Node `ServerResponse` back to its pre-listener header and status state,
 * since `event.node.res` mirrors writes directly onto it in addition to `event.res.headers`.
 */
export function restoreNodeResponse (snapshot: NodeResponseSnapshot, res: ServerResponse): void {
  for (const name of Object.keys(res.getHeaders())) {
    if (!snapshot.values.has(name)) {
      res.removeHeader(name)
    }
  }

  for (const [name, value] of snapshot.values) {
    res.setHeader(name, Array.isArray(value) ? [...value] : value)
  }

  res.sendDate = snapshot.sendDate
  res.statusCode = snapshot.statusCode
  res.statusMessage = snapshot.statusMessage
}

export interface ResponseMutationRecorder {
  setTarget: (ops: Array<() => void> | undefined) => void
  restore: () => void
}

const kRecordBridgedNodeAppend = Symbol.for('nuxt.compat.recordBridgedNodeAppend')

/**
 * Run a bridged `event.node.res.appendHeader` as one atomic operation when a response
 * mutation recorder is active, so replay recomputes any Node-to-Web header seeding
 * against the restored baseline instead of freezing pre-rollback state.
 */
export function recordBridgedNodeAppend (event: unknown, apply: () => void): void {
  const record = typeof event === 'object' && event !== null
    ? (event as Record<symbol, unknown>)[kRecordBridgedNodeAppend]
    : undefined
  if (typeof record === 'function') {
    ;(record as (fn: () => void) => void)(apply)
  } else {
    apply()
  }
}

function findPropertyDescriptor (obj: object, key: PropertyKey): PropertyDescriptor | undefined {
  let current: object | null = obj
  while (current) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key)
    if (descriptor) {
      return descriptor
    }
    current = Object.getPrototypeOf(current)
  }
  return undefined
}

function patchMethod<T extends object, K extends keyof T> (
  obj: T,
  key: K,
  wrap: (original: (...args: any[]) => any) => (...args: any[]) => any,
  cleanups: Array<() => void>,
): void {
  const original = obj[key]
  if (typeof original !== 'function') {
    return
  }
  const ownDescriptor = Object.getOwnPropertyDescriptor(obj, key)
  Object.defineProperty(obj, key, {
    configurable: true,
    writable: true,
    enumerable: ownDescriptor?.enumerable ?? false,
    value: wrap(original as (...args: any[]) => any),
  })
  cleanups.push(() => {
    if (ownDescriptor) {
      Object.defineProperty(obj, key, ownDescriptor)
    } else {
      Reflect.deleteProperty(obj, key)
    }
  })
}

function patchProperty<T extends object, K extends keyof T> (
  obj: T,
  key: K,
  onSet: (value: T[K], apply: (val: T[K]) => void) => void,
  cleanups: Array<() => void>,
): void {
  const ownDescriptor = Object.getOwnPropertyDescriptor(obj, key)
  if (ownDescriptor && !ownDescriptor.configurable) {
    return
  }
  const descriptor = ownDescriptor ?? findPropertyDescriptor(obj, key)
  const initialValue = obj[key]
  let backingValue = initialValue
  const hasAccessor = Boolean(descriptor && (descriptor.get || descriptor.set))
  const apply = (val: T[K]) => {
    if (hasAccessor) {
      descriptor!.set?.call(obj, val)
    } else {
      backingValue = val
    }
  }
  Object.defineProperty(obj, key, {
    configurable: true,
    enumerable: ownDescriptor ? ownDescriptor.enumerable : false,
    get () {
      return hasAccessor ? descriptor!.get?.call(obj) : backingValue
    },
    set (val: T[K]) {
      apply(val)
      onSet(val, apply)
    },
  })
  cleanups.push(() => {
    const finalValue = hasAccessor ? undefined : backingValue
    if (ownDescriptor) {
      Object.defineProperty(obj, key, ownDescriptor)
      if (!hasAccessor) {
        ;(obj as Record<PropertyKey, unknown>)[key] = finalValue
      }
    } else {
      Reflect.deleteProperty(obj, key)
      if (!hasAccessor && finalValue !== initialValue) {
        ;(obj as Record<PropertyKey, unknown>)[key] = finalValue
      }
    }
  })
}

/**
 * Record explicit mutating header and status operations on `eventRes` (and an optional Node
 * `ServerResponse`) so independent writes from later listeners can be replayed cleanly
 * onto a pre-replacement baseline if a pending body replacement is aborted.
 */
export function createResponseMutationRecorder (
  event: { res: { headers: Headers, status?: number, statusText?: string } },
  nodeRes: ServerResponse | undefined,
): ResponseMutationRecorder {
  let target: Array<() => void> | undefined
  let headerDepth = 0
  let nodeDepth = 0
  const cleanups: Array<() => void> = []
  const eventRes = event.res
  const headers = eventRes.headers

  const recordEvent = event as unknown as Record<symbol, unknown>
  const hadPreviousAppendRecorder = Object.hasOwn(recordEvent, kRecordBridgedNodeAppend)
  const previousAppendRecorder = recordEvent[kRecordBridgedNodeAppend]
  Reflect.defineProperty(recordEvent, kRecordBridgedNodeAppend, {
    configurable: true,
    writable: true,
    value: (apply: () => void) => {
      const currentTarget = target
      target = undefined
      try {
        apply()
      } finally {
        target = currentTarget
      }
      if (currentTarget) {
        currentTarget.push(() => {
          if (!nodeRes || !nodeRes.headersSent) {
            apply()
          }
        })
      }
    },
  })
  cleanups.push(() => {
    if (hadPreviousAppendRecorder) {
      Reflect.defineProperty(recordEvent, kRecordBridgedNodeAppend, { configurable: true, writable: true, value: previousAppendRecorder })
    } else {
      Reflect.deleteProperty(recordEvent, kRecordBridgedNodeAppend)
    }
  })

  patchMethod(headers, 'set', original => function (this: Headers, name: string, value: string) {
    const isTopLevel = headerDepth === 0
    headerDepth++
    let result: unknown
    try {
      result = original.call(this, name, value)
    } finally {
      headerDepth--
    }
    if (isTopLevel && target) {
      const key = String(name)
      const val = String(value)
      target.push(() => original.call(headers, key, val))
    }
    return result
  }, cleanups)

  patchMethod(headers, 'append', original => function (this: Headers, name: string, value: string) {
    const isTopLevel = headerDepth === 0
    headerDepth++
    let result: unknown
    try {
      result = original.call(this, name, value)
    } finally {
      headerDepth--
    }
    if (isTopLevel && target) {
      const key = String(name)
      const val = String(value)
      target.push(() => original.call(headers, key, val))
    }
    return result
  }, cleanups)

  patchMethod(headers, 'delete', original => function (this: Headers, name: string) {
    const isTopLevel = headerDepth === 0
    headerDepth++
    let result: unknown
    try {
      result = original.call(this, name)
    } finally {
      headerDepth--
    }
    if (isTopLevel && target) {
      const key = String(name)
      target.push(() => original.call(headers, key))
    }
    return result
  }, cleanups)

  for (const key of ['status', 'statusText'] as const) {
    patchProperty(eventRes, key, (val, apply) => {
      if (target) {
        target.push(() => apply(val))
      }
    }, cleanups)
  }

  if (nodeRes) {
    patchMethod(nodeRes, 'setHeader', original => function (this: ServerResponse, name: string, value: NodeHeaderValue) {
      const isTopLevel = nodeDepth === 0
      nodeDepth++
      let result: unknown
      try {
        result = original.call(this, name, value)
      } finally {
        nodeDepth--
      }
      if (isTopLevel && target) {
        const key = String(name)
        const val = Array.isArray(value) ? [...value] : value
        target.push(() => {
          if (!nodeRes.headersSent) {
            original.call(nodeRes, key, Array.isArray(val) ? [...val] : val)
          }
        })
      }
      return result
    }, cleanups)

    patchMethod(nodeRes, 'appendHeader', original => function (this: ServerResponse, name: string, value: string | string[]) {
      const isTopLevel = nodeDepth === 0
      nodeDepth++
      let result: unknown
      try {
        result = original.call(this, name, value)
      } finally {
        nodeDepth--
      }
      if (isTopLevel && target) {
        const key = String(name)
        const val = Array.isArray(value) ? [...value] : value
        target.push(() => {
          if (!nodeRes.headersSent) {
            original.call(nodeRes, key, Array.isArray(val) ? [...val] : val)
          }
        })
      }
      return result
    }, cleanups)

    patchMethod(nodeRes, 'setHeaders', original => function (this: ServerResponse, entries: Headers | Map<string, NodeHeaderValue>) {
      const isTopLevel = nodeDepth === 0
      nodeDepth++
      let result: unknown
      try {
        result = original.call(this, entries)
      } finally {
        nodeDepth--
      }
      if (isTopLevel && target) {
        const snapshotEntries: Array<[string, NodeHeaderValue]> = []
        const cookies: string[] = []
        for (const [name, value] of entries) {
          if (name.toLowerCase() === 'set-cookie') {
            cookies.push(...(Array.isArray(value) ? value.map(String) : [String(value)]))
          } else {
            snapshotEntries.push([name, Array.isArray(value) ? [...value] : value])
          }
        }
        if (cookies.length > 0) {
          snapshotEntries.push(['set-cookie', cookies])
        }
        target.push(() => {
          if (!nodeRes.headersSent) {
            original.call(nodeRes, new Map(snapshotEntries.map(([k, v]) => [k, Array.isArray(v) ? [...v] : v])))
          }
        })
      }
      return result
    }, cleanups)

    patchMethod(nodeRes, 'removeHeader', original => function (this: ServerResponse, name: string) {
      const isTopLevel = nodeDepth === 0
      nodeDepth++
      let result: unknown
      try {
        result = original.call(this, name)
      } finally {
        nodeDepth--
      }
      if (isTopLevel && target) {
        const key = String(name)
        target.push(() => {
          if (!nodeRes.headersSent) {
            original.call(nodeRes, key)
          }
        })
      }
      return result
    }, cleanups)

    for (const key of ['statusCode', 'statusMessage', 'sendDate'] as const) {
      patchProperty(nodeRes, key, (val, apply) => {
        if (target) {
          target.push(() => {
            if (!nodeRes.headersSent) {
              apply(val)
            }
          })
        }
      }, cleanups)
    }
  }

  return {
    setTarget (ops) {
      target = ops
    },
    restore () {
      target = undefined
      for (let i = cleanups.length - 1; i >= 0; i--) {
        cleanups[i]!()
      }
      cleanups.length = 0
    },
  }
}
