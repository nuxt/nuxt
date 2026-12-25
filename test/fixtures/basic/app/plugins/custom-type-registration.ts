const blinkingText = { text: '<original-blink>' }

export default definePayloadPlugin((nuxtApp) => {
  definePayloadReducer('BlinkingText', data => data === blinkingText && '_')
  definePayloadReviver('BlinkingText', () => '<revivified-blink>')
  if (import.meta.server) {
    nuxtApp.payload.blinkable = blinkingText
  }
})
