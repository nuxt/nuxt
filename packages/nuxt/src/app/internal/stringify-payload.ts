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

export function stringifyPayload (data: unknown, reducers: Record<string, (data: any) => any> | undefined): string {
  return stringify(data, reducers, options)
}
