import { format, stripVTControlCharacters } from 'node:util'
import { expect, vi } from 'vitest'

export interface CapturedConsoleEntry {
  method: 'warn' | 'error' | 'log'
  message: string
  code?: string
}

export interface ConsoleCapture {
  /** Everything logged through `console.warn`, `console.error` and `console.log` since the capture started. */
  entries: () => CapturedConsoleEntry[]
  messages: () => string[]
  codes: () => string[]
  clear: () => void
  restore: () => void
  /** Assert that the only output is the given diagnostics, in order. */
  expectDiagnostics: (codes: string | string[]) => void
  expectNoLogs: () => void
  /** Assert that every message matches one of `patterns`. */
  expectOnly: (patterns: RegExp[]) => void
  /** The messages that match none of `patterns`. */
  unexpected: (patterns: RegExp[]) => string[]
}

/**
 * Silence `console.warn`, `console.error` and `console.log` and record what was logged, so a test can
 * assert its own diagnostics and warnings without printing them.
 */
export function captureConsole (): ConsoleCapture {
  const entries: CapturedConsoleEntry[] = []
  const record = (method: CapturedConsoleEntry['method']) => (...args: unknown[]) => {
    const message = stripVTControlCharacters(format(...args))
    entries.push({ method, message, code: /^\[(NUXT_[A-Z]\d+)\]/m.exec(message)?.[1] })
  }
  const spies = [
    vi.spyOn(console, 'warn').mockImplementation(record('warn')),
    vi.spyOn(console, 'error').mockImplementation(record('error')),
    vi.spyOn(console, 'log').mockImplementation(record('log')),
  ]

  const messages = () => entries.map(entry => entry.message)
  const unexpected = (patterns: RegExp[]) => entries.filter(entry => !patterns.some(pattern => pattern.test(entry.message))).map(entry => entry.message)

  return {
    entries: () => entries,
    messages,
    codes: () => entries.flatMap(entry => entry.code ? [entry.code] : []),
    clear: () => { entries.length = 0 },
    restore: () => { for (const spy of spies) { spy.mockRestore() } },
    expectDiagnostics: (codes) => {
      expect(entries.map(entry => entry.code)).toEqual(Array.isArray(codes) ? codes : [codes])
    },
    expectNoLogs: () => {
      expect(messages()).toEqual([])
    },
    expectOnly: (patterns) => {
      expect(unexpected(patterns)).toEqual([])
    },
    unexpected,
  }
}

/** Run `fn` with console captured, then assert it logged exactly `codes`. */
export function withDiagnostics<T> (fn: () => T, codes: string | string[]): T {
  const logs = captureConsole()
  let result: T
  try {
    result = fn()
  } catch (error) {
    logs.restore()
    throw error
  }
  logs.restore()
  logs.expectDiagnostics(codes)
  return result
}

/** Run `fn` with console captured, then assert it logged exactly `codes`. */
export async function withDiagnosticsAsync<T> (fn: () => Promise<T>, codes: string | string[]): Promise<T> {
  const logs = captureConsole()
  let result: T
  try {
    result = await fn()
  } catch (error) {
    logs.restore()
    throw error
  }
  logs.restore()
  logs.expectDiagnostics(codes)
  return result
}

/** Run `fn` with console captured, then assert every message matches one of `patterns`. */
export function withAllowedLogs<T> (fn: () => T, patterns: RegExp[]): T {
  const logs = captureConsole()
  let result: T
  try {
    result = fn()
  } catch (error) {
    logs.restore()
    throw error
  }
  logs.restore()
  logs.expectOnly(patterns)
  return result
}

/** Run `fn` with console captured, then assert every message matches one of `patterns`. */
export async function withAllowedLogsAsync<T> (fn: () => Promise<T>, patterns: RegExp[]): Promise<T> {
  const logs = captureConsole()
  let result: T
  try {
    result = await fn()
  } catch (error) {
    logs.restore()
    throw error
  }
  logs.restore()
  logs.expectOnly(patterns)
  return result
}
