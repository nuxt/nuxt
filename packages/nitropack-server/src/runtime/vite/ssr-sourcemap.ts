import type { NitroApp } from 'nitropack/types'
import { getCode, getCompiledPosition } from './runner.ts'

export default (nitroApp: NitroApp): void => {
  nitroApp.ssrSourceMaps = { getCode, getCompiledPosition }
}
