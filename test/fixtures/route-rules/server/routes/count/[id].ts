import { defineEventHandler } from 'nuxt/server'

let count = 0

export default defineEventHandler(() => ({ count: ++count }))
