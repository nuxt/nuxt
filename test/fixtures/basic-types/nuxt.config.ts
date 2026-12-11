/// <reference path="./config-types.ts" />

import { addTypeTemplate, installModule, updateAppConfig } from 'nuxt/kit'
import { z } from 'zod'
import { typescriptBundlerResolution, withMatrix } from '../../matrix.ts'

export default withMatrix({
  extends: [
    './extends/node_modules/foo',
  ],
  theme: './extends/bar',
  modules: [
    'hook-augmenting-module',
    function () {
      addTypeTemplate({
        filename: 'test.d.ts',
        getContents: () => 'declare type Fromage = "cheese"',
      }, { nuxt: true, nitro: true, node: true })
      function _test () {
        installModule('~~/modules/example', {
          typeTest (val) {
            // @ts-expect-error module type defines val as boolean
            const b: string = val
            return !!b
          },
        })
      }
    },
    './modules/test',
    function () {
      updateAppConfig({
        someThing: z.object({ value: z.union([z.string(), z.literal(false)]).default('default') }),
      })
    },
    [
      '~~/modules/example',
      {
        typeTest (val) {
          // @ts-expect-error module type defines val as boolean
          const b: string = val
          return !!b
        },
      },
    ],
    function (_options, nuxt) {
      nuxt.hook('pages:extend', (pages) => {
        pages.push({
          name: 'internal-async-parent',
          path: '/internal-async-parent',
        })
      })
    },
  ],
  app: {
    head: {
      // @ts-expect-error Promises are not allowed
      title: Promise.resolve('Nuxt Fixture'),
      // @ts-expect-error Functions are not allowed
      titleTemplate: title => 'test',
      meta: [
        {
          // Allows unknown property
          property: 'og:thing',
          content: '1234567890',
        },
      ],
    },
    pageTransition: {
      // @ts-expect-error Functions are not allowed
      onBeforeEnter: el => console.log(el),
    },
  },
  // the type tests use the legacy route names
  router: {
    options: { legacyRouteNames: true },
  },
  appConfig: {
    fromNuxtConfig: true,
    userConfig: z.union([z.literal(123), z.literal(456)]).default(123).meta({ description: 'This is an example app config defined in a schema' }),
    theme: { primary: 'blue' },
    themed: {
      colors: { primary: 'blue', neutral: 'gray' },
      slots: { root: '', body: '' },
    },
    nested: {
      val: 1,
    },
  },
  runtimeConfig: {
    baseURL: '',
    baseAPIToken: '',
    privateConfig: 'secret_key',
    public: {
      ids: [1, 2, 3],
      needsFallback: undefined,
      testConfig: 123,
    },
  },
  routeRules: {
    '/param': {
      redirect: '/param/1',
    },
    '/layout': {
      appLayout: 'custom',
    },
  },
  future: {
    typescriptBundlerResolution,
  },
  experimental: {
    // this fixture asserts the fully typed surface, including that an unregistered path is rejected
    strictRouteTypes: true,
    nitroAutoImports: true,
    appManifest: true,
  },
  nitro: {
  },
  telemetry: false, // for testing telemetry types - it is auto-disabled in tests
  hooks: {
    'prepare:types' ({ tsConfig }) {
      tsConfig.include = tsConfig.include!.filter(i => i !== '../../../../**/*')
    },
    'my-module:augmented-hook' (payload) {
      // Augmented inline by `modules/example.ts`. Sanity check that hook keys
      // augmented from a workspace-module file in the same TS program are
      // accepted by `defineNuxtConfig`.
      payload.message.toUpperCase()
    },
    'hook-augmenting-module:ping' (payload) {
      // Augmented by `_local-modules/hook-augmenting-module/types.d.mts`,
      // which enters the program through `<reference types="hook-augmenting-module" />`
      // generated into `.nuxt/nuxt*.d.ts`.
      const _: number = payload.value
    },
  },
  // `config` only, which is enough to auto-import the nitro v2 cached handler helpers
  nitroLegacy: { imports: false, h3: false, specifiers: false, runtimeConfig: false },
})
