import { expect, it, vi } from 'vitest'
import { toNativeRuntime } from '../src/plugins/ssr-external-resolve.ts'
import { isNativeRuntimeFile } from '../src/utils/native-runtime.ts'

vi.mock('../src/utils/native-runtime.ts', () => ({ isNativeRuntimeFile: vi.fn(() => false) }))

it.each([
  ['/@fs/C:/app/node_modules/nuxt/dist/a.mjs', 'C:/app/node_modules/nuxt/dist/a.mjs'],
  ['/@fs/app/node_modules/nuxt/dist/a.mjs', '/app/node_modules/nuxt/dist/a.mjs'],
])('reads %s from %s', (id, file) => {
  toNativeRuntime(id)
  expect(isNativeRuntimeFile).toHaveBeenLastCalledWith(file)
})
