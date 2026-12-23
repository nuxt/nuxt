<template>
  <div>
    <NuxtLink
      to="/"
      data-testid="to-index"
    >
      Index
    </NuxtLink>
    <div style="height: 200vh" />
    <LazyAsyncDataComponent
      name="visible"
      hydrate-on-visible
    />
    <div style="height: 200vh" />
    <LazyAsyncDataComponent
      name="client-only"
      :server="false"
      hydrate-on-visible
    />
    <div style="height: 200vh" />
    <LazyAsyncDataComponent
      name="custom-cache"
      cache-mode="custom-hydrating"
      hydrate-on-visible
    />
    <div style="height: 200vh" />
    <LazyAsyncDataComponent
      name="bypass-cache"
      cache-mode="bypass"
      hydrate-on-visible
    />
    <div style="height: 200vh" />
    <LazyAsyncDataNested
      name="nested"
      hydrate-on-visible
    />
  </div>
</template>
