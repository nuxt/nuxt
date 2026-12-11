import { z } from 'zod'

export default defineNuxtConfig({
  appConfig: {
    theme: z.object({ primary: z.string().default('green'), dark: z.boolean().default(false) }),
  },
})
