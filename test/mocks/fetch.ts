function unmocked (): never {
  throw new Error('`#build/fetch` is not available in unit tests: mock it with `vi.mock(\'#build/fetch\')`.')
}

export const $fetch = Object.assign(unmocked, { raw: unmocked, native: unmocked, create: unmocked })
