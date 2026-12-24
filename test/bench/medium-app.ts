import { mkdir, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'pathe'

const components = ['Card', 'Badge', 'Button', 'Avatar', 'Price', 'Rating', 'Tabs', 'Breadcrumbs', 'Pagination', 'Alert', 'Hero', 'Feature', 'Testimonial', 'Faq', 'Newsletter', 'Stat', 'Chart', 'Table', 'Form', 'Input']

function component (name: string, index: number) {
  return `<script setup lang="ts">
const props = defineProps<{ label?: string, value?: number }>()
const open = ref(false)
const shown = computed(() => (props.value ?? 0) * ${index + 1})
</script>

<template>
  <div class="ui-${name.toLowerCase()}" @click="open = !open">
    <slot>{{ props.label ?? '${name}' }}</slot>
    <span v-if="open">{{ shown }}</span>
  </div>
</template>
`
}

interface PageOptions {
  title: string
  layout?: 'default' | 'auth' | 'dashboard'
  middleware?: string
  /** Script lines that set `data` and `heading`. */
  script?: string
  /** Template lines, after the heading. */
  body?: string
  /** Number of UI components the page renders. */
  ui?: number
  /** Whether the page is a parent that renders its children. */
  parent?: boolean
}

let uiOffset = 0
function page ({ title, layout, middleware, script, body = '', ui = 3, parent }: PageOptions) {
  const meta = [layout && layout !== 'default' && `layout: '${layout}'`, middleware && `middleware: '${middleware}'`].filter(Boolean)
  const used = Array.from({ length: ui }, (_, i) => components[(uiOffset + i) % components.length])
  uiOffset += ui
  return `<script setup lang="ts">
${meta.length ? `definePageMeta({ ${meta.join(', ')} })\n` : ''}${script ?? `const heading = '${title}'`}
useHead({ title: () => String(unref(heading)) })
</script>

<template>
  <section>
    <h1>{{ heading }}</h1>
${used.map((name, i) => `    <Ui${name} label="${title} ${i}" :value="${i}" />`).join('\n')}
${body}${parent ? '    <NuxtPage />\n' : ''}  </section>
</template>
`
}

const headerLinks = [
  `to="/"`,
  `to="/products"`,
  `to="/blog"`,
  `to="/docs"`,
  `to="/pricing"`,
  `to="/about"`,
  `to="/help"`,
  `to="/careers"`,
  `:to="{ name: 'account' }"`,
  `:to="{ name: 'dashboard' }"`,
  `to="/contact"`,
  `to="/changelog"`,
]

const footerLinks = [
  `:to="{ name: 'help-topic', params: { topic: 'shipping' } }"`,
  `:to="{ name: 'help-topic', params: { topic: 'returns' } }"`,
  `:to="{ name: 'docs-slug', params: { slug: 'legal/terms' } }"`,
  `:to="{ name: 'docs-slug', params: { slug: 'legal/privacy' } }"`,
  `to="/blog/tag/news"`,
  `to="/products/category/new"`,
  `to="/search?q=popular"`,
  `to="/login"`,
]

function navLinks (links: string[]) {
  return links.map((to, i) => `        <li><NuxtLink ${to}>link ${i}</NuxtLink></li>`).join('\n')
}

/** Server routes with stable data, like a small API. */
const api: Record<string, string> = {
  'products/index.get.ts': `export default defineEventHandler(() => Array.from({ length: 24 }, (_, i) => ({ id: i + 1, name: \`product \${i + 1}\`, price: 10 + i, rating: i % 5 })))\n`,
  'products/[id].get.ts': `export default defineEventHandler(event => ({ id: Number(getRouterParam(event, 'id')), name: \`product \${getRouterParam(event, 'id')}\`, price: 42, reviews: Array.from({ length: 8 }, (_, i) => ({ id: i, author: \`user \${i}\`, text: 'good product', rating: i % 5 })) }))\n`,
  'posts/index.get.ts': `export default defineEventHandler(() => Array.from({ length: 20 }, (_, i) => ({ slug: \`post-\${i}\`, title: \`post \${i}\`, tags: ['news', 'release', 'guide'].slice(0, i % 3 + 1) })))\n`,
  'posts/[slug].get.ts': `export default defineEventHandler(event => ({ slug: getRouterParam(event, 'slug'), title: \`post \${getRouterParam(event, 'slug')}\`, body: 'lorem ipsum '.repeat(80), comments: Array.from({ length: 12 }, (_, i) => ({ id: i, author: \`user \${i}\`, text: 'nice post' })) }))\n`,
  'orders/index.get.ts': `export default defineEventHandler(() => Array.from({ length: 15 }, (_, i) => ({ id: 100 + i, total: 20 * i, status: ['paid', 'shipped', 'delivered'][i % 3] })))\n`,
}

const pages: Record<string, PageOptions> = {
  'index.vue': {
    title: 'home',
    ui: 6,
    script: `const { data } = await useAsyncData('home-products', () => $fetch('/api/products'), { transform: products => products.slice(0, 6) })\nconst heading = 'home'`,
    body: `    <ul>
      <li v-for="product in data" :key="product.id">
        <NuxtLink :to="\`/products/\${product.id}\`">{{ product.name }}</NuxtLink>
      </li>
    </ul>
    <NuxtLink :to="{ name: 'blog' }">blog</NuxtLink>
`,
  },
  'about.vue': { title: 'about', ui: 4 },
  'pricing.vue': { title: 'pricing', ui: 5 },
  'contact.vue': { title: 'contact', ui: 2 },
  'search.vue': { title: 'search', script: `const route = useRoute()\nconst heading = computed(() => \`search \${route.query.q ?? ''}\`)` },
  'changelog/[[version]].vue': { title: 'changelog', script: `const route = useRoute()\nconst heading = computed(() => \`changelog \${route.params.version ?? 'latest'}\`)` },
  '[...slug].vue': { title: 'not found', ui: 1 },

  'products/index.vue': {
    title: 'products',
    script: `const { data } = await useAsyncData('products', () => $fetch('/api/products'))\nconst heading = 'products'`,
    body: `    <ul>
      <li v-for="product in data" :key="product.id">
        <NuxtLink :to="{ name: 'products-id', params: { id: product.id } }">{{ product.name }}</NuxtLink>
        <NuxtLink :to="\`/products/\${product.id}/reviews\`">reviews</NuxtLink>
        <span>{{ product.price }}</span>
      </li>
    </ul>
`,
  },
  'products/category/[category].vue': { title: 'category', script: `const route = useRoute()\nconst heading = computed(() => \`category \${route.params.category}\`)` },
  'products/[id].vue': {
    title: 'product',
    parent: true,
    script: `const route = useRoute()\nconst { data } = await useAsyncData(() => \`product-\${route.params.id}\`, () => $fetch(\`/api/products/\${route.params.id}\`))\nconst heading = computed(() => data.value?.name)`,
    body: `    <nav>
      <NuxtLink :to="{ name: 'products-id', params: { id: route.params.id } }">overview</NuxtLink>
      <NuxtLink :to="{ name: 'products-id-reviews', params: { id: route.params.id } }">reviews</NuxtLink>
      <NuxtLink :to="{ name: 'products-id-specs', params: { id: route.params.id } }">specs</NuxtLink>
    </nav>
`,
  },
  'products/[id]/index.vue': { title: 'product overview', ui: 2 },
  'products/[id]/reviews.vue': {
    title: 'reviews',
    ui: 2,
    script: `const route = useRoute()\nconst { data } = await useAsyncData(() => \`product-\${route.params.id}\`, () => $fetch(\`/api/products/\${route.params.id}\`))\nconst heading = 'reviews'`,
    body: `    <article v-for="review in data?.reviews" :key="review.id">
      <UiRating :value="review.rating" />
      <p>{{ review.text }}</p>
      <NuxtLink :to="\`/account/orders/\${review.id + 100}\`">{{ review.author }}</NuxtLink>
    </article>
`,
  },
  'products/[id]/specs.vue': { title: 'specs', ui: 2 },

  'blog/index.vue': {
    title: 'blog',
    script: `const { data } = await useAsyncData('posts', () => $fetch('/api/posts'))\nconst heading = 'blog'`,
    body: `    <article v-for="post in data" :key="post.slug">
      <NuxtLink :to="{ name: 'blog-slug', params: { slug: post.slug } }">{{ post.title }}</NuxtLink>
      <NuxtLink v-for="tag in post.tags" :key="tag" :to="\`/blog/tag/\${tag}\`">{{ tag }}</NuxtLink>
    </article>
`,
  },
  'blog/tag/[tag].vue': { title: 'tag', script: `const route = useRoute()\nconst heading = computed(() => \`tag \${route.params.tag}\`)` },
  'blog/[slug].vue': {
    title: 'post',
    parent: true,
    script: `const route = useRoute()\nconst { data } = await useAsyncData(() => \`post-\${route.params.slug}\`, () => $fetch(\`/api/posts/\${route.params.slug}\`))\nconst heading = computed(() => data.value?.title)`,
    body: `    <p>{{ data?.body }}</p>
    <NuxtLink :to="{ name: 'blog-slug-comments', params: { slug: route.params.slug } }">comments</NuxtLink>
`,
  },
  'blog/[slug]/index.vue': { title: 'post summary', ui: 1 },
  'blog/[slug]/comments.vue': {
    title: 'comments',
    ui: 1,
    script: `const route = useRoute()\nconst { data } = await useAsyncData(() => \`post-\${route.params.slug}\`, () => $fetch(\`/api/posts/\${route.params.slug}\`))\nconst heading = 'comments'`,
    body: `    <div v-for="comment in data?.comments" :key="comment.id">
      <UiAvatar :label="comment.author" />
      <p>{{ comment.text }}</p>
    </div>
`,
  },

  'account.vue': {
    title: 'account',
    middleware: 'auth',
    parent: true,
    body: `    <nav>
      <NuxtLink to="/account">overview</NuxtLink>
      <NuxtLink to="/account/profile">profile</NuxtLink>
      <NuxtLink to="/account/orders">orders</NuxtLink>
      <NuxtLink to="/account/security">security</NuxtLink>
      <NuxtLink to="/account/billing">billing</NuxtLink>
      <NuxtLink to="/account/notifications">notifications</NuxtLink>
    </nav>
`,
  },
  'account/index.vue': { title: 'account overview', ui: 2 },
  'account/profile.vue': { title: 'profile', ui: 2 },
  'account/orders/index.vue': {
    title: 'orders',
    script: `const { data } = await useAsyncData('orders', () => $fetch('/api/orders'))\nconst heading = 'orders'`,
    body: `    <ul>
      <li v-for="order in data" :key="order.id">
        <NuxtLink :to="{ name: 'account-orders-id', params: { id: order.id } }">{{ order.id }}</NuxtLink>
        <UiBadge :label="order.status" />
      </li>
    </ul>
`,
  },
  'account/orders/[id].vue': { title: 'order', ui: 3, script: `const route = useRoute()\nconst heading = computed(() => \`order \${route.params.id}\`)` },
  'account/security.vue': { title: 'security', ui: 2 },
  'account/billing.vue': { title: 'billing', ui: 2 },
  'account/notifications.vue': { title: 'notifications', ui: 2 },

  'login.vue': { title: 'login', layout: 'auth', ui: 2 },
  'register.vue': { title: 'register', layout: 'auth', ui: 2 },
  'forgot-password.vue': { title: 'forgot password', layout: 'auth', ui: 1 },

  'docs/index.vue': { title: 'docs', ui: 3 },
  'docs/[...slug].vue': {
    title: 'doc',
    script: `const route = useRoute()\nconst heading = computed(() => \`doc \${[route.params.slug].flat().join('/')}\`)`,
    body: `    <aside>
      <NuxtLink to="/docs/guide/getting-started">getting started</NuxtLink>
      <NuxtLink to="/docs/guide/configuration">configuration</NuxtLink>
      <NuxtLink to="/docs/guide/deployment">deployment</NuxtLink>
      <NuxtLink to="/docs/api/components">components</NuxtLink>
      <NuxtLink to="/docs/api/composables">composables</NuxtLink>
    </aside>
`,
  },

  'help/index.vue': { title: 'help', ui: 3 },
  'help/[topic].vue': { title: 'help topic', script: `const route = useRoute()\nconst heading = computed(() => \`help \${route.params.topic}\`)` },
  'careers/index.vue': { title: 'careers', ui: 3 },
  'careers/[id].vue': { title: 'job', script: `const route = useRoute()\nconst heading = computed(() => \`job \${route.params.id}\`)` },

  'dashboard/index.vue': { title: 'dashboard', layout: 'dashboard', middleware: 'auth', ui: 6 },
  'dashboard/analytics.vue': { title: 'analytics', layout: 'dashboard', middleware: 'auth', ui: 5 },
  'dashboard/settings.vue': { title: 'settings', layout: 'dashboard', middleware: 'auth', ui: 4 },
  'dashboard/team/[member].vue': { title: 'member', layout: 'dashboard', middleware: 'auth', script: `const route = useRoute()\nconst heading = computed(() => \`member \${route.params.member}\`)` },
}

/** The number of pages {@link createMediumApp} writes. */
export const mediumAppPageCount = Object.keys(pages).length

/**
 * Write a generated Nuxt app shaped like a small site to `dir`: ~40 pages with nested routes,
 * dynamic, optional and catch-all params, layouts with a header and a footer nav,
 * route middleware, plugins and server routes.
 */
export async function createMediumApp (dir: string): Promise<string> {
  await rm(dir, { recursive: true, force: true })
  uiOffset = 0
  const files: Record<string, string> = {}

  files['package.json'] = JSON.stringify({ name: 'nuxt-bench-medium-app', private: true, type: 'module' })
  files['nuxt.config.ts'] = `export default defineNuxtConfig({
  devtools: { enabled: false },
  sourcemap: false,
  compatibilityDate: 'latest',
  typescript: { typeCheck: false },
  // the links use the Nuxt route names, such as products-id
  router: { options: { legacyRouteNames: true } },
})
`
  files['app/app.vue'] = '<template>\n  <NuxtLayout>\n    <NuxtPage />\n  </NuxtLayout>\n</template>\n'
  files['app/layouts/default.vue'] = `<template>
  <div class="layout-default">
    <header>
      <ul>
${navLinks(headerLinks)}
      </ul>
    </header>
    <main>
      <slot />
    </main>
    <footer>
      <ul>
${navLinks(footerLinks)}
      </ul>
    </footer>
  </div>
</template>
`
  files['app/layouts/dashboard.vue'] = `<template>
  <div class="layout-dashboard">
    <aside>
      <NuxtLink :to="{ name: 'dashboard' }">dashboard</NuxtLink>
      <NuxtLink :to="{ name: 'dashboard-analytics' }">analytics</NuxtLink>
      <NuxtLink :to="{ name: 'dashboard-settings' }">settings</NuxtLink>
      <NuxtLink :to="{ name: 'dashboard-team-member', params: { member: 'me' } }">me</NuxtLink>
      <NuxtLink to="/">home</NuxtLink>
    </aside>
    <slot />
  </div>
</template>
`
  files['app/layouts/auth.vue'] = `<template>
  <div class="layout-auth">
    <NuxtLink to="/">home</NuxtLink>
    <slot />
    <NuxtLink to="/register">register</NuxtLink>
    <NuxtLink to="/forgot-password">forgot password</NuxtLink>
  </div>
</template>
`

  components.forEach((name, i) => {
    files[`app/components/ui/${name}.vue`] = component(name, i)
  })
  for (const [file, options] of Object.entries(pages)) {
    files[`app/pages/${file}`] = page(options)
  }
  for (const [file, contents] of Object.entries(api)) {
    files[`server/api/${file}`] = `import { defineEventHandler, getRouterParam } from 'nuxt/server'\n\n${contents}`
  }

  files['app/middleware/auth.ts'] = `export default defineNuxtRouteMiddleware((to) => {\n  if (to.query.guest) {\n    return navigateTo({ path: '/login', query: { redirect: to.fullPath } })\n  }\n})\n`
  files['app/middleware/analytics.global.ts'] = `export default defineNuxtRouteMiddleware((to, from) => {\n  useState('page-views', () => [] as string[]).value.push(\`\${from.path} -> \${to.path}\`)\n})\n`
  files['app/plugins/format.ts'] = `export default defineNuxtPlugin(() => {\n  const currency = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' })\n  return { provide: { price: (value: number) => currency.format(value) } }\n})\n`
  files['app/plugins/theme.ts'] = `export default defineNuxtPlugin(() => {\n  const theme = useCookie('theme', { default: () => 'light' })\n  useHead({ htmlAttrs: { 'data-theme': theme } })\n})\n`

  await Promise.all(Object.entries(files).map(async ([path, contents]) => {
    const file = join(dir, path)
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, contents)
  }))

  return dir
}
