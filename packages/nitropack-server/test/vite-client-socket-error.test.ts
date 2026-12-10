import fs from 'node:fs'
import net from 'node:net'
import process from 'node:process'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createMessageDecoder, encodeMessage } from '../src/runtime/vite/ipc.ts'
import { pickSocketPath } from '../src/vite/socket-server.ts'

const options = vi.hoisted(() => ({ socketPath: '', entryPath: '' }))
vi.mock('#internal/nuxt/vite-dev-options', () => ({ default: options }))

const clientSockets: net.Socket[] = []
const createConnection = net.createConnection
vi.spyOn(net, 'createConnection').mockImplementation((...args: Parameters<typeof net.createConnection>) => {
  const socket = createConnection(...args)
  clientSockets.push(socket)
  return socket
})

const { viteDevFetch } = await import('../src/runtime/vite/client.ts')

const { socketPath, parentDir } = pickSocketPath(process.platform)
options.socketPath = socketPath

let connections = 0
const sockets = new Set<net.Socket>()
const server = net.createServer((socket) => {
  sockets.add(socket)
  const connection = ++connections
  const decoder = createMessageDecoder((json) => {
    const { id } = JSON.parse(json)
    if (connection === 1) {
      clientSockets[0]!.destroy(new Error('socket error'))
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
  it('retries a request whose connected socket errors', async () => {
    await expect(viteDevFetch.getInvalidates()).resolves.toEqual([])
    expect(connections).toBe(2)
  }, 10_000)
})
