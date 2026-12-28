import type { Plugin } from 'postcss'

const componentRoot = (_opts = {}): Plugin => {
  return {
    postcssPlugin: 'custom-postcss-plugin',
  }
}
componentRoot.postcss = true

export default componentRoot
