<template>
  <div>
    <p data-testid="shell-text">
      shell content before the unhandled error
    </p>
    <Suspense>
      <UnhandledStreamError />
      <template #fallback>
        <div data-testid="fallback">
          loading...
        </div>
      </template>
    </Suspense>
  </div>
</template>
