export default defineNuxtPlugin(async () => {
  if (useRoute().path !== '/once-nav-mw') {
    return
  }
  const counter = useState('once-plugin-mw', () => 0)
  await callOnce('once-plugin-mw', () => {
    counter.value++
  }, { mode: 'navigation' })
})
