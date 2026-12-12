<template>
  <div>
    <p data-testid="shell-text">
      shell content before the upstream failure
    </p>
    <Suspense>
      <UpstreamStreamError />
      <template #fallback>
        <div data-testid="fallback">
          loading...
        </div>
      </template>
    </Suspense>
  </div>
</template>
