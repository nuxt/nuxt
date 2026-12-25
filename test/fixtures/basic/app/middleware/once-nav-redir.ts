export default defineNuxtRouteMiddleware(async (to) => {
  const counter = useState('once-redir', () => 0)
  await callOnce('once-redir', () => {
    counter.value++
  }, { mode: 'navigation' })
  if (to.path === '/navigate-once-redir') {
    return navigateTo('/navigate-once-redir-dest')
  }
})
