type Reducer = (data: any) => any

/**
 * Create a payload reducer that is only called with objects and functions, and only those `matches` accepts.
 *
 * Every reducer is called for every value in a payload, so they all come from here: the engine can only inline
 * that call while each reducer is an instance of the same function.
 */
export function createPayloadReducer (reduce: Reducer, matches?: (data: object) => boolean): Reducer {
  return data => (typeof data === 'object' ? data !== null : typeof data === 'function') && (!matches || matches(data)) && reduce(data)
}
