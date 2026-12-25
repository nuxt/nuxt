export default defineNuxtRouteMiddleware(async () => {
  const counter = useState('once-mw', () => 0)
  await callOnce('once-mw-nav', () => {
    counter.value++
  }, { mode: 'navigation' })
})
