import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installGlobalErrorHandlers,
  type GlobalErrorEvent,
  type GlobalErrorHandlerOptions,
  type GlobalErrorHandlers,
  type GlobalErrorTarget,
} from '../src/global-error-handlers.ts'

type Listener = (value: unknown, promise?: unknown) => void

class FakeTarget implements GlobalErrorTarget {
  readonly listeners = new Map<GlobalErrorEvent, Set<Listener>>()

  on(event: GlobalErrorEvent, listener: Listener): void {
    let set = this.listeners.get(event)
    if (set === undefined) {
      set = new Set()
      this.listeners.set(event, set)
    }
    set.add(listener)
  }

  off(event: GlobalErrorEvent, listener: Listener): void {
    this.listeners.get(event)?.delete(listener)
  }

  emit(event: GlobalErrorEvent, value: unknown, promise?: unknown): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(value, promise)
  }

  count(event: GlobalErrorEvent): number {
    return this.listeners.get(event)?.size ?? 0
  }
}

describe('installGlobalErrorHandlers', () => {
  let installed: GlobalErrorHandlers | undefined

  afterEach(() => {
    installed?.dispose()
    installed = undefined
    vi.restoreAllMocks()
  })

  function start(overrides: Partial<Omit<GlobalErrorHandlerOptions, 'reportFatal' | 'target'>> = {}) {
    const target = new FakeTarget()
    const reportFatal = vi.fn()
    installed = installGlobalErrorHandlers({ reportFatal, target, ...overrides })
    return { target, reportFatal }
  }

  it('reports an uncaught exception through fatal recovery as a main-process failure', () => {
    const { target, reportFatal } = start()
    const failure = new Error('boom')
    target.emit('uncaughtException', failure)
    expect(reportFatal).toHaveBeenCalledTimes(1)
    expect(reportFatal).toHaveBeenCalledWith(failure, 'main')
  })

  it('passes a non-Error uncaught value to fatal recovery unchanged', () => {
    const { target, reportFatal } = start()
    target.emit('uncaughtException', 'plain failure')
    expect(reportFatal).toHaveBeenCalledWith('plain failure', 'main')
  })

  it('forwards every uncaught exception; fatal recovery owns deduplication', () => {
    const { target, reportFatal } = start()
    const first = new Error('first')
    const second = new Error('second')
    target.emit('uncaughtException', first)
    target.emit('uncaughtException', second)
    expect(reportFatal.mock.calls).toEqual([[first, 'main'], [second, 'main']])
  })

  it('prints an unhandled rejection without opening fatal recovery', () => {
    const warn = vi.fn()
    const error = vi.fn()
    const { target, reportFatal } = start({ warn, error })
    const rejection = new Error('rejected')
    target.emit('unhandledRejection', rejection)
    expect(reportFatal).not.toHaveBeenCalled()
    expect(warn).toHaveBeenCalledTimes(1)
    const message = warn.mock.calls[0]?.[0]
    expect(message).toContain('dsh desktop: unhandled promise rejection')
    expect(message).toContain('without a catch block')
    expect(message).toContain('not handled with .catch()')
    expect(error).toHaveBeenCalledWith(rejection)
  })

  it('prints the stack of a rejected Error when no console replacement is injected', () => {
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { target, reportFatal } = start()
    const rejection = new Error('nobody awaited this')
    target.emit('unhandledRejection', rejection)
    expect(reportFatal).not.toHaveBeenCalled()
    expect(consoleWarn).toHaveBeenCalledTimes(1)
    expect(consoleWarn.mock.calls[0]?.[0]).toContain('unhandled promise rejection')
    expect(consoleError).toHaveBeenCalledWith(rejection.stack)
  })

  it('prints a non-Error rejection reason unchanged when no console replacement is injected', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { target } = start()
    target.emit('unhandledRejection', 'plain reason')
    expect(consoleError).toHaveBeenCalledWith('plain reason')
  })

  it('installs one pair of listeners even when called again', () => {
    const { target } = start()
    const again = installGlobalErrorHandlers({ reportFatal: vi.fn(), target })
    expect(again).toBe(installed)
    expect(target.count('uncaughtException')).toBe(1)
    expect(target.count('unhandledRejection')).toBe(1)
  })

  it('removes both listeners on dispose and allows a fresh install', () => {
    const { target } = start()
    const first = installed
    installed?.dispose()
    installed = undefined
    expect(target.count('uncaughtException')).toBe(0)
    expect(target.count('unhandledRejection')).toBe(0)
    const reportFatal = vi.fn()
    installed = installGlobalErrorHandlers({ reportFatal, target })
    expect(installed).not.toBe(first)
    expect(target.count('uncaughtException')).toBe(1)
    target.emit('uncaughtException', new Error('again'))
    expect(reportFatal).toHaveBeenCalledWith(expect.any(Error), 'main')
  })

  it('leaves a target that cannot listen alone, so a process test double never breaks startup', () => {
    // Spreading `process` into a plain object (some startup tests do this to change its platform)
    // keeps the fields but loses the EventEmitter methods.
    const stripped = { ...process } as unknown as GlobalErrorTarget
    expect(typeof stripped.on).not.toBe('function')
    const reportFatal = vi.fn()
    installed = installGlobalErrorHandlers({ reportFatal, target: stripped })
    expect(() => installed?.dispose()).not.toThrow()
    expect(reportFatal).not.toHaveBeenCalled()
    // The guard does not burn the singleton: a usable target can still be installed afterwards.
    const usable = new FakeTarget()
    installed = installGlobalErrorHandlers({ reportFatal, target: usable })
    expect(usable.count('uncaughtException')).toBe(1)
    expect(usable.count('unhandledRejection')).toBe(1)
  })
})
