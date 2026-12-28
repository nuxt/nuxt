---
title: "useState"
description: The useState composable creates a reactive and SSR-friendly shared state.
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/state.ts
    size: xs
---

## Usage

```ts
// Create a reactive state and set default value
const count = useState('counter', () => Math.round(Math.random() * 100))
```

:read-more{to="/docs/getting-started/state-management"}

::important
Because the data inside `useState` will be serialized to JSON, it is important that it does not contain anything that cannot be serialized, such as classes, functions or symbols.
::

::warning
`useState` is a reserved function name transformed by the compiler, so you should not name your own function `useState`.
::

:video-accordion{title="Watch a video from Alexander Lichter about why and when to use useState" videoId="mv0WcBABcIk"}

## Using `shallowRef`

If you don't need your state to be deeply reactive, you can combine `useState` with [`shallowRef`](https://vuejs.org/api/reactivity-advanced#shallowref). This can improve performance when your state contains large objects and arrays.

```ts
const state = useState('my-shallow-state', () => shallowRef({ deep: 'not reactive' }))
// isShallow(state) === true
```

## Type

```ts [Signature]
export function useState<T> (init?: () => T | Ref<T>): Ref<T>
export function useState<T> (key: string, init?: () => T | Ref<T>): Ref<T>
```

- `key`: A unique key ensuring that data fetching is properly de-duplicated across requests. If you do not provide a key, then a key that is unique to the file and line number of the instance of [`useState`](/docs/api/composables/use-state) will be generated for you.
- `init`: A function that provides initial value for the state when not initiated. This function can also return a `Ref`. Return a new object on each call, as the value is not cloned.
- `T`: (typescript only) Specify the type of state

::warning
`useState` uses the value returned by `init` directly without cloning it (including when [`clearNuxtState`](/docs/api/utils/clear-nuxt-state) resets the state). When storing an object or array, return a new instance on each call, including any nested objects, instead of a shared constant: on the server, mutating a shared object carries one request's changes into the next.

```ts
const defaults = { theme: 'light' }

// Shared across requests on the server
useState('settings', () => defaults)

// A new object on each call
useState('preferences', () => ({ theme: 'light' }))
```
::

## Troubleshooting

### `Cannot stringify arbitrary non-POJOs`

This error occurs when you try to store a non-serializable payload with `useState`, such as class instances.

If you want to store class instances with `useState` that are not supported by Nuxt, you can use [`definePayloadPlugin`](/docs/api/composables/use-nuxt-app#custom-reducerreviver) to add a custom serializer and deserializer for your classes.

:read-more{to="/docs/api/composables/use-nuxt-app#payload"}
