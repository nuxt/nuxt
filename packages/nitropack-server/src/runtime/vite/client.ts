import process from 'node:process'
import type { Socket } from 'node:net'
import net from 'node:net'
import { isTest } from 'std-env'
import options from '#internal/nuxt/vite-dev-options'
import type { ViteDevFetch, ViteDevOptions, ViteDevRequestMap } from '../../vite/socket-server.ts'
import { createMessageDecoder, encodeMessage } from './ipc.ts'

export const viteDevOptions: ViteDevOptions = options

const pendingRequests = new Map<number, { resolve: (value: any) => void, reject: (reason?: any) => void }>()
let requestIdCounter = 0
let clientSocket: Socket | undefined
let currentConnectPromise: Promise<Socket> | undefined
const MAX_RETRY_ATTEMPTS = 5
const BASE_RETRY_DELAY_MS = 100
const MAX_RETRY_DELAY_MS = 2000
const REQUEST_TIMEOUT_MS = 60000

/**
 * Calculates exponential backoff delay with jitter.
 * @param attempt - The current attempt number (0-based).
 * @returns Delay in milliseconds.
 */
function calculateRetryDelay (attempt: number): number {
  const exponentialDelay = BASE_RETRY_DELAY_MS * Math.pow(2, attempt)
  const jitter = Math.random() * 0.1 * exponentialDelay // Add 10% jitter
  return Math.min(exponentialDelay + jitter, MAX_RETRY_DELAY_MS)
}

/**
 * Establishes or returns an existing IPC socket connection with retry logic.
 * @returns A promise that resolves with the connected socket.
 */
function connectSocket (): Promise<Socket> {
  if (clientSocket && !clientSocket.destroyed) {
    return Promise.resolve(clientSocket)
  }

  if (currentConnectPromise) {
    return currentConnectPromise
  }

  const thisPromise = new Promise<Socket>((resolve, reject) => {
    if (!viteDevOptions.socketPath) {
      return reject(new Error('Vite Node IPC socket path not configured.'))
    }

    const attemptConnection = (attempt = 0) => {
      const socket = net.createConnection(viteDevOptions.socketPath)
      socket.setNoDelay(true)
      socket.setKeepAlive(true, 30000) // 30s

      const cleanup = () => {
        socket.off('connect', onConnect)
        socket.off('data', onData)
        socket.off('error', onError)
        socket.off('close', onClose)
      }

      const decoder = createMessageDecoder((message) => {
        try {
          const response = JSON.parse(message)
          const requestHandlers = pendingRequests.get(response.id)
          if (requestHandlers) {
            const { resolve: resolveRequest, reject: rejectRequest } = requestHandlers
            if (response.type === 'error') {
              const err: Error & { stack?: string, data?: unknown, status?: number, statusCode?: number, _fromServer?: boolean } = new Error(response.error.message)
              if (response.error.stack) {
                err.stack = response.error.stack
              }
              err.data = response.error.data
              err.statusCode = err.status = response.error.status || response.error.statusCode
              err._fromServer = true
              rejectRequest(err)
            } else {
              resolveRequest(response.data)
            }
            pendingRequests.delete(response.id)
          }
        } catch (parseError) {
          console.warn('vite-dev-client: Failed to parse IPC response:', parseError)
        }
      }, (requiredSize, maxSize) => new Error(`Buffer size limit exceeded: ${requiredSize} > ${maxSize}`))

      let connected = false
      const onConnect = () => {
        connected = true
        clientSocket = socket
        resolve(socket)
      }

      const onData = (data: Buffer) => {
        try {
          decoder.push(data)
        } catch (error) {
          socket.destroy(error instanceof Error ? error : new Error('Buffer management error'))
        }
      }

      const onError = (err: Error) => {
        if (connected) {
          return dropSocket(err)
        }
        cleanup()
        decoder.reset()

        if (attempt < MAX_RETRY_ATTEMPTS) {
          const delay = calculateRetryDelay(attempt)
          setTimeout(() => attemptConnection(attempt + 1), delay)
        } else {
          if (currentConnectPromise === thisPromise) {
            reject(err)
          }
          for (const { reject: rejectRequest } of pendingRequests.values()) {
            rejectRequest(err)
          }
          pendingRequests.clear()
          if (clientSocket === socket) { clientSocket = undefined }
          if (currentConnectPromise === thisPromise) { currentConnectPromise = undefined }
        }
      }

      const dropSocket = (reason: Error) => {
        cleanup()
        decoder.reset()
        for (const { reject: rejectRequest } of pendingRequests.values()) {
          rejectRequest(reason)
        }
        pendingRequests.clear()
        if (clientSocket === socket) { clientSocket = undefined }
        if (currentConnectPromise === thisPromise) { currentConnectPromise = undefined }
      }
      const onClose = () => dropSocket(new Error('IPC connection closed'))

      socket.on('connect', onConnect)
      socket.on('data', onData)
      socket.on('error', onError)
      socket.on('close', onClose)
    }

    attemptConnection()
  })

  currentConnectPromise = thisPromise
  return currentConnectPromise
}

/**
 * Sends a request over the IPC socket with automatic reconnection.
 */
async function sendRequest<T extends keyof ViteDevRequestMap> (type: T, payload: ViteDevRequestMap[T]['request']): Promise<ViteDevRequestMap[T]['response']> {
  const requestId = requestIdCounter++
  let lastError

  // retry the entire request (including reconnection) up to MAX_RETRY_ATTEMPTS times
  for (let requestAttempt = 0; requestAttempt <= MAX_RETRY_ATTEMPTS; requestAttempt++) {
    let socket: Socket | undefined
    try {
      const connected = socket = await connectSocket()

      return await new Promise((resolve, reject) => {
        const timeoutId = setTimeout(() => {
          pendingRequests.delete(requestId)
          reject(new Error(`Request timeout after ${REQUEST_TIMEOUT_MS}ms for type: ${type}`))
        }, REQUEST_TIMEOUT_MS)

        pendingRequests.set(requestId, {
          resolve: (value) => {
            clearTimeout(timeoutId)
            resolve(value)
          },
          reject: (reason) => {
            clearTimeout(timeoutId)
            reject(reason)
          },
        })

        try {
          connected.write(encodeMessage({ id: requestId, type, payload }))
        } catch (error) {
          clearTimeout(timeoutId)
          pendingRequests.delete(requestId)
          reject(error)
        }
      })
    } catch (error) {
      lastError = error
      // Don't retry application-level errors from the server
      if (error && typeof error === 'object' && '_fromServer' in error) {
        break
      }
      if (requestAttempt < MAX_RETRY_ATTEMPTS) {
        const delay = calculateRetryDelay(requestAttempt)
        await new Promise(resolve => setTimeout(resolve, delay))
        // a concurrent retry may already have replaced the socket this attempt used
        if (socket && clientSocket === socket) {
          clientSocket.destroy()
          clientSocket = undefined
          currentConnectPromise = undefined
        }
      }
    }
  }

  throw lastError || new Error('Request failed after all retry attempts')
}

export const viteDevFetch: ViteDevFetch = {
  getCss () {
    return sendRequest('css', undefined)
  },
  getInvalidates () {
    return sendRequest('invalidates', undefined)
  },
  invoke (payload) {
    return sendRequest('invoke', payload)
  },
  fetchModule (moduleId, importer, options) {
    return sendRequest('module', { moduleId, importer, options })
  },
  ensureConnected () {
    return connectSocket()
  },
}

// attempt to pre-establish the IPC connection to reduce latency on first request
let preConnectAttempted = false
function preConnect () {
  if (preConnectAttempted || !viteDevOptions.socketPath) {
    return
  }
  preConnectAttempted = true

  return connectSocket().catch(() => {})
}

if (typeof process !== 'undefined' && !isTest) {
  setTimeout(preConnect, 100)
}
