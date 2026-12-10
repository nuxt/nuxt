export default defineEventHandler(async () => ({
  globalFetchPatched: globalThis.fetch === useNitroApp().localFetch,
  internal: await $fetch('/api/hello'),
}))
