import { defineDiagnostics, defineProdDiagnostics } from 'nostics'
import { docsBase, prodReporters, reporters } from './_shared'

/**
 * E4xxx
 * Layout / component / island rendering runtime diagnostics.
 */
export const renderDiagnostics = !import.meta.dev
  ? /* #__PURE__ */ defineProdDiagnostics({ docsBase, reporters: prodReporters })
  : /* #__PURE__ */ defineDiagnostics({
      docsBase,
      reporters,
      codes: {
        NUXT_E4001: {
          why: (p: { layout: string, available: string }) => `Invalid layout \`${p.layout}\` selected. Available layouts: ${p.available}.`,
          fix: (p: { layout: string }) => `Create a \`layouts/${p.layout}.vue\` file, or use one of the available layouts.`,
          docs: false,
        },
        NUXT_E4002: {
          why: (p: { name: string }) => `\`${p.name}\` layout does not have a single root node and will cause errors when navigating between routes.`,
          fix: 'Wrap the layout\'s template in a single root element (e.g. a `<div>`).',
          docs: false,
        },
        NUXT_E4003: {
          why: '`<NuxtLayout>` needs to be passed a single root node in its default slot.',
          fix: 'Wrap the content inside `<NuxtLayout>` in a single root element.',
          docs: false,
        },
        NUXT_E4004: {
          why: (p: { filename: string }) => `\`${p.filename}\` does not have a single root node and will cause errors when navigating between routes.`,
          fix: 'Wrap the page component\'s template in a single root element (e.g. a `<div>`).',
          docs: false,
        },
        NUXT_E4005: {
          why: (p: { name: string }) => `Server component "${p.name}" must have a single root element. (HTML comments are considered elements as well.)`,
          fix: 'Wrap the server component\'s template in a single root element (e.g. a `<div>`).',
          docs: false,
        },
        NUXT_E4006: {
          why: 'SSR rendering failed inside `<NuxtClientFallback>`, falling back to client-side rendering.',
          fix: 'Fix the SSR error in the wrapped component. The client-side fallback will be used until then.',
          docs: false,
        },
        NUXT_E4007: {
          why: 'Your project has layouts but the `<NuxtLayout />` component has not been used. If `<NuxtLayout>` is rendered conditionally, this warning can be triggered before it is mounted.',
          fix: 'Add `<NuxtLayout>` to your `app.vue`, or remove the `layouts/` directory if you don\'t use layouts.',
          docs: false,
        },
        NUXT_E4008: {
          why: (p: { path: string }) => `Cannot access path outside of project root directory: \`${p.path}\`.`,
          fix: 'Use a path within the project root directory for the test component wrapper.',
          docs: false,
        },
        NUXT_E4009: {
          why: 'You can\'t nest one `<a>` inside another `<a>`. This will cause a hydration error on client-side.',
          fix: 'Pass the `custom` prop to take full control of the markup.',
          docs: false,
        },
        NUXT_E4010: {
          why: (p: { componentName: string, main: string, sub: string }) => `[${p.componentName}] \`${p.main}\` and \`${p.sub}\` cannot be used together. \`${p.sub}\` will be ignored.`,
          fix: (p: { main: string, sub: string }) => `Remove the \`${p.sub}\` prop and use only \`${p.main}\`.`,
          docs: false,
        },
        NUXT_E4011: {
          why: 'Your project has pages but the `<NuxtPage />` component has not been used. You might be using the `<RouterView />` component instead, which will not work correctly in Nuxt. If `<NuxtPage>` is rendered conditionally, this warning can be triggered before it is mounted.',
          fix: 'You can set `pages: false` in `nuxt.config` if you do not wish to use the Nuxt `vue-router` integration.',
          docs: false,
        },
        NUXT_E4012: {
          why: (p: { name: string, status: number, detail: string }) => `Failed to parse island response for \`${p.name}\` (HTTP ${p.status}): ${p.detail}`,
          fix: 'Check that the server component endpoint is returning valid HTML. The server may have returned an error page.',
        },
        NUXT_E4013: {
          why: (p: { source: number }) => `The v-for range expects an integer value but got ${p.source}.`,
          fix: 'Use `Math.floor()` or `Math.round()` to convert the value to an integer.',
          docs: false,
        },
        NUXT_E4014: {
          why: (p: { dir: string }) => `No pages found. \`<NuxtPage>\` requires at least one page component in the \`${p.dir}/\` directory.`,
          fix: (p: { dir: string }) => `Create an \`index.vue\` file inside the \`${p.dir}/\` directory.`,
          docs: false,
        },
        NUXT_E4015: {
          why: (p: { name: string }) => `Error captured while rendering server component \`${p.name}\`.`,
          fix: 'Check the server component implementation for runtime errors.',
          docs: false,
        },
        NUXT_E4016: {
          why: (p: { fullPath: string, childPath: string, parentPath: string }) => `The route \`${p.fullPath}\` matches a nested page (\`${p.childPath}\`), but the parent page (\`${p.parentPath}\`) does not render \`<NuxtPage />\`, so the nested page cannot be displayed. If \`<NuxtPage />\` is rendered conditionally, this warning can be triggered before it is mounted.`,
          fix: (p: { parentPath: string }) => `Add \`<NuxtPage />\` to the page component for \`${p.parentPath}\`, or restructure your \`pages/\` directory if you did not intend nesting.`,
        },
        NUXT_E4017: {
          why: (p: { source: number, max: number }) => `A \`v-for\` in a server component asked for ${p.source} iterations; only the first ${p.max} were rendered. Island props come from the request, so the count is capped to bound server-side expansion.`,
          fix: (p: { max: number }) => `Paginate the data, or clamp the value to at most ${p.max} before passing it to the island.`,
          docs: false,
        },
        NUXT_E4018: {
          why: (p: { name: string, key: string }) => `Island \`${p.name}\` was sent a top-level \`${p.key}\` prop it does not declare. An undeclared prop falls through as an attribute onto the island's root, where \`${p.key}\` is reserved, so the request was rejected.`,
          fix: (p: { key: string }) => p.key === 'as'
            ? `Declare \`${p.key}\` as a prop on the island, or set \`inheritAttrs: false\` so request input cannot reach the root element.`
            : `Declare \`${p.key}\` as a prop on the island if it is part of the island's API.`,
          docs: false,
        },
        NUXT_E4019: {
          why: (p: { scopeId: string }) => `\`<NuxtIsland>\` was passed a \`scopeId\` prop that is not a Vue scope attribute (\`${p.scopeId}\`) and it was ignored. The value is inserted into the island's opening tag, so only \`data-v-\` attributes are accepted.`,
          fix: 'Pass a compiler-generated scope ID such as `data-v-abc123`, or omit the prop.',
          docs: false,
        },
        NUXT_E4020: {
          why: '`<NuxtClientFallback>` cannot server-render a vapor slot child. Its content is not expressed as VNodes, so the SSR attempt (and the fallback-on-error behaviour that depends on it) will not work.',
          fix: 'Wrap the content in a vdom component if you need server-side fallback.',
          docs: false,
        },
        NUXT_E4021: {
          why: '`<ClientOnly>` cannot forward fallthrough attributes onto a vapor slot child.',
          fix: 'Move the attributes onto an element inside the slot, or wrap the content in a single vdom root.',
          docs: false,
        },
        NUXT_E4022: {
          why: 'A vapor component cannot be teleported as an interactive island. Island client hydration reads the wrapped component from its VNode, which a vapor slot does not expose.',
          fix: 'Use a vdom component for `nuxtClient` islands.',
          docs: false,
        },
        NUXT_E4023: {
          why: (p: { name: string }) => `\`${p.name}\` is not a globally registered component, so preloading it did nothing. Only global components can be preloaded, as a local import is resolved by the component that imports it.`,
          fix: (p: { name: string }) => `Register \`${p.name}\` globally (\`components/global/\`, or \`global: true\` when adding it from a module), or remove the call.`,
          docs: false,
        },
        NUXT_E4024: {
          why: '`<NuxtErrorBoundary>` cannot catch server-side errors from a vapor slot child. Its content is not expressed as VNodes, so the boundary only catches client-side errors for this slot.',
          fix: 'Wrap the content in a vdom component if you need server-side error handling.',
          docs: false,
        },
        NUXT_E4025: {
          why: '`<NuxtErrorBoundary>` caught an error during server-side rendering and rendered its `#error` slot instead of its default slot.',
          fix: 'Fix the error thrown by the content of the boundary, or handle it with the `@error` event.',
          docs: false,
        },
        NUXT_E4026: {
          why: (p: { slot: string }) => `The content of the island's \`${p.slot}\` slot holds unbalanced fragment comments (\`<!--[-->\` or \`<!--]-->\`), so it is not hydrated.`,
          fix: 'Check that the slot content does not hold raw `<!--[-->` or `<!--]-->` comments, such as ones from `v-html`.',
          docs: false,
        },
        NUXT_E4027: {
          why: (p: { src: string }) => `No loader is registered for the island chunk \`${p.src}\`.`,
          fix: 'Mark the component with `v-load-client` in a `.vue` template so it is scanned at build time.',
          docs: false,
        },
        NUXT_E4028: {
          why: (p: { max: number }) => `Island HTML has more than ${p.max} slot placeholders for the page's slots, so the others render their fallback.`,
          fix: 'Render fewer slot placeholders in the island, for example by paginating a `v-for` over a slot.',
          docs: false,
        },
        NUXT_E4029: {
          why: (p: { max: number }) => `Island HTML nests slots in slot fallbacks more than ${p.max} deep, so the deeper slots are not rendered.`,
          fix: (p: { max: number }) => `Nest slots at most ${p.max} fallbacks deep in the island.`,
          docs: false,
        },
        NUXT_E4030: {
          why: (p: { name: string }) => `\`<${p.name} v-load-client>\` has no scanned client chunk, as with a \`<component :is>\` target, so it rendered inline without island markers and stays static on the client.`,
          fix: 'Put `v-load-client` on the tag of a component imported in the file\'s `<script>` or auto-imported, so the build scans it.',
          docs: false,
        },
        NUXT_E4031: {
          why: (p: { slot: string, name: string }) => `Slot \`${p.slot}\` of \`<${p.name} v-load-client>\` was not rendered on the server and could not be rendered without slot props, so the client gets no content for it.`,
          fix: 'Render the slot in the component on the server, or make the slot render without slot props.',
          docs: false,
        },
        NUXT_E4032: {
          why: (p: { name: string, islandKey: string }) => `\`<NuxtIsland name="${p.name}">\` has no valid marker nonces in the inline payload (\`islandNonces["${p.islandKey}"]\`), so it is fetched again instead of hydrated. This can happen when the page HTML was cached or changed after rendering.`,
          fix: 'Serve the page HTML with the payload it was rendered with, and do not change it after rendering.',
          docs: false,
        },
        NUXT_E4033: {
          why: (p: { slot: string, name: string }) => `Slot \`${p.slot}\` of \`<${p.name} v-load-client>\` was called on the client with slot props the server did not render it with, so it renders the slot's fallback content.`,
          fix: 'The slot content only exists for the slot props the server rendered. Render client-driven content inside the client component, or pass the data as props.',
          docs: false,
        },
      },
    })
