export default defineNuxtRouteMiddleware(async () => {
  const counter = useState('once-plugin-mw', () => 0)
  await callOnce('once-plugin-mw', () => {
    counter.value++
  }, { mode: 'navigation' })
})
