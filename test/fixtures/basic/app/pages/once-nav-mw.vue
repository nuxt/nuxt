<script setup>
definePageMeta({
  middleware: [
    defineNuxtRouteMiddleware(async (to) => {
      const mwCounter = useState('once-mw', () => 0)
      await callOnce('once-mw-nav', () => {
        mwCounter.value++
      }, { mode: 'navigation' })

      const pluginCounter = useState('once-plugin-mw', () => 0)
      await callOnce('once-plugin-mw', () => {
        pluginCounter.value++
      }, { mode: 'navigation' })

      if (import.meta.server && to.query.redirect) {
        useResponseHeader('x-once-redir').value = String(mwCounter.value)
        if (to.query.redirect === '1') {
          return navigateTo('/once-nav-mw?redirect=2')
        }
      }

      const nuxtApp = useNuxtApp()
      if (import.meta.client && nuxtApp.isHydrating && nuxtApp.payload.serverRendered) {
        return
      }
      const skipCounter = useState('once-mw-skip', () => 0)
      await callOnce('once-mw-skip', () => {
        skipCounter.value++
      }, { mode: 'navigation' })
    }),
  ],
})

const mwCounter = useState('once-mw', () => 0)
const pluginCounter = useState('once-plugin-mw', () => 0)
const skipCounter = useState('once-mw-skip', () => 0)
</script>

<template>
  <div>
    <div>once-nav-mw.vue</div>
    <div>once-mw: {{ mwCounter }}</div>
    <div>once-plugin-mw: {{ pluginCounter }}</div>
    <div>once-mw-skip: {{ skipCounter }}</div>
    <NuxtLink
      id="once-nav-next"
      to="/once-nav-mw?n=1"
    >
      next
    </NuxtLink>
  </div>
</template>
