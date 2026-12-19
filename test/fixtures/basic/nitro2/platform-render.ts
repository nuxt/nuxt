export default defineEventHandler(async () => {
  const res = await useNitroApp().localFetch('/request-context', {
    headers: { accept: 'text/html' },
    context: { _platform: { marker: 'forwarded' } },
  })
  return res.text()
})
