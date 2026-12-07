---
title: "$cookie"
description: ""
minimalVersion: "5.0"
links:
  - label: Source
    icon: i-simple-icons-github
    to: https://github.com/nuxt/nuxt/blob/main/packages/nuxt/src/app/composables/cookie.ts
    size: xs
---

## Usage

```ts
import {$cookie} from 'nuxt/app'
import type {UseCookieOptions} from 'nuxt/app'

const opts: UseCookieOptions = {}
// ---cut---
$cookie.get('session', opts)
$cookie.getAll(opts)
$cookie.has('session', opts)
$cookie.set('session', 'value', opts)
$cookie.remove('session')
const stop = $cookie.onChange('session', (newValue) => {
  console.log(newValue)
}, opts)
```

## `$cookie` factory

```ts
import type {CookieOptions} from 'nuxt/app'

const opts: CookieOptions = {}
// ---cut---
const $myCookie = $cookie.create(opts)
```

## Examples

## `$cookie` vs `useCookie`
