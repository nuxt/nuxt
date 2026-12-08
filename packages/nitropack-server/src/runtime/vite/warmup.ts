import { viteDevOptions } from './client.ts'
import runner from './runner.ts'

// evaluates module bodies only: the entry is not called, so no plugin, component or route
// code runs. A failure here is left for the first render to surface.
export default (): void => {
  if (viteDevOptions.warmupPath) {
    setTimeout(() => runner.import(viteDevOptions.warmupPath!).catch(() => {}), 0)
  }
}
