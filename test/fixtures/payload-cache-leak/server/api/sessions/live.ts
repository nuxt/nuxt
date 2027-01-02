import { defineEventHandler, getSession } from 'nuxt/server'
import { sessionConfig } from '../../utils/session'

export default defineEventHandler(async event => (await getSession(event, sessionConfig)).data)
