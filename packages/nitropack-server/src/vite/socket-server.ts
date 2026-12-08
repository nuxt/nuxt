import process from 'node:process'
import type { Socket } from 'node:net'
import net from 'node:net'
import os from 'node:os'
import fs from 'node:fs'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { win32 as pathWin32 } from 'node:path'
import { dirname, join } from 'pathe'
import { bundlerDiagnostics, collectDevCss } from '@nuxt/kit/internal'
import type { HotPayload, ViteDevServer } from 'vite'
import type { FetchFunctionOptions, FetchResult } from 'vite/module-runner'
import type { Nuxt } from '@nuxt/schema'

import type { ViteNodeErrorData } from '../runtime/vite/runner.ts'
import { createMessageDecoder, encodeMessage } from '../runtime/vite/ipc.ts'

/**
 * Serialise a Vite transform failure for transport over the vite-node socket, keeping the
 * metadata an error handler needs to render an exact location.
 *
 * `file` is preferred over `moduleId`, since an id such as `/app.vue` reads as an absolute
 * path but is relative to the environment root, so an error naming it cannot be opened.
 */
export function serializeViteNodeError (error: any, moduleId: string, file?: string): ViteNodeErrorData {
  const errorData: ViteNodeErrorData = {
    code: 'VITE_ERROR',
    id: file || moduleId,
    stack: error.stack || '',
    message: error.message || '',
  }
  if (typeof error.name === 'string' && error.name !== 'Error') { errorData.name = error.name }
  if (error.frame) { errorData.frame = error.frame }
  if (error.loc) { errorData.loc = { file: error.loc.file || file || error.id, line: error.loc.line, column: error.loc.column } }
  if (error.plugin) { errorData.plugin = error.plugin }
  if (error.pluginCode) { errorData.pluginCode = error.pluginCode }
  return errorData
}

interface ErrorPartial {
  status?: number
  message: string
  data?: ViteNodeErrorData
}

export interface ViteNodeRequestMap {
  css: {
    request: undefined
    response: string[]
  }
  invalidates: {
    request: undefined
    response: string[]
  }
  invoke: {
    request: HotPayload
    response: { result: any } | { error: any }
  }
  module: {
    request: { moduleId: string, importer?: string, options?: FetchFunctionOptions }
    response: FetchResult
  }
}

type RequestOf = {
  [K in keyof ViteNodeRequestMap]: {
    id: number
    type: K
    payload: ViteNodeRequestMap[K]['request']
  }
}

type ViteNodeRequest = RequestOf[keyof RequestOf]

export interface ViteNodeFetch {
  /** Gets the CSS the SSR module graph has loaded. */
  getCss(): Promise<string[]>
  /** Gets the list of invalidated files. */
  getInvalidates(): Promise<string[]>
  /** Calls an invoke handler of the SSR environment other than `fetchModule`. */
  invoke(payload: HotPayload): Promise<{ result: any } | { error: any }>
  /** Fetches a module. */
  fetchModule(moduleId: string, importer?: string, options?: FetchFunctionOptions): Promise<FetchResult>
  /** Ensures the IPC socket is connected. */
  ensureConnected(): Promise<Socket>
}

export interface SocketPathInfo {
  socketPath: string
  /** mkdtemp directory we own; cleaned up on close. Undefined for Windows pipes. */
  parentDir?: string
}

// only exported for tests
export function pickSocketPath (platform: NodeJS.Platform, tmpdir: string = os.tmpdir()): SocketPathInfo {
  const socketName = 'nuxt.sock'
  const socketDir = `nuxt-vite-`

  if (platform === 'win32') {
    // use `node:path/win32` so the `\\.\pipe\...` separators stay as backslashes
    // (for deno compatibility) plus enough randomness to avoid collisions and being predictable
    return { socketPath: pathWin32.join(String.raw`\\.\pipe`, socketDir + randomUUID().slice(0, 8)) }
  }

  // creates a random suffix and avoids collisions
  let parentDir = fs.mkdtempSync(join(tmpdir, socketDir))

  // macOS's per-user $TMPDIR can be too long so fall back to /tmp when the
  // full path exceeds the limit
  if (Buffer.byteLength(join(parentDir, socketName)) >
    (platform === 'linux' ? 108 : /* macOS */ 104)) {
    parentDir = join('/tmp', socketDir + randomUUID().slice(0, 8))
    // The socket needs its own 0700 directory to gate access on macOS/BSD.
    // See https://github.com/advisories/GHSA-534h-c3cw-v3h9
    fs.mkdirSync(parentDir, { mode: 0o700 })
  }

  fs.chmodSync(parentDir, 0o700)

  return { socketPath: join(parentDir, socketName), parentDir }
}

export function createViteNodeSocketServer (nuxt: Nuxt, viteServer: ViteDevServer, socketPath: string, collectInvalidates: () => string[]): net.Server {
  const ssr = viteServer.environments.ssr

  const server = net.createServer((socket) => {
    socket.setNoDelay(true)
    socket.setKeepAlive(true, 0)

    async function processMessage (request: ViteNodeRequest) {
      try {
        switch (request.type) {
          case 'css': {
            sendResponse<typeof request.type>(socket, request.id, collectDevCss(nuxt, ssr.moduleGraph))
            return
          }
          case 'invalidates': {
            sendResponse<typeof request.type>(socket, request.id, collectInvalidates())
            return
          }
          case 'invoke': {
            sendResponse<typeof request.type>(socket, request.id, await ssr.hot.handleInvoke(request.payload))
            return
          }
          case 'module': {
            if (request.payload.moduleId === '/') {
              throw { status: 400, message: 'Invalid moduleId' } satisfies ErrorPartial
            }
            const { moduleId, importer, options } = request.payload
            const response = await ssr.fetchModule(moduleId, importer, options)
              .catch(async (err) => {
                const file = ssr.moduleGraph.getModuleById(request.payload.moduleId)?.file ?? undefined
                const errorData = serializeViteNodeError(err, request.payload.moduleId, file)

                if (!errorData.frame && err.code === 'PARSE_ERROR') {
                  try {
                    errorData.frame = await viteServer.environments.client.transformRequest(request.payload.moduleId)
                      .then(res => `${err.message || ''}\n${res?.code}`).catch(() => undefined)
                  } catch {
                    // Ignore transform errors
                  }
                }
                throw { data: errorData, message: err.message || 'Error fetching module' } satisfies ErrorPartial
              })
            sendResponse<typeof request.type>(socket, request.id, response)
            return
          }
          default:
            // @ts-expect-error this should never happen
            throw { status: 400, message: `Unknown request type: ${request.type}` } satisfies ErrorPartial
        }
      } catch (error: any) {
        sendError(socket, request.id, error)
      }
    }

    const decoder = createMessageDecoder((json) => {
      let request: any
      try {
        request = JSON.parse(json)
      } catch (parseError) {
        throw new Error(`Invalid JSON in message: ${parseError instanceof Error ? parseError.message : 'Unknown parse error'}`, { cause: parseError })
      }
      processMessage(request).catch((error) => {
        sendError(socket, request?.id || 'unknown', error)
      })
    }, (requiredSize, maxSize) => bundlerDiagnostics.NUXT_B7012({ requiredSize, maxSize }))

    socket.on('data', (data) => {
      try {
        decoder.push(data)
      } catch (error) {
        socket.destroy(error instanceof Error ? error : new Error('Buffer management error'))
      }
    })
    socket.on('error', decoder.reset)
    socket.on('close', decoder.reset)
  })

  if (!socketPath) {
    throw bundlerDiagnostics.NUXT_B7013({}, { method: 'error' })
  }

  listenAndRestrict(server, socketPath)
  server.on('error', () => {})

  return server
}

export function listenAndRestrict (server: net.Server, socketPath: string): void {
  const isWindowsPipe = socketPath.startsWith('\\\\.\\pipe\\')
  if (isWindowsPipe) {
    server.listen(socketPath)
    return
  }
  // 1. the 0700 parent directory (created by pickSocketPath) is the access-control
  //    boundary, since AF_UNIX connect requires +x on every parent.
  // 2. The post-listen chmod 0600 protects the socket file itself.
  // 3. The umask wrap tightens the in-process window between bind(2) and the chmod,
  //    where the file would otherwise briefly exist with the default umask
  //    and be observable to other code.
  const previousUmask = process.umask(0o077)
  try {
    server.listen(socketPath, () => {
      try {
        fs.chmodSync(socketPath, 0o600)
      } catch (error) {
        bundlerDiagnostics.NUXT_B7018({ cause: error })
        server.close()
        try {
          fs.rmSync(dirname(socketPath), { recursive: true, force: true })
        } catch {
          // mkdtemp directory cleanup is best-effort
        }
      }
    })
  } finally {
    process.umask(previousUmask)
  }
}

function sendResponse<T extends keyof ViteNodeRequestMap> (
  socket: net.Socket,
  id: number,
  data: ViteNodeRequestMap[T]['response'],
): undefined {
  try {
    socket.write(encodeMessage({ id, type: 'response', data }))
  } catch (error) {
    sendError(socket, id, error)
  }
}

function sendError (socket: net.Socket, id: number, error: any) {
  const { message, stack, status, statusText, data } = error
  socket.write(encodeMessage({ id, type: 'error', error: { message, stack, status, statusText, data } }))
}

export type ViteNodeServerOptions = {
  socketPath: string
  entryPath: string
  warmupPath?: string
}
