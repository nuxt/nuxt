<script setup lang="ts">
// @ts-expect-error installed by the test
import { value as toProject } from 'redirect-to-project'
// @ts-expect-error installed by the test
import { value as toEsmPackage } from 'redirect-to-esm-package'
// @ts-expect-error installed by the test
import { value as toCjsPackage } from 'redirect-to-cjs-package'
// @ts-expect-error installed by the test
import { value as toSamePackage } from 'redirect-to-same-package'
// @ts-expect-error installed by the test
import { value as toVirtual } from 'redirect-to-virtual'
</script>

<template>
  <ul>
    <li>{{ toProject }}</li>
    <li>{{ toEsmPackage }}</li>
    <li>{{ toCjsPackage }}</li>
    <li>{{ toSamePackage }}</li>
    <li>{{ toVirtual }}</li>
  </ul>
</template>
