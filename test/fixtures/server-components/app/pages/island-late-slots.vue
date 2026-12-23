<script setup lang="ts">
const open = ref(false)
const count = ref(0)
</script>

<template>
  <div>
    <ServerSlots>
      <button
        id="late-slot-count"
        @click="count++"
      >
        page {{ count }}
      </button>
      <template
        v-if="open"
        #unused
      >
        <button
          id="late-slot"
          @click="count++"
        >
          late {{ count }}
        </button>
      </template>
      <template
        v-if="open"
        #in-client
      >
        <span id="late-slot-in-client">late in client {{ count }}</span>
      </template>
    </ServerSlots>
    <button
      id="late-slot-toggle"
      @click="open = !open"
    >
      Toggle
    </button>
  </div>
</template>
