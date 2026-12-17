/** A validation issue, as a {@link StandardSchema} reports it. */
export interface StandardSchemaIssue {
  readonly message: string
  readonly path?: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }> | undefined
}

type StandardSchemaResult<Output> =
  | { readonly value: Output, readonly issues?: undefined }
  | { readonly issues: ReadonlyArray<StandardSchemaIssue> }

/**
 * A schema implementing [Standard Schema](https://standardschema.dev) v1, as Zod, Valibot and ArkType do.
 */
export interface StandardSchema<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly validate: (value: unknown) => StandardSchemaResult<Output> | Promise<StandardSchemaResult<Output>>
    readonly types?: { readonly input: Input, readonly output: Output } | undefined
  }
}

/**
 * A schema implementing [Standard JSON Schema](https://standardschema.dev/json-schema) v1,
 * which can be converted to JSON Schema.
 *
 * Zod and ArkType schemas implement it directly. Wrap a Valibot schema with `toStandardJsonSchema()`
 * from `@valibot/to-json-schema`.
 */
export interface StandardJSONSchema<Input = unknown, Output = Input> {
  readonly '~standard': {
    readonly version: 1
    readonly vendor: string
    readonly types?: { readonly input: Input, readonly output: Output } | undefined
    readonly jsonSchema: {
      readonly input: (options: { readonly target: 'draft-2020-12' | (string & {}) }) => Record<string, unknown>
      readonly output: (options: { readonly target: 'draft-2020-12' | (string & {}) }) => Record<string, unknown>
    }
  }
}

/**
 * A schema implementing both [Standard Schema](https://standardschema.dev) and
 * [Standard JSON Schema](https://standardschema.dev/json-schema), so the values it accepts can be
 * validated and described as JSON Schema.
 */
export type StandardSchemaWithJSONSchema<Input = unknown, Output = Input> = StandardSchema<Input, Output> & StandardJSONSchema<Input, Output>

/** The type a {@link StandardSchema} or {@link StandardJSONSchema} accepts. */
export type InferInput<S extends StandardSchema | StandardJSONSchema> = NonNullable<S['~standard']['types']>['input']

/** The type a {@link StandardSchema} or {@link StandardJSONSchema} produces. */
export type InferOutput<S extends StandardSchema | StandardJSONSchema> = NonNullable<S['~standard']['types']>['output']
