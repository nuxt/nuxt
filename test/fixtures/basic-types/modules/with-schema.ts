import { defineNuxtModule } from 'nuxt/kit'
import { z } from 'zod'

export default defineNuxtModule({
  meta: {
    name: 'with-schema-module',
    configKey: 'withSchemaModule',
  },
  schema: z.object({
    enabled: z.boolean().default(true),
    timeout: z.union([z.number(), z.string()]).transform(Number).default(1000),
  }),
  setup () {},
})
