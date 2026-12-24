# Rebase guide: `feat/v4-router-experimental` onto `main`

> Written by an AI agent on behalf of @posva, from the last rebase. Not yet reviewed line by line by a human.
>
> Temporary file: remove it before the branch merges into `main`. Update it after each rebase.

Last rebase: 2026-12-24. 83 commits, from base `007acc4c2` onto `c42c2f858`.
Old tip: `76ffd9abf`. New tip of the rebased commits: `985845892` (plus 4 fix commits).

## Before you start

- Optional: turn on `rerere` (`git config rerere.enabled true`). Git then replays your own resolutions when the same conflict comes back. Check each replay: it can be out of date.
- Use `git -c merge.conflictstyle=zdiff3 rebase origin/main`. The base text shows which side changed.
- Keep the old tip hash. You need it for `git range-diff` and to find failures that are not new.
- A squash of the "chore: bundle size", "chore: up vue router" and lockfile commits before the rebase removes many repeated conflicts.

## Rules

1. The branch removes the classic router. When upstream changes classic router code, port the intent to the new code. Do not restore the old code.
2. When upstream moves code, apply the branch edit at the new location.
3. When upstream adds a use of a removed option (`sensitive`, `strict`, `typedPages`, `staticRoutes`, `experimentalRouter`), convert it. Git reports no conflict for these.

## Conflicts by file

### Source

| File | Resolution |
|---|---|
| `packages/kit/src/diagnostics/pages.ts` | Keep the upstream codes. Give the branch codes new numbers (see "Diagnostic codes"). Keep ascending order: a test checks it. |
| `packages/nitro-server/src/index.ts`, `app-manifest.ts` | Upstream moved the bundle code to `bundle.ts`. Put the `caseSensitive` edits there. Also convert `islands.ts`, and in `nitropack-server`: `route-rules-matching.ts` and `index.ts`. |
| `packages/nuxt/src/pages/module.ts` | Keep the upstream `collectRuntimeRoutes`, `dynamicPageMetaCache` and `scanPageMeta` guards for early 404. Keep the branch route tree and typed router setup. |
| `packages/nuxt/src/pages/runtime/plugins/router.ts` | Keep the branch structure. Port upstream fixes: `_clearErrorAfterNavigation`, `initialError`/`initialRoute`, `isSameQuery`, `prerenderedAt !== undefined`, import from `#build/components.islands`. |
| `packages/nuxt/src/pages/runtime/router-plugin.ts` | Temporary file. "merge the router plugin factory into the plugin" deletes it. Port upstream changes to `plugins/router.ts` at that commit. |
| `packages/nuxt/src/pages/runtime/router.options.ts` | The branch deletes `scrollBehavior`. Put upstream scroll fixes in `restoreScroll` (`scroll-restoration.ts`). |
| `packages/nuxt/src/pages/runtime/page.ts` | Keep the upstream `renderCheckpoint` import. Drop the `routerOptions` import. |
| `packages/nuxt/src/pages/typed-router.ts` | Keep the branch code and the upstream early return `if (!dev && !_prepare && !typeCheck) { return }`. |
| `packages/nuxt/src/app/index.ts` | Merge the export lists by name. |
| `packages/nuxt/src/app/composables/router.ts` | Keep the branch types. Make sure that the JSDoc of `navigateTo` stays above `navigateTo`: a clean merge moved it. |
| `packages/nuxt/src/core/vue.ts` | Keep the upstream `islandsV2Module`. |
| `pages/router-options.ts`, `pages/utils.ts`, `pages/runtime/plugins/prerender.server.ts`, `app/components/utils.ts`, `app/diagnostics/navigation.ts`, `config/resolve/experimental.ts`, `schema/src/types/{router,schema}.ts` | Take the branch removals, then add the unrelated upstream changes. |

### Tests

| File | Resolution |
|---|---|
| `test/nuxt/*.test.ts` | Upstream tests use `router.addRoute`. Convert them to the helpers in `test/nuxt/utils/routes.ts`. |
| `test/bundle.test.ts` | Take any side during the rebase. At the end, run `pnpm exec vitest run --project bundle -u` and compare the sizes with `main`. |
| `packages/nuxt/test/typed-pages.test.ts`, `config/resolve.test.ts`, `route-rules-template.test.ts`, `test/fixtures/basic/nuxt.config.ts` | Remove `typedPages` and the other removed options. Keep the new upstream cases. |

### Docs

- `1.getting-started/20.upgrade.md`: drop the upstream section "Deprecated Router Options". Keep "Recommended Routing Patterns", after the branch section on scroll restoration.
- `5.recipes/1.custom-routing.md`: keep the branch version, with its own "Custom Query Parsing" text.
- `1.experimental-features.md`: merge the early 404 text. Remove the sections of removed options.
- `2.composables/use-router.md`: keep the branch version. The route table methods do not exist.

### Dependencies

- `pnpm-workspace.yaml`: keep the highest `vue-router` range (now `^5.7.6`) and the `unrouting` override of the branch.
- `pnpm-lock.yaml`: do not merge it by hand. Take one side, then run `pnpm install --lockfile-only --ignore-scripts --prefer-offline`. Without `--prefer-offline` it took 4.5 minutes.
- A lockfile can merge cleanly and still be wrong. In this rebase, the commits from "add a dynamic route resolver option" to "add legacyRouteNames option" have an old `vue-router@5.7.1` entry. The final lockfile is correct.

## Diagnostic codes

| Code | Owner | Meaning |
|---|---|---|
| `NUXT_B4037` | upstream | `strict` in the router options file. Removed with the classic router. |
| `NUXT_B4038` | upstream | Runtime-only `path` or `alias` in `definePageMeta`. Kept. |
| `NUXT_B4039`, `NUXT_B4040` | branch | Not changed. |
| `NUXT_B4041` | branch (was 4037) | Unsupported router options. |
| `NUXT_B4042` | branch (was 4038) | Runtime `path` or `alias` is ignored. |

If upstream takes one of the branch codes, move the branch code to the next free number. Change the source, tests and docs.

## Breaks without a conflict

The merge was clean, but these needed a fix:

- `app/composables/error.ts`: upstream reads the result of `useRouter().replace()`. Use `useExperimentalRouter` in internal code. The public type returns `void` without pages.
- `app/plugins/chunk-reload.client.ts`: route location types do not match. It only needs object identity, so it uses `object`.
- `packages/nuxt/test/utils.ts`: do not import source modules here. `scan-components.test.ts` mocks `@nuxt/kit` and breaks. Use `normalize-routes-utils.ts`.
- New upstream tests with string query values: use arrays (`{ tab: ['b'] }`).
- New upstream tests for runtime page paths: the branch returns 404 for them.
- Upstream scroll tests that use `router.options.scrollBehavior`: rewrite them for `restoreScroll`.

## Checks

1. `git diff --check`, and compare the commit subjects with the old tip. Use `git range-diff <old-base>..<old-tip> origin/main..HEAD`.
2. Search for removed names: `git grep -nE 'typedPages|staticRoutes|experimentalRouter|options\.sensitive' -- packages docs test`.
3. `pnpm install --frozen-lockfile && pnpm dev:prepare`.
4. `pnpm exec vue-tsc --noEmit`, also with `-p tsconfig.nitropack.json`. Then lint.
5. Vitest projects `unit`, `'nuxt*'`, `unit-nitropack`, `bundle`, then `fixtures:*` after `pnpm test:prepare`.

Run the unit tests in a separate clone, not in a git worktree inside another checkout. In such a worktree, some modules resolve to the outer checkout and about 380 tests fail with `Cannot find package 'nostics'`. In a clone below `/private/tmp`, about 20 tests fail on `main` too.

Compare failures with `main` and with the old tip. Make sure that the tests really ran on the old tip: browser tests are skipped when its Chromium version is not installed.

## Known failures at the end of this rebase

These were in the branch before the rebase, or come from branch behavior:

- Server pages return 400: `page_/server-page` does not match `ISLAND_NAME_RE` or `VALID_COMPONENT_NAME_RE`.
- `test/route-rules.test.ts`: about 670 failures, `PAGE_PATTERNS[name] is not a function`.
- `test/fixtures/basic-types`: 23 type errors (65 on the old tip).
- `test/basic.test.ts`: the `hook-rejection` fixture compares a query array with a string. The static anchors snapshot has an extra fragment.
- `dev-error-sourcemap`, `app-base-url-constant`, `generated-declarations` and two `dynamic-paths` tests.
- Knip: 3 unused exports in `test/mocks/routes.ts` and `test/nuxt/utils/routes.ts`.

Not run: Rspack, Rsbuild, webpack dev and e2e.
