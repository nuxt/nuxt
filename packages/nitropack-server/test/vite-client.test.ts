import fs from 'node:fs'
import net from 'node:net'
import process from 'node:process'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createMessageDecoder, encodeMessage } from '../src/runtime/vite/ipc.ts'
import { pickSocketPath } from '../src/vite/socket-server.ts'

const options = vi.hoisted(() => ({ socketPath: '', entryPath: '' }))
vi.mock('#internal/nuxt/vite-dev-options', () => ({ default: options }))

const { viteDevFetch } = await import('../src/runtime/vite/client.ts')

const { socketPath, parentDir } = pickSocketPath(process.platform)
options.socketPath = socketPath

const pendingRequests = 5
let connections = 0
const sockets = new Set<net.Socket>()
const server = net.createServer((socket) => {
  sockets.add(socket)
  const connection = ++connections
  let received = 0
  const decoder = createMessageDecoder((json) => {
    const { id } = JSON.parse(json)
    if (connection === 1) {
      if (++received === pendingRequests) {
        socket.destroy()
      }
      return
    }
    socket.write(encodeMessage({ id, type: 'response', data: [] }))
  }, (required, max) => new Error(`${required} > ${max}`))
  socket.on('data', data => decoder.push(data))
})
await new Promise<void>(resolve => server.listen(socketPath, resolve))

afterAll(async () => {
  for (const socket of sockets) {
    socket.destroy()
  }
  await new Promise(resolve => server.close(resolve))
  if (parentDir) {
    fs.rmSync(parentDir, { recursive: true, force: true })
  }
})

describe('vite dev socket client', () => {
  it('retries requests rejected by a closed socket over a single new connection', async () => {
    const results = await Promise.all(Array.from({ length: pendingRequests }, () => viteDevFetch.getInvalidates()))

    expect(results).toEqual(Array.from({ length: pendingRequests }, () => []))
    expect(connections).toBe(2)
  })
})
