interface LeftoverRound {
  waiting: PromiseWithResolvers<void>
  resumed: PromiseWithResolvers<void>
  read: PromiseWithResolvers<void>
}

const rounds = new Map<string, LeftoverRound>()

export function getLeftoverRound (id: string): LeftoverRound {
  let round = rounds.get(id)
  if (!round) {
    round = { waiting: Promise.withResolvers(), resumed: Promise.withResolvers(), read: Promise.withResolvers() }
    rounds.set(id, round)
  }
  return round
}
