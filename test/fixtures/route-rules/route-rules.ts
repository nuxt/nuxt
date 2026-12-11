export const routeRules = {
  '/h/**': { headers: { 'cache-control': 'private, no-store', 'x-rule': 'h' } },
  '/h/:section/:id': { headers: { 'cache-control': 'public, max-age=600', 'x-rule': 'h-detail' } },
  '/s/**': { headers: { 'cache-control': 'private, no-store', 'x-rule': 's' } },
  '/s/:section/:id': { swr: 600 },
  '/c/**': { headers: { 'cache-control': 'private, no-store', 'access-control-allow-origin': 'https://a.example', 'x-rule': 'c' } },
  '/c/:id': { swr: 600, headers: { 'cache-control': 'public, max-age=600', 'access-control-allow-origin': '*', 'x-rule': 'c-detail' } },
  '/t/:id/:tab': { ssr: false },
  '/u/**': { ssr: false },
  '/u/:id/:tab': { ssr: true },
  '/api/**': { headers: { 'access-control-allow-origin': 'https://a.example', 'x-rule': 'api' } },
  '/api/:id': { headers: { 'access-control-allow-origin': 'https://b.example', 'x-rule': 'api-detail' } },
}
