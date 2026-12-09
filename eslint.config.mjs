// @ts-check
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createConfigForNuxt } from '@nuxt/eslint-config/flat'
// @ts-expect-error missing types
import noOnlyTests from 'eslint-plugin-no-only-tests'
import typegen from 'eslint-typegen'
import perfectionist from 'eslint-plugin-perfectionist'
import { importX } from 'eslint-plugin-import-x'
import parser from '@typescript-eslint/parser'
import markdown from '@eslint/markdown'
import { runtimeDependencies } from 'nuxt/meta'
import { generatedTemplateCopies } from './packages/ui-templates/lib/paths.mjs'

const DIR_NAME_RE = /dir|root|cwd/i
const SLASHED_NAME_RE = /slash/i

const throwDiagnosticRestriction = {
  message: 'Pass `{ method: \'error\' }` when throwing a diagnostic, so that it is reported as an error.',
  selector: 'ThrowStatement > CallExpression[callee.object.name=/Diagnostics$/]:not(:has(Property[key.name="method"]))',
}

/**
 * Flags `.startsWith(x)` where `x` is named like a directory: without a trailing slash, `/foo`
 * also matches `/foo-bar`.
 * @type {import('eslint').Rule.RuleModule}
 */
const noUnboundedDirPrefix = {
  create (context) {
    return {
      CallExpression (node) {
        if (node.callee.type !== 'MemberExpression' || node.callee.property.type !== 'Identifier' || node.callee.property.name !== 'startsWith') {
          return
        }
        const [arg] = node.arguments
        const name = arg?.type === 'Identifier'
          ? arg.name
          : arg?.type === 'MemberExpression' && !arg.computed && arg.property.type === 'Identifier' ? arg.property.name : undefined
        if (arg && name && DIR_NAME_RE.test(name) && !SLASHED_NAME_RE.test(name)) {
          context.report({ messageId: 'unbounded', node: arg })
        }
      },
    }
  },
  meta: {
    messages: {
      unbounded: 'Use `isWithinDir` from `@nuxt/kit/internal`: a directory prefix without a trailing slash also matches its siblings.',
    },
    schema: [],
    type: 'problem',
  },
}

export default createConfigForNuxt({
  features: {
    stylistic: {
      commaDangle: 'always-multiline',
    },
    tooling: true,
    typescript: true,
  },
})
  .prepend(
    {
      // Ignores have to be a separate object to be treated as global ignores
      // Don't add other attributes to this object
      ignores: [
        '.goff/**',
        ...Object.keys(generatedTemplateCopies),
        'packages/kit/test/types-fixture/**',
        // on 4.x these are copied from `main` by `sync-nitro-v3-server.ts`, which fails unless they
        // stay byte-identical, so a lint fix here (including an autofix) would break that check.
        // They are linted against `main`, which is where a fix belongs. The copy also carries files
        // written against Nuxt 5 that do not typecheck here.
        ...existsSync(join(import.meta.dirname, 'packages/nitro-v3-server')) ? ['packages/nitro-v3-server/**', 'packages/nitro-compat/**', 'packages/kit/src/**'] : [],
        // deliberately does not compile
        'test/fixtures/dev-error-sourcemap/app/components/Broken.vue',
      ],
    },
    {
      languageOptions: {
        globals: {
          $fetch: 'readonly',
          NodeJS: 'readonly',
        },
      },
      name: 'local/settings',
      settings: {
        jsdoc: {
          ignoreInternal: true,
          tagNamePreference: {
            note: 'note',
            warning: 'warning',
          },
        },
      },
    },
  )

  .override('nuxt/javascript', {
    rules: {
      'curly': ['error', 'all'], // Including if blocks with a single statement
      'dot-notation': 'error',
      'logical-assignment-operators': ['error', 'always', { enforceForIfStatements: true }],
      'no-console': ['warn', { allow: ['warn', 'error', 'debug'] }],
      'no-lonely-if': 'error', // No single if in an "else" block
      'no-useless-rename': 'error',
      'object-shorthand': 'error',
      'prefer-const': ['error', { destructuring: 'any', ignoreReadBeforeAssign: false }],
      'require-await': 'error',
      'sort-imports': ['error', { ignoreDeclarationSort: true }],
    },
  })

  .override('nuxt/typescript/rules', {
    rules: {
      '@typescript-eslint/ban-ts-comment': [
        'error',
        {
          'ts-expect-error': 'allow-with-description',
          'ts-ignore': true,
        },
      ],
      '@typescript-eslint/no-dynamic-delete': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      '@typescript-eslint/no-invalid-void-type': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          destructuredArrayIgnorePattern: '^_',
          ignoreRestSiblings: true,
          varsIgnorePattern: '',
        },
      ],
      '@typescript-eslint/triple-slash-reference': 'off',
      '@typescript-eslint/unified-signatures': 'off',
    },
  })

  .append({
    files: ['packages/**/*.{mjs,js,ts}', '**/*.{spec,test}.{mjs,js,ts}'],
    ignores: [
      'packages/nuxt/src/app/types/augments.ts',
      'packages/nuxt/app.d.ts',
      'test/fixtures/basic/app/plugins/this-should-not-load.spec.js',
    ],
    languageOptions: {
      parser,
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      '@typescript-eslint/no-deprecated': 'error',
      '@typescript-eslint/return-await': ['error', 'in-try-catch'],
      'no-return-await': 'off',
    },
  })

  // typechecked as its own program, against the Nitro v3 types
  .append({
    files: ['packages/nitro-v3-server/**/*.{mjs,js,ts}'],
    languageOptions: {
      parserOptions: {
        project: ['./tsconfig.nitro-v3.json'],
        projectService: false,
        tsconfigRootDir: import.meta.dirname,
      },
    },
  })

  .override('nuxt/tooling/unicorn', {
    rules: {
      'unicorn/no-new-array': 'off',
      'unicorn/prefer-dom-node-text-content': 'off',
    },
  })

  // Stylistic rules
  .override('nuxt/stylistic', {
    rules: {
      '@stylistic/brace-style': ['error', '1tbs', { allowSingleLine: true }],
      '@stylistic/indent-binary-ops': 'off',
      '@stylistic/max-statements-per-line': 'off',
      '@stylistic/operator-linebreak': 'off',
      '@stylistic/quote-props': ['error', 'consistent'],
      '@stylistic/space-before-function-paren': ['error', 'always'],
    },
  })

  // Append local rules
  .append(
    {
      files: ['*.{js,ts}', 'scripts/**/*.{js,ts}', 'packages/**/*.{mts,ts,mjs,js}'],
      ignores: ['packages/**/*.client.ts', 'packages/**/*.client.mts', 'packages/**/*.client.js', 'packages/**/*.client.mjs'],
      name: 'local/requires/explicit-node-imports',
      rules: {
        // Ban direct use of restricted global identifiers
        'no-restricted-globals': [
          'error',
          {
            message: 'Use explicit import: import process from "node:process" (or a scoped alias). Implicit globals are banned for clarity and tree-shakability.',
            name: 'process',
          },
          {
            message: 'Use explicit import: import { performance } from "node:perf_hooks". Implicit global performance is banned in server contexts to ensure Node.js-specific usage.',
            name: 'performance',
          },
        ],
      },
    },
    {
      files: ['**/*.vue', '**/*.ts', '**/*.mts', '**/*.js', '**/*.cjs', '**/*.mjs'],
      name: 'local/rules',
      plugins: {
        'import-x': importX,
      },
      rules: {
        'import-x/no-restricted-paths': [
          'error',
          {
            zones: [
              {
                from: 'packages/nuxt/src/!(core)/runtime/*',
                message: 'core should not directly import from modules.',
                target: 'packages/nuxt/src/core',
              },
              {
                from: 'packages/nuxt/src/!(app)/**/*',
                message: 'app should not directly import from modules.',
                target: 'packages/nuxt/src/app',
              },
              {
                from: 'packages/nuxt/src/app/**/index.ts',
                message: 'should not import from barrel/index files',
                target: 'packages/nuxt/src',
              },
            ],
          },
        ],
        'jsdoc/check-tag-names': [
          'error',
          {
            definedTags: [
              'experimental',
              'knipignore',
              '__NO_SIDE_EFFECTS__',
              'tool',
              'input',
            ],
          },
        ],
      },
    },
    {
      files: ['packages/*/src/**'],
      ignores: ['packages/nuxt/src/app/**', 'packages/nuxt/src/server/**', '**/runtime/**/*'],
      name: 'local/import-extensions',
      plugins: {
        'import-x': importX,
      },
      rules: {
        'import/extensions': ['error', 'always', { ignorePackages: true }],
      },
    },
    {
      files: ['packages/{nuxt,kit,nitropack-server,schema,vite,webpack,rsbuild,rspack}/src/**'],
      // vite-node* files execute inside the nitro dev process rather than the
      // Nuxt build process, so nostics catalogs do not apply there.
      ignores: ['packages/nuxt/src/app/**', '**/runtime/**', '**/*.{spec,test}.{js,mjs,ts,mts}', 'packages/vite/src/vite-node*.ts'],
      name: 'local/requires/nostics-diagnostics',
      rules: {
        'no-restricted-syntax': ['error', {
          message: 'Use a nostics diagnostic (see packages/kit/src/diagnostics/) instead of logger/console for build-time warnings and errors.',
          selector: 'CallExpression[callee.object.name=/^(logger|console)$/][callee.property.name=/^(warn|error)$/]',
        }, throwDiagnosticRestriction],
      },
    },
    {
      files: ['packages/vite-server/src/**'],
      ignores: ['**/runtime/**', '**/*.{spec,test}.{js,mjs,ts,mts}'],
      name: 'local/requires/thrown-diagnostics',
      rules: {
        'no-restricted-syntax': ['error', throwDiagnosticRestriction],
      },
    },
    {
      files: ['packages/*/src/**/*.{ts,mts,js,mjs}'],
      ignores: ['packages/nuxt/src/app/**', '**/runtime/**', 'packages/kit/src/internal/paths.ts'],
      name: 'local/requires/dir-prefix-boundary',
      plugins: {
        local: { rules: { 'no-unbounded-dir-prefix': noUnboundedDirPrefix } },
      },
      rules: {
        'local/no-unbounded-dir-prefix': 'error',
      },
    },
    {
      files: ['packages/nuxt/src/app/**', 'test/**', '**/runtime/**', '**/*.test.ts'],
      name: 'local/disables/client-console',
      rules: {
        'no-console': 'off',
      },
    },
    {
      // `DefineSetupFnComponent<Props, Emits, Slots>` uses
      // `{}` as the default for `Emits`/`Slots` so we suppress
      // the warning in our runtime/ dirs.
      files: ['packages/nuxt/src/app/**', 'packages/nuxt/src/{components,head,imports,pages}/runtime/**'],
      name: 'local/disables/empty-object-type',
      rules: {
        '@typescript-eslint/no-empty-object-type': ['error', { allowObjectTypes: 'always' }],
      },
    },
    // diagnostics catalogs keep an inline `/* #__PURE__ */` annotation on the
    // reporter factory call inside the `reporters` array literal (for
    // tree-shaking). array-bracket-spacing's autofix would strip a comment that
    // sits right after `[`, so it is disabled in these dirs.
    {
      files: ['packages/**/diagnostics/**', 'packages/**/diagnostics.ts'],
      name: 'local/diagnostics-pure-annotations',
      rules: {
        '@stylistic/array-bracket-spacing': 'off',
      },
    },
    // manually specify dependencies for nuxt browser app
    {
      files: ['packages/nuxt/src/app/**', 'packages/nuxt/src/{components,head,imports,pages}/runtime/**'],
      name: 'local/client-packages',
      rules: {
        '@typescript-eslint/no-restricted-imports': ['error', {
          'patterns': [
            {
              allowTypeImports: true,
              regex: `^(?!(${
                [
                  // vue ecosystem
                  '@unhead',
                  '@vue/shared',
                  'vue/server-renderer',
                  'vue',
                  'vue-router',
                  ...runtimeDependencies,
                  'errx', /* only used in dev */
                  'nostics', /* runtime diagnostics catalog */
                  // internal deps
                  'nuxt/app',
                ].map(r => r.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
              })($|/))(?!#)(?!\\.)[a-zA-Z@]`,
            },
          ],
        }],
      },
    },
    {
      files: ['**/fixtures/**', '**/fixture/**', '**/*-fixture/**'],
      name: 'local/disables/fixtures',
      rules: {
        '@typescript-eslint/no-unused-vars': 'off',
        'nuxt/no-nuxt-config-test-key': 'off',
        'vue/multi-word-component-names': 'off',
        'vue/valid-v-for': 'off',
      },
    },
    {
      files: ['test/**', '**/*.test.ts'],
      name: 'local/disables/tests',
      plugins: {
        'no-only-tests': noOnlyTests,
      },
      rules: {
        'no-only-tests/no-only-tests': 'error',
      },
    },
    // Sort rule keys in eslint config
    {
      files: ['**/eslint.config.mjs'],
      name: 'local/sort-eslint-config',
      plugins: {
        perfectionist,
      },
      rules: {
        'perfectionist/sort-objects': 'error',
      },
    },
    {
      files: ['packages/nuxt/src/app/components/welcome.vue'],
      rules: {
        'vue/multi-word-component-names': 'off',
      },
    },
    {
      files: ['**/*.md'],
      language: 'markdown/commonmark',
      name: 'local/docs-markdown',
      plugins: {
        markdown,
      },
      processor: 'markdown/markdown',
    },
    {
      // targets code-blocks in markdown files
      files: ['**/*.md/**/*'],
      rules: {
        '@stylistic/keyword-spacing': 'off',
        '@typescript-eslint/no-empty-object-type': 'off',
        '@typescript-eslint/no-unused-vars': 'off',
        'import/first': 'off',
        'no-console': 'off',
        'no-unused-vars': 'off',
        'vue/no-unused-vars': 'off',
        'vue/require-v-for-key': 'off',
      },
    },
  )

  // Generate type definitions for the eslint config
  .onResolved(configs => typegen(configs))
