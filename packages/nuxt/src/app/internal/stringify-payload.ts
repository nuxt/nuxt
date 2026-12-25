import { stringify } from 'devalue'

export class SparseArrayError extends Error {
  constructor () {
    super('Cannot stringify a sparse array')
  }
}

const options: Parameters<typeof stringify>[2] = {
  operations: {
    // devalue only calls this once it reaches a hole, so dense arrays are not checked twice
    indicesOf () {
      throw new SparseArrayError()
    },
  },
}

function reduceRegExp (data: unknown): [source: string, flags: string] | false {
  return typeof data === 'object' && Object.prototype.toString.call(data) === '[object RegExp]' && [(data as RegExp).source, (data as RegExp).flags]
}

export function stringifyPayload (data: unknown, reducers: Record<string, (data: any) => any> | undefined): string {
  // `RegExp` is last, as the first reducer that matches is used and an app can have its own for a subclass
  return stringify(data, { ...reducers, RegExp: reducers?.RegExp ?? reduceRegExp }, options)
}
