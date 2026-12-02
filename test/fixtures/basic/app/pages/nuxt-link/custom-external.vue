<script setup lang="ts">
const MyLink = defineNuxtLink({
  componentName: 'MyLink',
})
</script>

<template>
  <div>
    <div>
      <MyLink to="https://thehackernews.com/2024/01/urgent-upgrade-gitlab-critical.html">
        Implicit external links should be respected
      </MyLink>
    </div>
    <div>
      <NuxtLink
        :to="{ path: 'https://thehackernews.com/2024/01/urgent-upgrade-gitlab-critical.html' }"
        external
      >
        External links within route objects should be respected
      </NuxtLink>
    </div>
    <div>
      <MyLink
        :to="{ path: '/missing-page' }"
        external
      >
        External links within route objects of a custom link should be respected
      </MyLink>
    </div>
    <div>
      <MyLink
        to="/missing-page"
        external
      >
        External links of a custom link should be respected
      </MyLink>
    </div>
    <div>
      <NuxtLink
        custom
        to="https://google.com"
        external
      >
        <template #default="{ navigate }">
          <button @click="navigate()">
            Using navigate() with external link should work
          </button>
        </template>
      </NuxtLink>
    </div>
  </div>
</template>
