export default defineNuxtConfig({
  imports: {
    presets: [
      {
        from: '~/utils/existing',
        imports: ['existingUtil'],
      },
    ],
  },
})
