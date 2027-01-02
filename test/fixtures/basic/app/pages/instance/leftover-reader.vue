<script setup lang="ts">
const id = String(useRoute().query.id)
const round = getLeftoverRound(id)

async function waitForMiddleware () {
  round.waiting.resolve()
  await round.resumed.promise
}

const users = useState<Array<string | null | undefined>>('users', () => [])

if (id === 'handler') {
  await useAsyncData('leftover-handler', async () => {
    await waitForMiddleware()
    users.value.push(tryUseNuxtApp() ? useRequestHeader('x-user') : null)
    return true
  })
} else {
  const readUser = () => { users.value.push(useRequestHeader('x-user')) }
  await useFetch('/api/error', {
    retry: 1,
    retryStatusCodes: [400],
    onRequest: readUser,
    onResponse: [waitForMiddleware, readUser],
    onResponseError: readUser,
  })
}

round.read.resolve()
</script>

<template>
  <div />
</template>
