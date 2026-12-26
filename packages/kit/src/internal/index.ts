/**
 * Utilities shared between first-party Nuxt packages (nuxt, vite, webpack, rspack,
 * nitro-server). Not public API: anything exported here may change in any release, and third
 * party modules should use the utilities exported from `@nuxt/kit` instead.
 *
 * @internal
 */

/**
 * Build-time diagnostics catalogs. Neither the codes nor their messages are part of Nuxt's
 * public API, and third-party modules should not report or throw `NUXT_B` codes. The `B8xxx`
 * kit-api catalog is intentionally not re-exported.
 */
export { buildDiagnostics } from '../diagnostics/build.ts'
export { pluginDiagnostics } from '../diagnostics/plugins.ts'
export { componentDiagnostics } from '../diagnostics/components.ts'
export { pageDiagnostics } from '../diagnostics/pages.ts'
export { configDiagnostics } from '../diagnostics/config.ts'
export { headDiagnostics } from '../diagnostics/head.ts'
export { bundlerDiagnostics } from '../diagnostics/bundler.ts'
export { docsBase, reporters as diagnosticReporters } from '../diagnostics/_shared.ts'

export { reportPendingTemplates, trackPendingTemplate } from './pending-templates.ts'
export { wrapNitroVirtualTemplates } from './nitro-virtual.ts'

export { describeMissingPackage, describeNativeImportFailure, getMissingCjsGlobal, getMissingPackage, isLoaderError, isMissingExportError, loadJiti, shouldReportJitiFallbackOnce } from './jiti.ts'
export { describeUnsupportedNode } from './node-support.ts'

export { resolvePostcssPlugin, resolvePostcssPluginPath, resolvePostcssPlugins, sortPostcssPlugins } from './postcss.ts'

export { lookupNodeModuleSubpath, parseNodeModulePath } from './node-module.ts'
export type { ParsedNodeModulePath } from './node-module.ts'

export { resolvePackageDeclaration } from './package-declaration.ts'
export { tryGetPackageScope } from './package-json.ts'

export { hasOwnSubpathImport } from './subpath-imports.ts'

export { isInsideNodeModules, isWithinDir } from './paths.ts'
export { APP_ONLY_COMPILER_OPTIONS, mergeTsConfig } from './tsconfig.ts'
export { addBuildInputs, getBuildCacheDir, getDependencyHash, hashBuildValue, isBuildCacheEnabled } from './build-cache.ts'
export { resolveTypeImportSpecifier } from './type-specifier.ts'

export { resolveAppEntry } from './app-entry.ts'

export { VUE_PACKAGE_NAMES, VUE_PACKAGE_SPECIFIER_RE, isInVuePackages, resolveVuePackageImporter, resolveVuePackages } from './vue-packages.ts'
export type { VuePackageName, VuePackages } from './vue-packages.ts'

export { getVueFeatureFlags } from './vue-feature-flags.ts'
export type { VueFeatureFlag } from './vue-feature-flags.ts'

export { MAY_CONTAIN_DECORATOR_RE, hasDecoratorSyntax } from './decorators.ts'

export { decodeRoutePath, encodeRoutePath, foldRouteCase, foldRouteRulePath, matchAllRouteRules, mergeAllRouteRules, routePathReadings } from './route-path.ts'
export { assertCaseIndependentRouteRuleKey, assertEncodingIndependentRouteRuleKey, assertSupportedRouteRuleKey, createNormalizedRouteRulesRouter, createRankedRouteRulesSerializer, createRouteRulesRouter, dynamicGeneratedPayloadKeys, encodeRoutePattern, findCaseDependentConstraint, findCaseDependentRouteRuleKeyPart, findEncodingDependentConstraint, foldRouteRulePattern, genNormalizePathCode, isDynamicRouteRuleKey, isGeneratedPayloadRouteRule, isWildcardRedirect, mergeMethodRouteRulesRoutes, normalizeAppMiddlewareRules, normalizeRouteRuleKey, normalizeRouteRuleLookupPath, normalizeRouteRulePath, normalizeRouteRules, parseRouteRulesRoute, rankRouteRulePatterns, resolveRouteRulesRoutes, resolveWildcardRedirect, toPayloadPageRouteRuleKey, toPayloadRouteRuleEntries, toPayloadRouteRuleKeys } from './route-rules.ts'
export type { RankedRouteRules, RouteRulesRoute, RouteRulesRouter } from './route-rules.ts'
export { getRouteRulesMatching } from './route-rules-matching.ts'
export type { RouteRulesMatching } from './route-rules-matching.ts'
export { writeRouteRules } from './route-rules-update.ts'
export type { RouteRuleWriter } from './route-rules-update.ts'

export { routeToHrefMatches } from './url-pattern.ts'

export { resolveModuleExportNames } from './exports.ts'
export type { ResolveModuleExportNamesOptions } from './exports.ts'

export { kServerApi, kUnusedVariants } from '../nitro.ts'

export { installModules, resolveModuleEntryPath } from '../module/install.ts'

export { DEFAULT_JS_FILE_EXTENSIONS, DEFAULT_JSX_FILE_EXTENSIONS } from '../constants.ts'

export { createServerBuild, defaultServerBuildRuntime, resolveNitroDeployCommand, setServerBuild, useServerBuild } from './server-build.ts'
export { SERVER_BUILDER_CONTRACT, getNitroMajor, getServerBuilderMeta, resolveServerBuilderMeta } from './server-builder.ts'
export type { ResolvedServerBuilderMeta } from './server-builder.ts'

export { isAllowedDevHost, resolveAllowedHosts, toDevAllowedHosts } from './allowed-hosts.ts'

export { applyForNuxtCommand } from './vite-plugin.ts'
export { resolveAppBaseURL } from './base-url.ts'

export { IS_CSS_RE, collectDevCss, resolveGlobalCss, toFsUrl } from './dev-css.ts'
export type { DevCssModuleGraph, DevCssModuleNode } from './dev-css.ts'

export { reportNitroPrerender, startBuildEnvironment } from './build-report.ts'
export type { BuildEnvironmentReport } from './build-report.ts'

export { compileCsp, getStaticCsp, insertStaticCsp } from './csp.ts'
export { getServerAppHead } from './head.ts'
export { addClientBuildState, buildClientAndServer, restoreClientBuildState, saveClientBuildState, waitForClientBuild } from './client-build-state.ts'
export type { ClientBuildState } from './client-build-state.ts'

export { SERVER_RUNTIME_VERSION, getServerRuntime } from './renderer.ts'

export { resolveSpaLoadingTemplate, resolveSpaLoadingTemplatePath } from './spa-loading-template.ts'

export { findRuntimeConfigSchema, getBuildTimeRuntimeConfigPaths, getBuildTimeRuntimeConfigValues, getRuntimeConfigSchema, keepRuntimeConfigNulls, resolveBuildId, resolveBuildTimestamp, resolveRuntimeConfig, runtimeConfigSchemaToType } from './runtime-config.ts'
export type { NuxtServerRuntime, NuxtServerRuntimeModule, RendererConfigName, ServerRuntimeOptions } from './renderer.ts'
export { NATIVE_RUNTIME_PLUGIN, RUNTIME_FILE_RE, RUNTIME_FILE_SUFFIXES, getDefines, getNativeRuntimeApi, parseImports, transformWithPlugins } from './native-runtime.ts'
export type { NativeEnvironment, NativeManifest, NativeModule, NativeRuntimeApi, RuntimeImport } from './native-runtime.ts'
