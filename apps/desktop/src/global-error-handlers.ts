/**
 * Process-level error handlers modelled on Claude Code's startup safety nets.
 *
 * Claude Code 1.0.128 initialises Sentry with `OnUncaughtException` (capture the failure as fatal,
 * then shut down) and `OnUnhandledRejection` in `mode: 'warn'` (print the rejection, keep running).
 * Electron routes neither event to an awaitable call chain, so DSH had no handler for errors raised
 * while the main process was running. This module installs the equivalent handlers without a remote
 * reporter: an uncaught exception enters DSH's own crash report + recovery dialog, and an unhandled
 * rejection is printed with the same explanation Claude Code uses.
 */

/** The process events that can surface an error outside any awaitable call chain. */
export type GlobalErrorEvent = 'uncaughtException' | 'unhandledRejection'

/** The subset of `process` used here; injected by tests so no real listeners are added. */
export interface GlobalErrorTarget {
  on(event: GlobalErrorEvent, listener: (value: unknown, promise?: unknown) => void): unknown
  off(event: GlobalErrorEvent, listener: (value: unknown, promise?: unknown) => void): unknown
}

/** What the installed handlers do with the two events. */
export interface GlobalErrorHandlerOptions {
  /**
   * Routes an uncaught exception into the same fatal recovery every other main-process failure uses:
   * one crash report (with the collected diagnostics) and the recovery dialog. Duplicate reports are
   * ignored by `DesktopFatalRecovery`.
   */
  reportFatal: (error: unknown, source: 'main') => void
  /** Where the unhandled-rejection warning goes. Defaults to `console.warn`. */
  warn?: (message: string) => void
  /** Where the unhandled rejection itself is printed. Defaults to `console.error`. */
  error?: (value: unknown) => void
  /** Event source. Defaults to `process`. */
  target?: GlobalErrorTarget
}

/** Removes what {@link installGlobalErrorHandlers} installed. */
export interface GlobalErrorHandlers {
  dispose(): void
}

/**
 * The explanation printed for a rejection nobody handled, copied verbatim from the Sentry warning
 * Claude Code runs (`OnUnhandledRejection`, mode `warn`), with DSH's product prefix.
 */
const REJECTION_WARNING = [
  'dsh desktop: unhandled promise rejection',
  'This error originated either by throwing inside of an async function without a catch block, or by rejecting a promise which was not handled with .catch(). The promise rejected with the reason:',
].join('\n')

let current: GlobalErrorHandlers | undefined

/**
 * Installs the two process-level listeners once per process.
 *
 * @param options - Hooks and an optional injectable target, used by tests.
 * @returns A handle that removes both listeners. Calling this again returns the same handle.
 */
export function installGlobalErrorHandlers(options: GlobalErrorHandlerOptions): GlobalErrorHandlers {
  if (current !== undefined) return current
  const target: GlobalErrorTarget = options.target ?? process
  // `process` is an EventEmitter. A spawned object that only spreads its own fields (some tests do
  // this to change its platform) keeps those fields but loses `on`/`off`. Installing there would turn
  // the safety net itself into a startup failure, so leave such a target alone.
  if (typeof target.on !== 'function' || typeof target.off !== 'function') return { dispose() {} }
  const warn = options.warn ?? ((message: string) => { console.warn(message) })
  const error = options.error ?? ((value: unknown) => {
    console.error(value instanceof Error && value.stack !== undefined ? value.stack : value)
  })
  const onUncaughtException = (failure: unknown): void => { options.reportFatal(failure, 'main') }
  const onUnhandledRejection = (reason: unknown): void => {
    warn(REJECTION_WARNING)
    error(reason)
  }
  target.on('uncaughtException', onUncaughtException)
  target.on('unhandledRejection', onUnhandledRejection)
  const handle: GlobalErrorHandlers = {
    dispose() {
      target.off('uncaughtException', onUncaughtException)
      target.off('unhandledRejection', onUnhandledRejection)
      if (current === handle) current = undefined
    },
  }
  current = handle
  return handle
}
