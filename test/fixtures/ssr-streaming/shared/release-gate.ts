export interface ReleaseGate {
  waiting: boolean
  status?: number
  release?: () => void
}

declare global {
  // shared by the app and the server routes, which can be bundled apart
  var __releaseGates: Map<string, ReleaseGate> | undefined
}

export function useReleaseGate (id: string): ReleaseGate {
  const gates = globalThis.__releaseGates ||= new Map()
  let gate = gates.get(id)
  if (!gate) {
    gate = { waiting: false }
    gates.set(id, gate)
  }
  return gate
}

/** Wait until the test releases the gate, or for 10 seconds at most. */
export function waitForRelease (id: string): Promise<void> {
  const gate = useReleaseGate(id)
  gate.waiting = true
  return new Promise<void>((resolve) => {
    gate.release = resolve
    setTimeout(resolve, 10_000)
  })
}
