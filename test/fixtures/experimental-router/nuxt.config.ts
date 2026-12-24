export default defineNuxtConfig({
  devtools: { enabled: false },
  compatibilityDate: 'latest',
  nitro: { prerender: { routes: ['/parent'] } },
})
