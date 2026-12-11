import { useServerHooks } from 'nuxt/server'

export default () => {
  if (!import.meta.dev) { return }
  useServerHooks().hook('error', (error) => {
    // TODO: somehow add error logging assertion to @nuxt/test-utils
    if (error.message?.includes('Cannot set headers after they are sent to the client')) {
      process.exit(1)
    }
  })
}
