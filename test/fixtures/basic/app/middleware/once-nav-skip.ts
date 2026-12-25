export default defineNuxtRouteMiddleware(async () => {
  const nuxtApp = useNuxtApp()
  if (import.meta.client && nuxtApp.isHydrating && nuxtApp.payload.serverRendered) {
    return
  }
  const counter = useState('once-mw-skip', () => 0)
  await callOnce('once-mw-skip', () => {
    counter.value++
  }, { mode: 'navigation' })
})
