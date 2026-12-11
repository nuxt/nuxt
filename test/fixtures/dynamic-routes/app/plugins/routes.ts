import type { EXPERIMENTAL_ResolverDynamic } from 'vue-router/experimental'

export default defineNuxtPlugin(() => {
  const resolver = useRouter().options.resolver as unknown as EXPERIMENTAL_ResolverDynamic
  resolver.addRoute({
    name: 'runtime',
    path: '/runtime/:id',
    components: { default: () => import('~/extra/runtime.vue') },
  })
})
