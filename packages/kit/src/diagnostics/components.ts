import { defineDiagnostics } from 'nostics'
import { docsBase, reporters } from './_shared.ts'

/**
 * B3xxx
 * Component diagnostics.
 *
 * @internal
 */
export const componentDiagnostics = /* #__PURE__ */ defineDiagnostics({
  docsBase,
  reporters,
  codes: {
    NUXT_B3001: {
      why: (p: { dirPath: string }) => `Components directory not found: \`${p.dirPath}\`.`,
      fix: 'If this is intentional, remove it from `components.dirs` in your `nuxt.config`.',
      docs: false,
    },
    NUXT_B3002: {
      why: (p: { component: string }) => `Using server component \`${p.component}\` with \`ssr: false\` is not supported with auto-detected component islands.`,
      fix: 'Set `experimental.componentIslands` to `true` in your `nuxt.config`, or convert the component to a client component.',
      docs: false,
    },
    NUXT_B3003: {
      why: (p: { component: string }) => `Standalone server components (\`${p.component}\`) are not yet supported without enabling \`experimental.componentIslands\`.`,
      fix: 'Set `experimental.componentIslands` to `true` in your `nuxt.config`.',
      docs: false,
    },
    NUXT_B3004: {
      why: (p: { file: string, component: string, requiredModule: string }) => `\`${p.file}\` is using \`${p.component}\` which requires \`${p.requiredModule}\`.`,
      fix: (p: { requiredModule: string }) => `Run \`npx nuxt add ${p.requiredModule}\` to install it.`,
      docs: false,
    },
    NUXT_B3005: {
      why: (p: { component: string, file: string }) => `Multiple hydration strategies are not supported in the same component \`<${p.component}>\` in \`${p.file}\`.`,
      fix: 'Use only one hydration strategy attribute (e.g. `hydrate-on-visible` or `hydrate-on-idle`) per component.',
      docs: false,
    },
    NUXT_B3006: {
      why: (p: { component: string, file: string }) => `Component \`<${p.component}>\` (used in \`${p.file}\`) has lazy-hydration props but is not declared as a lazy component.`,
      fix: (p: { lazyName: string }) => `Rename it to \`<${p.lazyName} />\` or remove the lazy-hydration props.`,
      docs: false,
    },
    NUXT_B3007: {
      why: (p: { file: string }) => `Using the \`nuxt-client\` attribute (in \`${p.file}\`) to render client components within islands requires \`experimental.componentIslands.selectiveClient\` to be enabled.`,
      fix: 'Set `experimental.componentIslands.selectiveClient` to `true` in your `nuxt.config`.',
      docs: false,
    },
    NUXT_B3008: {
      why: (p: { scannedPath: string }) => `Components not scanned from \`${p.scannedPath}\`, likely due to a directory casing mismatch.`,
      fix: (p: { scannedPath: string, expectedPath: string }) => `Rename the directory from \`${p.scannedPath}\` to \`${p.expectedPath}\` to match the expected casing.`,
      docs: false,
    },
    NUXT_B3009: {
      why: (p: { component: string, filePath: string }) => `The component \`${p.component}\` (in \`${p.filePath}\`) is using the reserved "Lazy" prefix used for dynamic imports, which may cause it to break at runtime.`,
      fix: 'Rename the component to avoid the `Lazy` prefix.',
      docs: false,
    },
    NUXT_B3010: {
      why: (p: { filePath: string }) => `Component did not resolve to a file name in \`${p.filePath}\`.`,
      fix: 'Rename the component file to something other than `index` (e.g. `MyComponent.vue`).',
      docs: false,
    },
    NUXT_B3011: {
      why: (p: { component: string, filePath: string, duplicatePath: string }) => `Two component files resolving to the same name \`${p.component}\`:\n\n - ${p.filePath}\n - ${p.duplicatePath}`,
      fix: 'Rename one of the files or adjust the `components.dirs` prefix settings in your `nuxt.config`.',
      docs: false,
    },
    NUXT_B3012: {
      why: (p: { name: string }) => `Overriding ${p.name} component.`,
      fix: 'Specify a `priority` option when calling `addComponent` to avoid this warning.',
      docs: false,
    },
    NUXT_B3013: {
      why: (p: { file: string }) => `Rendering client components within islands via the \`nuxt-client\` attribute (in \`${p.file}\`) is only supported with the Vite builder.`,
      fix: 'Switch to the Vite builder with `builder: \'vite\'` in your `nuxt.config`.',
      docs: false,
    },
    NUXT_B3014: {
      why: (p: { component: string, directive: string, file: string }) => `\`${p.directive}\` is used on the server component \`<${p.component}>\` in \`${p.file}\`, but server components render without client-side JavaScript, so they never emit events or update a \`v-model\`.`,
      fix: (p: { component: string }) => `Move the interactive part into a client component (such as a \`${p.component}.client.vue\` pair, or a child with the \`v-load-client\` directive), or remove the binding.`,
    },
    NUXT_B3015: {
      why: (p: { component: string, prop: string, value: string, file: string }) => `The \`${p.prop}\` prop passed to the server component \`<${p.component}>\` in \`${p.file}\` is ${p.value}, which cannot be serialized to send to the server.`,
      fix: 'Pass only JSON-serializable values (strings, numbers, booleans, `null`, arrays and plain objects) as props to server components, or render this component on the client.',
    },
    NUXT_B3016: {
      why: (p: { file: string }) => `\`${p.file}\` uses \`v-load-client\` on \`<component :is>\`, which cannot be scanned, so its targets have no client chunk and render without island markers.`,
      fix: 'Put `v-load-client` on the tag of a component imported in the file\'s `<script>` or auto-imported.',
      docs: false,
    },
    NUXT_B3017: {
      why: (p: { file: string, tag: string }) => `\`${p.file}\` uses \`v-load-client\` on \`<${p.tag}>\`, which resolves through neither the file's \`<script>\` imports nor the auto-imported components, so it has no client chunk.`,
      fix: (p: { tag: string }) => `Import \`${p.tag}\` in the file's \`<script>\`, or make it an auto-imported component.`,
      docs: false,
    },
    NUXT_B3018: {
      why: (p: { file: string, tag: string }) => `\`${p.file}\` uses \`v-load-client\` on \`<${p.tag}>\`, a server-only component, which cannot load on the client, so it has no client chunk and renders without island markers.`,
      fix: 'Use a client or universal component as the `v-load-client` target, such as the `.client.vue` half of a server component pair.',
      docs: false,
    },
    NUXT_B3019: {
      why: (p: { file: string }) => `\`${p.file}\` uses the \`nuxt-client\` attribute, which is deprecated with islands v2. It still works like \`v-load-client\`, and unlike legacy islands it applies without \`selectiveClient\`.`,
      fix: 'Replace `nuxt-client` with `v-load-client`, and `nuxt-client="condition"` or `:nuxt-client="condition"` with `v-load-client="!!(condition)"`, as only `false` keeps the component static.',
      docs: false,
    },
    NUXT_B3020: {
      why: (p: { component: string, prop: string, file: string }) => `The \`${p.prop}\` prop passed to the server component \`<${p.component}>\` in \`${p.file}\` is not declared by the component and will be dropped with islands v2.`,
      fix: (p: { component: string, prop: string }) => `Declare \`${p.prop}\` with \`defineProps\` in \`${p.component}\`, or wrap \`<${p.component}>\` in a container element for HTML attributes like \`class\` or \`style\`.`,
      docs: false,
    },
  },
})
