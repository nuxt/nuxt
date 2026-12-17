export async function probe () {
  const legacy = await $fetch('/api/module-legacy')
  legacy satisfies { legacy?: unknown }
  // @ts-expect-error typed from the `.mjs` handler rather than as `any`
  legacy satisfies number
}
