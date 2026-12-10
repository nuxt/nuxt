import { test as setup } from '@playwright/test'

setup('select the nitropack server builder', () => {
  // projects that depend on this one start their workers with this environment
  process.env.TEST_NITRO_MAJOR = '2'
})
