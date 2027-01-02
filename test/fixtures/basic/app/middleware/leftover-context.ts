export default defineNuxtRouteMiddleware(async (to) => {
  const round = getLeftoverRound(String(to.query.id))
  await round.waiting.promise
  setTimeout(round.resumed.resolve)
  await round.read.promise
})
