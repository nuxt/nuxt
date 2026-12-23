---
title: Authoring Nuxt Layers
description: Nuxt provides a powerful system that allows you to extend the default files, configs, and much more.
---

Nuxt layers are a powerful feature that you can use to share and reuse partial Nuxt applications within a monorepo, or from a git repository or npm package. The layers structure is almost identical to a standard Nuxt application, which makes them easy to author and maintain.

:read-more{to="/docs/getting-started/layers"}

A minimal Nuxt layer directory should contain a [`nuxt.config.ts`](/docs/directory-structure/nuxt-config) file to indicate it is a layer.

```ts [base/nuxt.config.ts]
export default defineNuxtConfig({})
```

Additionally, certain other files in the layer directory will be auto-scanned and used by Nuxt for the project extending this layer.

- [`app/components/*`](/docs/directory-structure/app/components)   - Extend the default components
- [`app/composables/*`](/docs/directory-structure/app/composables)  - Extend the default composables
- [`app/layouts/*`](/docs/directory-structure/app/layouts)  - Extend the default layouts
- [`app/middleware/*`](/docs/directory-structure/app/middleware)  - Extend the default middleware
- [`app/pages/*`](/docs/directory-structure/app/pages)        - Extend the default pages
- [`app/plugins/*`](/docs/directory-structure/app/plugins)        - Extend the default plugins
- [`app/utils/*`](/docs/directory-structure/app/utils)   - Extend the default utils
- [`app/app.config.ts`](/docs/directory-structure/app/app-config)  - Extend the default app config
- [`server/*`](/docs/directory-structure/server)       - Extend the default server endpoints & middleware
- [`nuxt.config.ts`](/docs/directory-structure/nuxt-config)- Extend the default nuxt config

## Basic Example

::code-tree{defaultValue="nuxt.config.ts" expandAll}

  ```ts [nuxt.config.ts]
  export default defineNuxtConfig({
    extends: [
      './base',
    ],
  })
  ```

  ```vue [app/app.vue]
  <template>
    <BaseComponent />
  </template>
  ```

  ```ts [base/nuxt.config.ts]
  export default defineNuxtConfig({
    // Extending from base nuxt.config.ts!
    app: {
      head: {
        title: 'Extending Configs is Fun!',
        meta: [
          { name: 'description', content: 'I am using the extends feature in Nuxt!' },
        ],
      },
    },
  })
  ```

  ```vue [base/app/components/BaseComponent.vue]
  <template>
    <h1>Extending Components is Fun!</h1>
  </template>
  ```

::

## Layer Priority

When extending from multiple layers, it's important to understand the override order. Layers with **higher priority** override layers with lower priority when they define the same files or components.

The priority order from highest to lowest is:

1. **Your project files** - always have the highest priority
2. **Auto-scanned layers** from `~~/layers` directory - sorted alphabetically (Z has higher priority than A)
3. **Layers in `extends`** config - first entry has higher priority than second

### When to Use Each

- **`extends`** - Use for external dependencies (npm packages, remote repositories) or layers outside your project directory
- **`~~/layers` directory** - Use for local layers that are part of your project

::tip
If you need to control the order of auto-scanned layers, you can prefix them with numbers: `~/layers/1.z-layer`, `~/layers/2.a-layer`. This way `2.a-layer` will have higher priority than `1.z-layer`.
::

### Example

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  extends: [
    // Local layer outside the project
    '../base',
    // NPM package
    '@my-themes/awesome',
    // Remote repository
    'github:my-themes/awesome#v1',
  ],
})
```

If you also have `~~/layers/custom`, the priority order is:
- Your project files (highest)
- `~~/layers/custom`
- `../base`
- `@my-themes/awesome`
- `github:my-themes/awesome#v1` (lowest)

This means your project files will override any layer, and `~~/layers/custom` will override anything in `extends`.

## Starter Template

To get started you can initialize a layer with the [nuxt/starter/layer template](https://github.com/nuxt/starter/tree/layer). This will create a basic structure you can build upon. Execute this command within the terminal to get started:

```bash [Terminal]
npm create nuxt -- --template layer nuxt-layer
```

Follow up on the README instructions for the next steps.

## Publishing Layers

You can publish and share layers by either using a remote source or an npm package.

### Git Repository

You can use a git repository to share your Nuxt layer. Nuxt downloads a remote layer with [`giget`](https://github.com/unjs/giget), which you need to install in your project:

::code-group{sync="pm"}

```bash [npm]
npm install -D giget
```

```bash [yarn]
yarn add -D giget
```

```bash [pnpm]
pnpm add -D giget
```

```bash [bun]
bun add -D giget
```

::

If `giget` is missing, Nuxt reports which `extends` entry needs it and the command to install it.

Some examples:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  extends: [
    // GitHub Remote Source
    'github:username/repoName',
    // GitHub Remote Source within /base directory
    'github:username/repoName/base',
    // GitHub Remote Source from dev branch
    'github:username/repoName#dev',
    // GitHub Remote Source from v1.0.0 tag
    'github:username/repoName#v1.0.0',
    // GitLab Remote Source example
    'gitlab:username/repoName',
    // GitLab Remote Source within /base directory of a project in a subgroup
    'gitlab:group/subgroup/repoName::base',
    // Bitbucket Remote Source example
    'bitbucket:username/repoName',
    // Tarball URL
    'https://example.com/my-layer.tar.gz',
  ],
})
```

#### Source Formats

- `github:<owner>/<repo>[/<directory>][#<ref>]` (or the shorter `gh:` prefix), `bitbucket:<owner>/<repo>[/<directory>][#<ref>]`: a repository, optionally a directory within it, at a branch, tag or commit. Without a `#<ref>`, the `main` branch is used.
- `gitlab:<namespace>/<repo>[::<directory>][#<ref>]`: as above, except that GitLab projects can be nested in groups, so a directory is separated from the project path with `::`.
- An `https://` or `http://` URL of a `.tar.gz` archive. The top-level directory of the archive is removed when it is extracted, as with the archives GitHub generates for a repository.

Any other string is resolved as a local path or an installed package (see [npm Package](#npm-package)).

#### Layer Options

To pass options to a remote layer, use a tuple of the source and an options object:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  extends: [
    ['github:my-org/private-theme#v2', {
      auth: process.env.GITHUB_TOKEN,
      install: true,
      meta: { name: 'theme' },
    }],
  ],
})
```

| Option      | Type                  | Description                                                                                                                                                       |
| ----------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `auth`      | `string`              | Token sent as a `Bearer` authorization header when downloading the layer, for a private repository or archive. The `GIGET_AUTH` environment variable takes precedence over it. |
| `install`   | `boolean \| object`  | Install the layer's own dependencies after it is downloaded. Pass an object to forward options to the package installer ([`nypm`](https://github.com/unjs/nypm)).  |
| `meta`      | `object`              | Metadata merged over the layer's own `$meta`. Its `name` sets the [named layer alias](#named-layer-aliases).                                                      |
| `overrides` | `NuxtConfig`          | Configuration merged over the layer's own `nuxt.config`.                                                                                                          |
| `giget`     | `object`              | Options passed to `giget`, such as `preferOffline: true` to use a cached download when there is one instead of fetching the layer again.                         |

#### Private and Self-Hosted Repositories

To extend a private repository, provide a token with the `auth` option or the `GIGET_AUTH` environment variable.

To extend a repository on a self-hosted instance, set one of these environment variables:

- `GIGET_GITHUB_URL`: the API URL of a GitHub Enterprise Server instance, such as `https://github.example.com/api/v3`. Defaults to `https://api.github.com`.
- `GIGET_GITLAB_URL`: the URL of a self-managed GitLab instance, such as `https://gitlab.example.com`. Defaults to `https://gitlab.com`.

#### Downloading and Caching

A remote layer is downloaded every time Nuxt loads its configuration, such as when you start `nuxt dev` or run `nuxt build`. The archive is kept in the `giget` cache (`~/.cache/giget`, or `$XDG_CACHE_HOME/giget` when that variable is set), and is not downloaded again when the server reports that it has not changed. If the download fails and a cached copy exists, Nuxt uses the cached copy.

The layer is then extracted into `node_modules/.c12/` in your project, or, if your project has no `node_modules` directory, into `~/.cache/c12/` (`$XDG_CACHE_HOME/c12/` when that variable is set). Pin a tag or commit with `#<ref>` to make sure every build uses the same version of the layer.

::note
We recommend publishing your layer's contents as an npm package (public or private, for example via [GitHub Packages](https://docs.github.com/en/packages/learn-github-packages/introduction-to-github-packages)) rather than relying on a remote layer.

Alternatively, you can add a [remote git URL directly as a dependency](https://docs.npmjs.com/cli/v11/configuring-npm/package-json#git-urls-as-dependencies).
::

::warning
Bear in mind that if you are extending a remote source as a layer, you will not be able to access its dependencies outside of Nuxt. For example, if the remote layer depends on an eslint plugin, this will not be usable in your eslint config. That is because these dependencies will be located in a special location (`node_modules/.c12/layer_name/node_modules/`) that is not accessible to your package manager.
::

### npm Package

You can publish Nuxt layers as an npm package that contains the files and dependencies you want to extend. This allows you to share your config with others, use it in multiple projects or use it privately.

To extend from an npm package, you need to make sure that the module is published to npm and installed in the user's project as a devDependency. Then you can use the module name to extend the current nuxt config:

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  extends: [
    // Node Module with scope
    '@scope/moduleName',
    // or just the module name
    'moduleName',
  ],
})
```

To publish a layer directory as an npm package, you want to make sure that the `package.json` has the correct properties filled out. This will make sure that the files are included when the package is published.

```json [package.json]
{
  "name": "my-theme",
  "version": "1.0.0",
  "type": "module",
  "main": "./nuxt.config.ts",
  "dependencies": {},
  "devDependencies": {
    "nuxt": "^3.0.0"
  }
}
```

::important
Make sure any dependency imported in the layer is **explicitly added** to the `dependencies`. The `nuxt` dependency, and anything only used for testing the layer before publishing, should remain in the `devDependencies` field.
::

Now you can proceed to publish the module to npm, either publicly or privately.

::important
When publishing the layer as a private npm package, you need to make sure you log in, to authenticate with npm to download the node module.
::

## Tips

### Named Layer Aliases

Auto-scanned layers (from your `~~/layers` directory) automatically create aliases. For example, you can access your `~~/layers/test` layer via `#layers/test`.

If you want to create named layer aliases for other layers, you can specify a name in the configuration of the layer.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  $meta: {
    name: 'example',
  },
})
```

This will produce an alias of `#layers/example` which points to your layer.

### Relative Paths and Aliases

When importing using global aliases (such as `~/` and `@/`) in a layer components and composables, note that these aliases are resolved relative to the user's project paths. As a workaround, you can **use relative paths** to import them, or use named layer aliases.

Also when using relative paths in `nuxt.config` file of a layer, (with exception of nested `extends`) they are resolved relative to user's project instead of the layer. As a workaround, use full resolved paths in `nuxt.config`:

```ts [nuxt.config.ts]
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const currentDir = dirname(fileURLToPath(import.meta.url))

export default defineNuxtConfig({
  css: [
    join(currentDir, './app/assets/main.css'),
  ],
})
```

## Disabling Modules from Layers :badge[v4.3]{color="info" size="xs" class="align-middle"}

When extending a layer, you might want to disable certain modules that it includes. You can do this by setting the module's config key to `false` in your Nuxt config.

```ts [nuxt.config.ts]
export default defineNuxtConfig({
  extends: ['./base-layer'],
  // Disable modules from the layer by setting their config key to false
  image: false, // Disables @nuxt/image
  pinia: false, // Disables @pinia/nuxt
})
```

::note
The config key is defined by each module. Common examples include `image` for `@nuxt/image`, `pinia` for `@pinia/nuxt`, and `content` for `@nuxt/content`. Check the module's documentation for its specific config key.
::

This is useful when:
- A layer includes modules you don't need in your project
- You want to use a different implementation than what the layer provides
- You need to disable analytics or other modules in specific environments

::tip
You can also use this approach to disable modules in your own project - not just those from layers. Setting a module's config key to `false` will prevent its setup function from running while still generating types for the module.
::

## Multi-Layer Support for Nuxt Modules

You can use the [`getLayerDirectories`](/docs/api/kit/layers#getlayerdirectories) utility from Nuxt Kit to support custom multi-layer handling for your modules.

```ts [modules/my-module.ts]
import { defineNuxtModule, getLayerDirectories } from 'nuxt/kit'

export default defineNuxtModule({
  setup (_options, nuxt) {
    const layerDirs = getLayerDirectories()

    for (const [index, layer] of layerDirs.entries()) {
      console.log(`Layer ${index}:`)
      console.log(`  Root: ${layer.root}`)
      console.log(`  App: ${layer.app}`)
      console.log(`  Server: ${layer.server}`)
      console.log(`  Pages: ${layer.appPages}`)
      // ... other directories
    }
  },
})
```

**Notes:**
- Earlier items in the array have higher priority and override later ones
- The user's project is the first item in the array

## Merging Configuration

Nuxt merges the `nuxt.config` of your project and of each layer into one configuration, following the [layer priority](#layer-priority) order. A layer that extends other layers is merged above them, so the full order is: overrides from the CLI or [`loadNuxt`](/docs/api/kit/programmatic#loadnuxt), your project's `nuxt.config`, your project's [`.nuxtrc`](/docs/directory-structure/nuxtrc), then each layer in priority order, each followed by the layers it extends.

- **Objects** are merged key by key, so a layer can set `app.head.title` while your project sets `app.head.meta`.
- **Other values** come from the layer with the highest priority that sets them. A `null` or `undefined` value counts as not set, so it does not replace a value from a lower-priority layer.
- **Arrays** are concatenated, with the entries of lower-priority layers first and your project's entries last. For example, a layer's `css` is loaded before your project's, and the modules a layer lists are installed before your project's modules.

Environment overrides such as `$production` are applied within each layer before the layers are merged. See [Environment Overrides](/docs/getting-started/configuration#environment-overrides).

The [`app.config`](/docs/directory-structure/app/app-config#merging-strategy) files of your layers are merged separately at runtime. There, arrays list the entries of higher-priority layers first, and a function can replace a lower-priority value.

::read-more{icon="i-simple-icons-github" to="https://github.com/nuxt/nuxt/issues/13367" target="_blank"}
Checkout our ongoing development to bring more improvements for layers support on GitHub.
::
