import { defineEventHandler, readBody } from 'nuxt/server'

export default defineEventHandler(async event => ({ echoed: await readBody(event) }))
