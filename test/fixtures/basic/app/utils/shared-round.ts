interface Round {
  joined: PromiseWithResolvers<void>
  shared: PromiseWithResolvers<void>
}

const rounds = new Map<string, Round>()

function getRound (id: string): Round {
  let round = rounds.get(id)
  if (!round) {
    round = { joined: Promise.withResolvers(), shared: Promise.withResolvers() }
    rounds.set(id, round)
  }
  return round
}

function delay (promise: Promise<void>, hops: number): Promise<void> {
  for (let i = 0; i < hops; i++) {
    promise = promise.then(() => {})
  }
  return promise
}

/** Joins round `id` first, before {@link joinSharedRound}. */
export function awaitSharedRound (id: string, hops: number): Promise<void> {
  const round = getRound(id)
  round.joined.resolve()
  return delay(round.shared.promise.catch(() => {}), hops)
}

/** Waits until round `id` has been joined by {@link awaitSharedRound}. */
export async function waitForSharedRound (id: string): Promise<void> {
  await Promise.race([
    getRound(id).joined.promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`round ${id} was never joined`)), 10_000)),
  ])
}

/** Joins round `id` after {@link awaitSharedRound}, and settles it on the next timer tick. */
export function joinSharedRound (id: string, hops: number, reject = false): Promise<void> {
  const round = getRound(id)
  setTimeout(() => {
    rounds.delete(id)
    if (reject) {
      round.shared.reject(new Error(`round ${id} rejected`))
    } else {
      round.shared.resolve()
    }
  })
  return delay(round.shared.promise, hops)
}
