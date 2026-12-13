import { getVueFeatureFlags } from '@nuxt/kit/internal'

import VueSSRClientPlugin from '../plugins/vue/client.ts'
import VueSSRServerPlugin from '../plugins/vue/server.ts'
import type { WebpackConfigContext } from '../utils/config.ts'

import { VueLoaderPlugin, builder, vueLoader, vueModuleIdentifierLoader, webpack } from '../builder.ts'

export function vue (ctx: WebpackConfigContext) {
  // ensure the Vue loader is always the first plugin, regardless of plugin ordering.
  ctx.nuxt.hooks.hookOnce(`${builder}:config`, () => {
    ctx.nuxt.hook(`${builder}:configResolved`, () => {
      ctx.config.plugins!.unshift(
        // @ts-expect-error de-default vue-loader
        new (VueLoaderPlugin.default
          || VueLoaderPlugin)(),
      )
    })
  })

  ctx.config.module!.rules!.push({
    test: /\.vue$/i,
    loader: vueLoader,
    options: { ...ctx.userConfig.loaders.vue, isServerBuild: ctx.isServer },
  })

  if (ctx.isClient) {
    ctx.config.plugins!.push(new VueSSRClientPlugin(ctx.nuxt))
  } else {
    ctx.config.plugins!.push(new VueSSRServerPlugin())

    ctx.config.module!.rules!.push({
      test: /\.vue$/i,
      enforce: 'post',
      use: [{
        loader: vueModuleIdentifierLoader,
        options: { srcDir: ctx.nuxt.options.srcDir },
      }],
    })
  }

  ctx.config.plugins!.push(new webpack.DefinePlugin(getVueFeatureFlags(ctx.nuxt)))
}
