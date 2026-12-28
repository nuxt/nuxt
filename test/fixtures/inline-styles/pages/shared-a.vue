<template>
  <main class="shared-a">
    shared a
    <SharedBox class="shared-a-override" />
  </main>
</template>

<style scoped>
.shared-a-override {
  --inline-shared-a-token: shared-a;
}
</style>
