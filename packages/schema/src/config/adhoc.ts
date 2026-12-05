import { defineResolvers } from '../utils/definition.ts'

export default defineResolvers({
  components: {
    $resolve: (val) => {
      if (Array.isArray(val)) {
        return { dirs: val }
      }
      if (val === false) {
        return { dirs: [] }
      }
      return {
        dirs: [{ path: '~/components/global', global: true }, '~/components'],
        ...typeof val === 'object' ? val : {},
      }
    },
  },

  imports: {
    autoImport: true,
    scan: true,
    global: false,
    polyfills: true,
    dirs: [],
    imports: [],
    presets: [],
    transform: {},
  },

  compiler: {
    scan: true,
  },

  pages: undefined,

  telemetry: undefined,

  devtools: {},
})
