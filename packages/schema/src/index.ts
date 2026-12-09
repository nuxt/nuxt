// Types
export type { NuxtCompatibility, NuxtCompatibilityIssue, NuxtCompatibilityIssues } from './types/compatibility.ts'
export type { Component, ComponentMeta, ComponentsDir, ComponentsOptions, ScanDir } from './types/components.ts'
export type { NuxtCompilerOptions, KeyedFunction, KeyedFunctionFactory, CompilerScanDir } from './types/compiler.ts'
export type { AppConfig, AppConfigInput, CustomAppConfig, DefineNuxtConfig, NuxtAppConfig, NuxtBuilder, NuxtConfig, NuxtConfigInput, NuxtOptions, NuxtServerBuilder, NuxtServerBuilderMeta, PublicRuntimeConfig, RsbuildConfig, RsbuildOptions, RsbuildPlugin, RuntimeConfig, RuntimeConfigApp, RuntimeValue, SchemaDefinition, SharedAppConfig, UpperSnakeCase, ViteConfig, VitePlugin, ViteOptions, WebpackConfig, WebpackPluginInstance, ViewTransitionOptions, ViewTransitionPageOptions } from './types/config.ts'
// eslint-disable-next-line @typescript-eslint/no-deprecated
export type { RuntimeConfigSchema } from './types/config.ts'
export type { NuxtConfigLayer, NuxtConfigLayerMeta, NuxtDotenvOptions, NuxtLayerSourceOptions } from './types/layers.ts'
// eslint-disable-next-line @typescript-eslint/no-deprecated
export type { ImportPresetWithDeprecation } from './types/hooks.ts'
export type { GenerateAppOptions, HookResult, ModuleInstallInfo, NuxtAnalyzeMeta, NuxtBuildEnvironment, NuxtBuildEnvironmentResult, NuxtBuildFile, NuxtHookName, NuxtPrerenderFailure, NuxtPrerenderResult, NuxtPrerenderRoute, NuxtHooks, NuxtLayout, NuxtMiddleware, NuxtPage, NuxtPageMeta, TSReference, VueTSConfig, WatchEvent } from './types/hooks.ts'
export type { NuxtDeprecatedHook, NuxtHookCallback, NuxtHookKeys, NuxtHookRegistry, NuxtHookSpyEvent, NuxtNestedHooks } from './types/hookable.ts'
export type { NuxtManifest, NuxtManifestResource } from './types/manifest.ts'
export type { NuxtIgnoreMatcher, NuxtIgnoreOptions, NuxtIgnoreTestResult } from './types/ignore.ts'
export type { ImportsOptions, NuxtImport, NuxtImportAddonsOptions, NuxtImportCommon, NuxtImportDeclarationType, NuxtImportEntry, NuxtImportPreset, NuxtImportPresetName, NuxtImportPresetSource, NuxtImportScanDir, NuxtImportScanOptions, NuxtPackageImportPreset } from './types/imports.ts'
export type { AppHeadMetaObject, MetaObject, MetaObjectRaw } from './types/head.ts'
export type { ModuleDefinition, ModuleDependencies, ModuleDependencyMeta, ModuleMeta, ModuleOptions, ModuleSetupInstallResult, ModuleSetupReturn, NuxtModule, ResolvedModuleOptions } from './types/module.ts'
export type { Nuxt, NuxtApp, NuxtBuildOutputs, NuxtPlugin, NuxtPluginTemplate, NuxtTemplate, NuxtTemplateChange, NuxtTemplateDependency, NuxtTypeTemplate, NuxtServerTemplate, ResolvedNuxtTemplate } from './types/nuxt.ts'
export type { NuxtLinkOptions, RouterConfig, RouterConfigSerializable, RouterOptions } from './types/router.ts'
export type { DevServerHandler, DevServerHandlerFallback, DevServerHandlerFunction, DevServerHandlerInput, NitroConfig, NitroConfigFallback, NitroInstance, NitroInstanceFallback, NitroInstanceOptions, NitroInstanceOptionsFallback, NitroLegacyOptions, NitroTypes, PrerenderOptions, RendererPluginEntry, RendererPluginInput, ResolvedNitroLegacyOptions, RouteRuleConfig, RouteRuleConfigExtensions, RouteRuleConfigFallback, ServerApi, ServerApiVariants, ServerHandler, ServerHandlerEnv, ServerHandlerFallback, ServerHandlerInput, ServerHandlerMethod, ServerImportsOptions, ServerPlugin, ServerPluginInput, ServerRouteMeta, TracingChannelOptions, TracingChannelOptionsBase } from './types/nitro.ts'
export type { AppRouteRules, AppRouteRulesBase, AppRouteRulesExtensions, NuxtRequestContext, RequestEventContext, RequestEvent, NuxtRequestEvent, NuxtServerHooks, ServerEventHandler, ServerRequestTypes, ServerRouteHandler, ServerRoutes, ServerRouteSegment, ServerTypes } from './types/server.ts'
export type { ConfigSchema } from './types/schema.ts'
export type { NuxtDebugContext, NuxtDebugOptions, NuxtDebugModuleMutationRecord } from './types/debug.ts'
export type { InferInput, InferOutput, StandardJSONSchema, StandardSchema, StandardSchemaIssue, StandardSchemaWithJSONSchema } from './types/standard-schema.ts'

// Schema
export { default as NuxtConfigSchema } from './config/index.ts'
