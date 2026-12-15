import { defineParamParser, miss } from 'vue-router/experimental'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const parser = defineParamParser({
  get: (value: string) => DATE_RE.test(value) ? new Date(`${value}T00:00:00Z`) : miss(),
  set: (value: Date) => value.toISOString().slice(0, 10),
})
