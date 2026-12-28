<script setup lang="ts">
const count = ref(0)
const again = ref(false)
const late = ref(false)
</script>

<template>
  <div>
    <button
      id="forwarded-again"
      @click="again = true"
    >
      again
    </button>
    <button
      id="forwarded-late"
      @click="late = !late"
    >
      late
    </button>
    <div id="forwarded-slots">
      <ForwardedSlotsOuter>
        <button
          class="forwarded-inc"
          @click="count++"
        >
          page {{ count }}
        </button>
        <template #scoped="{ label }">
          <b>{{ label }} {{ count }}</b>
        </template>
        <template #deep="{ label }">
          <b>{{ label }} {{ count }}</b>
        </template>
        <template #item="{ item }">
          <b>item {{ item }} {{ count }}</b>
        </template>
        <template #client>
          <b>client {{ count }}</b>
        </template>
        <template #link>
          <b>link {{ count }}</b>
        </template>
        <template
          v-if="late"
          #unfilled
        >
          <button @click="count++">
            late {{ count }}
          </button>
        </template>
        <template #teleported>
          <button @click="count++">
            page {{ count }}
          </button>
        </template>
      </ForwardedSlotsOuter>
    </div>
    <div id="forwarded-slots-again">
      <ForwardedSlotsOuter v-if="again">
        again {{ count }}
      </ForwardedSlotsOuter>
    </div>
  </div>
</template>
