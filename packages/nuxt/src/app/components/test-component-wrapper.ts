import { defineComponent, h } from 'vue'
import type { DefineSetupFnComponent } from 'vue'
import { parseQuery } from '#build/pages'
import { isAbsolute, relative, resolve } from 'pathe'
import { renderDiagnostics } from '../diagnostics/render'
import { devRootDir } from '#build/nuxt.config.mjs'

const testComponentWrapper = (url: string, componentLoaders: Record<string, () => Promise<any>> = {}): DefineSetupFnComponent<{}> => defineComponent({
  name: 'NuxtTestComponentWrapper',
  inheritAttrs: false,
  async setup (props, { attrs }) {
    const query = parseQuery(new URL(url, 'http://localhost').search)
    const propsValue = query.props?.[0]
    let urlProps: Record<string, any> = {}
    if (propsValue) {
      try {
        const parsedProps = JSON.parse(propsValue)
        if (parsedProps && typeof parsedProps === 'object') {
          urlProps = parsedProps
        }
      } catch {
        // ignore invalid JSON props in test wrapper
      }
    }
    const path = resolve(query.path?.[0] as string)
    const rel = relative(devRootDir, path)
    if (rel.startsWith('..') || isAbsolute(rel)) {
      throw renderDiagnostics.NUXT_E4008({ path })
    }
    const loader = componentLoaders[path]
    // Vite's module runner resolves a specifier without a leading `/` (a Windows drive path) as a package
    const id = path.startsWith('/') ? path : `/@fs/${path}`
    const comp = await (loader ? loader() : import(/* @vite-ignore */ id)).then(r => r.default)
    return () => [
      h('div', 'Component Test Wrapper for ' + path),
      h('div', { id: 'nuxt-component-root' }, [
        h(comp, { ...attrs, ...props, ...urlProps }),
      ]),
    ]
  },
}) as unknown as DefineSetupFnComponent<{}>

export default testComponentWrapper
