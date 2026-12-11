<template>
  <div>
    <h1>dynamic-routes-index</h1>
    <NuxtLink :to="{ name: 'runtime', params: { id: '42' } }">runtime 42</NuxtLink>
  </div>
</template>
