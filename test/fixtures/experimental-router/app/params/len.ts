import { defineParamParser } from 'vue-router/experimental'

export const parser = defineParamParser({
  get: (value: string) => value.length,
  set: (value: number) => 'x'.repeat(value),
})
