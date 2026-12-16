<template>
  <div>
    <p id="entered">
      {{ entered }}
    </p>
    <p id="leave-attempts">
      {{ leaveAttempts }}
    </p>
    <NuxtLink
      id="to-index"
      to="/"
    >
      Home
    </NuxtLink>
  </div>
</template>

<script>
export default {
  beforeRouteEnter (_to, _from, next) {
    next((vm) => { vm.entered = true })
  },
  beforeRouteLeave () {
    this.leaveAttempts++
    return this.leaveAttempts > 1
  },
  data: () => ({ entered: false, leaveAttempts: 0 }),
}
</script>
