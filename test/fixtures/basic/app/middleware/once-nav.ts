export default defineNuxtRouteMiddleware(async () => {
  const counter = useState('once-middleware', () => 0)
  await callOnce('once-middleware', () => { counter.value++ }, { mode: 'navigation' })
})
