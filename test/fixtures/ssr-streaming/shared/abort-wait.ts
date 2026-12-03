export interface AbortWaitState {
  waiting: boolean
  status?: number
  release?: () => void
}

declare global {
  // shared by the page and the server middleware, which can be bundled apart
  var __abortWaitStates: Map<string, AbortWaitState> | undefined
}

export function useAbortWaitState (id: string): AbortWaitState {
  const states = globalThis.__abortWaitStates ||= new Map()
  let state = states.get(id)
  if (!state) {
    state = { waiting: false }
    states.set(id, state)
  }
  return state
}
