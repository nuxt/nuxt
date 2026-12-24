---
title: 'definePage'
description: 'Set the path, name, aliases and param parsers of a page.'
links:
  - label: Docs
    icon: i-simple-icons-vuedotjs
    to: https://router.vuejs.org/file-based-routing/extending-routes
    size: xs
---

`definePage` is a compiler macro of Vue Router. It changes the route of a page in the [`app/pages/`](/docs/directory-structure/app/pages) directory. Nuxt reads it when it compiles the routes, and removes it from the component.

## Usage

```vue [app/pages/users/[id\\].vue]
<script setup lang="ts">
definePage({
  name: 'user',
  alias: ['/people/:id'],
  params: {
    path: { id: 'int' },
    query: { tab: { default: 'posts' } },
  },
})

const route = useRoute('user')
// `/users/42` gives `{ id: 42, tab: 'posts' }`
console.log(route.params)
</script>
```

All values must be static: you cannot use variables or functions of the component.

## `definePage()` or `definePageMeta()`

| Option                                                       | `definePage()` | `definePageMeta()` |
| ------------------------------------------------------------ | -------------- | ------------------ |
| `name`, `path`, `alias`, `props`                             | yes            | yes                |
| Param parsers (`params`)                                     | yes            | no                 |
| Static `meta`                                                | in `meta`      | at the top level   |
| `middleware`, `layout`, `validate`, `redirect`, transitions  | no             | yes                |

A page can use both macros. Do not set the same option in both.

## Options

- `name`: the name of the route. By default, it is the path of the file, for example `/users/[id]`.
- `path`: a path that replaces the path of the file. The new path does not use the param parsers of the file name. Set them in `params.path`.
- `alias`: one path or a list of paths that also match the page. The params of an alias use the parsers of the page.
- `props`: `true` passes the params to the page as props.
- `meta`: static values for `route.meta`.
- `params.path`: the parser of each path param, for example `{ id: 'int' }`. Use `null` to remove the parser of the file name.
- `params.query`: the query params to read. Each one is a parser name or an object:
  - `parser`: the name of the parser. Without it, the value is a string.
  - `format`: `'value'` for one value (the last one in the URL) or `'array'`.
  - `default`: the value to use when the param is missing or not valid.
  - `required`: `true` makes the route not match when the param is missing or not valid.
- `params.query.$parsers`: a list of query parsers from [`app/params/`](/docs/directory-structure/app/params#query-and-hash).
- `params.hash`: one hash param, for example `{ section: 'int' }`.

Parsed query and hash params are in `route.params`, next to the path params. `route.query` and `route.hash` keep the text of the URL.

:read-more{to="/docs/directory-structure/app/params"}

:read-more{to="https://router.vuejs.org/experimental/param-parsers"}
