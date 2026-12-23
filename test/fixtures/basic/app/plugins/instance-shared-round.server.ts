async function readAfterSharedRound (id: string, hops: number) {
  await joinSharedRound(id, hops)
  const route = useRoute().path
  return { user: useRequestHeader('x-user'), route }
}

export default defineNuxtPlugin(async (nuxtApp) => {
  const url = new URL(nuxtApp.ssrContext!.url, 'http://localhost')
  if (url.pathname !== '/instance/shared-plugin') { return }

  const id = url.searchParams.get('id')!
  const hops = Number(url.searchParams.get('hops') || 0)
  await waitForSharedRound(id)

  if (url.searchParams.get('mode') === 'nested') {
    nuxtApp.payload.data.nested = await readAfterSharedRound(id, hops)
    return
  }

  if (url.searchParams.get('mode') === 'rejected') {
    try {
      await joinSharedRound(id, hops, true)
    } catch {
      nuxtApp.payload.data.rejected = { user: useRequestHeader('x-user'), route: useRoute().path }
    }
    return
  }

  await joinSharedRound(id, hops)
  nuxtApp.payload.data.direct = { user: useRequestHeader('x-user'), route: useRoute().path }
})
