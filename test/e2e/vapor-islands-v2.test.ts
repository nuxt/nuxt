import { version as vueVersion } from 'vue'
import { expect, fixtureDir, test } from './test-utils'

const [major = 0, minor = 0] = vueVersion.split('.').map(Number)
const supportsVapor = major > 3 || (major === 3 && minor >= 6)

test.describe.configure({ mode: 'serial' })
test.skip(!supportsVapor, `vapor mode requires vue 3.6+ (found ${vueVersion})`)

test.use({
  nuxt: {
    rootDir: fixtureDir('vapor'),
    nuxtConfig: {
      experimental: {
        componentIslands: 'v2',
      },
    },
  },
})

test.describe('vapor interop with islands v2', () => {
  test.afterEach(({ page }) => {
    expect(page).toHaveNoErrorsOrWarnings()
  })

  test('server component with slot renders alongside a vapor sibling', async ({ page, goto, builder }) => {
    test.skip(builder !== 'vite', 'islands v2 requires the Vite builder')
    await goto('/island')
    await expect(page.getByTestId('server-box-text')).toHaveText('server box')
    await expect(page.getByTestId('island-slot-content')).toHaveText('island slot')
    await expect(page.getByTestId('vapor-counter-label')).toHaveText('vapor sibling of island')
    await page.getByTestId('vapor-counter-button').click()
    await expect(page.getByTestId('vapor-counter-button')).toHaveText('count is 1')
  })

  test('hydrates a vapor v-load-client component and interactive slot inside an island v2', async ({ page, goto, builder }) => {
    test.skip(builder !== 'vite', 'islands v2 requires the Vite builder')
    await goto('/island-v2')
    await expect(page.getByTestId('server-with-vapor-label')).toHaveText('v2 server')
    await expect(page.getByTestId('server-slot-fallback')).toHaveText('fallback text')

    const islandCounter = page.getByTestId('server-with-vapor-client').getByTestId('vapor-counter-button')
    await expect(islandCounter).toHaveText('count is 0')
    await islandCounter.click()
    await expect(islandCounter).toHaveText('count is 1')

    const slotBtn = page.getByTestId('island-v2-slot-button')
    await expect(slotBtn).toHaveText('slot count is 0')
    await slotBtn.click()
    await expect(slotBtn).toHaveText('slot count is 1')
  })

  test('renders and hydrates an island v2 with vapor client component and slot inside a vapor page', async ({ page, goto, builder }) => {
    test.skip(builder !== 'vite', 'islands v2 requires the Vite builder')
    await goto('/vapor-island-v2')
    await expect(page.getByTestId('server-with-vapor-label')).toHaveText('v2 in vapor page')
    await expect(page.getByTestId('server-slot-fallback')).toHaveText('fallback text')

    const islandCounter = page.getByTestId('server-with-vapor-client').getByTestId('vapor-counter-button')
    await expect(islandCounter).toHaveText('count is 0')
    await islandCounter.click()
    await expect(islandCounter).toHaveText('count is 1')

    const slotBtn = page.getByTestId('vapor-page-island-slot-button')
    await expect(slotBtn).toHaveText('vapor slot count is 0')
    await slotBtn.click()
    await expect(slotBtn).toHaveText('vapor slot count is 1')
  })
})
