/**
 * Crash diagnostics gathered while the Desktop runs: subprocess exits, the
 * graphics state at failure, and process memory. This module imports no
 * Electron API so its collection and rendering can be unit tested directly;
 * main.ts reads the values from Electron and passes them in.
 */

/** One departure of a child process, as Electron's `child-process-gone` reports it. */
export interface CrashChildProcessExit {
  /** Electron process type: `GPU`, `Utility`, `Tab`, ... */
  readonly type: string
  /** Electron exit reason: `crashed`, `oom`, `killed`, `clean-exit`, ... */
  readonly reason: string
  readonly exitCode: number
  /** Utility service that exited, when Electron names one. */
  readonly serviceName?: string
  /** Process name Electron provides for some utility processes. */
  readonly name?: string
  /** When the main process observed the exit (epoch milliseconds). */
  readonly observedAt: number
}

/** A graphics-affecting command-line switch of the Desktop process. */
export interface CrashGraphicsSwitch {
  readonly name: string
  /** The switch value; empty when the switch was given without one. */
  readonly value: string
}

/** One GPU device Electron reported through `app.getGPUInfo('basic')`. */
export interface CrashGpuDevice {
  readonly active: boolean
  readonly vendorId: number
  readonly deviceId: number
  readonly vendorString?: string
  readonly deviceString?: string
  readonly driverVendor?: string
  readonly driverVersion?: string
  readonly driverDate?: string
}

/** Memory and identity facts for one process, from `app.getAppMetrics()`. */
export interface CrashProcessMetric {
  readonly pid: number
  readonly type: string
  readonly serviceName?: string
  readonly name?: string
  /** Working set size in KiB. */
  readonly workingSetKiB: number
  /** Peak working set size in KiB. */
  readonly peakWorkingSetKiB: number
  /** Private bytes in KiB, when Electron reports them. */
  readonly privateBytesKiB?: number
}

/** The renderer exit detail from Electron's `render-process-gone` event. */
export interface CrashRendererExit {
  readonly reason: string
  readonly exitCode: number
}

/** Graphics facts captured when a fatal failure is reported. */
export interface CrashGraphics {
  /** `app.isHardwareAccelerationEnabled()`; undefined when it could not be read. */
  readonly hardwareAcceleration?: boolean
  /** `app.getGPUFeatureStatus()`, keyed by Electron feature name. */
  readonly featureStatus: Readonly<Record<string, string>>
  /** GPU devices last reported by `app.getGPUInfo('basic')`. */
  readonly devices: readonly CrashGpuDevice[]
  /** Graphics-affecting switches the process was launched with. */
  readonly switches: readonly CrashGraphicsSwitch[]
}

/** Everything the diagnostics section of a crash report can render. */
export interface CrashDiagnostics {
  /** Present when the report follows a `render-process-gone` event. */
  readonly rendererExit?: CrashRendererExit
  readonly graphics?: CrashGraphics
  readonly processes: readonly CrashProcessMetric[]
  readonly childProcessExits: readonly CrashChildProcessExit[]
  /** Earlier crash report file names still in the logs directory, newest first. */
  readonly previousReports: readonly string[]
}

/**
 * Switches that change the graphics path. Only these are recorded: the raw
 * `process.argv` can carry options or values that do not belong in a report.
 */
export const GRAPHICS_SWITCH_NAMES = [
  'app-disable-renderer',
  'disable-features',
  'disable-gpu',
  'disable-gpu-compositing',
  'disable-gpu-rasterization',
  'disable-gpu-sandbox',
  'disable-gpu-watchdog',
  'disable-software-rasterizer',
  'enable-features',
  'enable-gpu-rasterization',
  'enable-zero-copy',
  'ignore-gpu-blocklist',
  'in-process-gpu',
  'use-angle',
  'use-cmd-decoder',
  'use-gl',
  'use-vulkan',
] as const

/** Child process exits kept for a report; the oldest record is dropped beyond this. */
export const CHILD_PROCESS_EXITS_RETAINED = 20

/** Windows NTSTATUS codes a crashed process commonly exits with. */
const NTSTATUS_NAMES: ReadonlyMap<number, string> = new Map<number, string>([
  [0xC0000005, 'STATUS_ACCESS_VIOLATION'],
  [0xC0000006, 'STATUS_IN_PAGE_ERROR'],
  [0xC0000008, 'STATUS_INVALID_HANDLE'],
  [0xC0000017, 'STATUS_NO_MEMORY'],
  [0xC000001D, 'STATUS_ILLEGAL_INSTRUCTION'],
  [0xC0000025, 'STATUS_NONCONTINUABLE_EXCEPTION'],
  [0xC0000094, 'STATUS_INTEGER_DIVIDE_BY_ZERO'],
  [0xC0000096, 'STATUS_PRIVILEGED_INSTRUCTION'],
  [0xC00000FD, 'STATUS_STACK_OVERFLOW'],
  [0xC0000135, 'STATUS_DLL_NOT_FOUND'],
  [0xC0000139, 'STATUS_ENTRYPOINT_NOT_FOUND'],
  [0xC0000142, 'STATUS_DLL_INIT_FAILED'],
  [0xC0000374, 'STATUS_HEAP_CORRUPTION'],
  [0xC0000409, 'STATUS_STACK_BUFFER_OVERRUN'],
  [0xC0000420, 'STATUS_ASSERTION_FAILURE'],
  [0xC0000602, 'STATUS_FAIL_FAST_EXCEPTION'],
  [0x80000003, 'EXCEPTION_BREAKPOINT'],
])

/**
 * Process-lifetime record of crash-relevant events. Reading a snapshot does not
 * clear the record, so a later report still includes the events before it.
 */
export class CrashDiagnosticLog {
  readonly #exits: CrashChildProcessExit[] = []
  #gpuDevices: readonly CrashGpuDevice[] = []

  /**
   * Remember one `child-process-gone` event.
   * @param details - the event fields Electron reported.
   * @param observedAt - when the main process observed the exit.
   */
  recordChildProcessExit(details: Omit<CrashChildProcessExit, 'observedAt'>, observedAt: Date = new Date()): void {
    this.#exits.push({ ...details, observedAt: observedAt.getTime() })
    if (this.#exits.length > CHILD_PROCESS_EXITS_RETAINED) this.#exits.shift()
  }

  /**
   * Remember the GPU devices reported once by `app.getGPUInfo('basic')`.
   * @param devices - recognised devices; an empty list clears the record.
   */
  rememberGpuDevices(devices: readonly CrashGpuDevice[]): void {
    this.#gpuDevices = [...devices]
  }

  /** @returns the remembered GPU devices. */
  gpuDevices(): readonly CrashGpuDevice[] {
    return [...this.#gpuDevices]
  }

  /** @returns the recorded child process exits, oldest first. */
  childProcessExits(): readonly CrashChildProcessExit[] {
    return [...this.#exits]
  }
}

/**
 * Narrow the opaque value of `app.getGPUInfo('basic')` to the device facts a
 * report records. Malformed entries are skipped rather than trusted.
 * @param info - the raw value Electron resolved.
 * @returns the recognised devices, in Electron's order.
 */
export function gpuDevicesOf(info: unknown): CrashGpuDevice[] {
  if (typeof info !== 'object' || info === null) return []
  const devices = (info as { gpuDevice?: unknown }).gpuDevice
  if (!Array.isArray(devices)) return []
  const result: CrashGpuDevice[] = []
  for (const device of devices as readonly unknown[]) {
    if (typeof device !== 'object' || device === null) continue
    const fields = device as Record<string, unknown>
    if (typeof fields.vendorId !== 'number' || typeof fields.deviceId !== 'number') continue
    result.push({
      active: fields.active === true,
      vendorId: fields.vendorId,
      deviceId: fields.deviceId,
      ...(typeof fields.vendorString === 'string' ? { vendorString: fields.vendorString } : {}),
      ...(typeof fields.deviceString === 'string' ? { deviceString: fields.deviceString } : {}),
      ...(typeof fields.driverVendor === 'string' ? { driverVendor: fields.driverVendor } : {}),
      ...(typeof fields.driverVersion === 'string' ? { driverVersion: fields.driverVersion } : {}),
      ...(typeof fields.driverDate === 'string' ? { driverDate: fields.driverDate } : {}),
    })
  }
  return result
}

/**
 * Format a process exit code for humans: decimal, then the unsigned 32-bit hex,
 * then the Windows NTSTATUS name when the code is a known one. A crashed
 * renderer on Windows exits with its NTSTATUS exception code, which names the
 * fault (for example 0xC0000005 is an access violation).
 * @param exitCode - the code Electron reported, when it reported one.
 * @returns the formatted code; `unknown` when no code was available.
 */
export function describeExitCode(exitCode: number | undefined): string {
  if (exitCode === undefined || !Number.isFinite(exitCode)) return 'unknown'
  const unsigned = exitCode >>> 0
  const hex = `0x${unsigned.toString(16).toUpperCase().padStart(8, '0')}`
  const name = NTSTATUS_NAMES.get(unsigned)
  return name === undefined ? `${String(exitCode)} / ${hex}` : `${String(exitCode)} / ${hex} ${name}`
}

/**
 * Render the diagnostics section of a crash report. Every line is a fact the
 * main process captured; nothing here is inferred.
 * @param diagnostics - the captured facts.
 * @returns the section body; the caller adds the heading.
 */
export function renderCrashDiagnostics(diagnostics: CrashDiagnostics): string {
  const lines: string[] = []
  if (diagnostics.rendererExit !== undefined) {
    lines.push(`renderer exit: ${diagnostics.rendererExit.reason} (exit code ${describeExitCode(diagnostics.rendererExit.exitCode)})`)
  }
  const graphics = diagnostics.graphics
  if (graphics !== undefined) {
    lines.push(`hardware acceleration: ${graphics.hardwareAcceleration === undefined ? 'unknown' : graphics.hardwareAcceleration ? 'enabled' : 'disabled'}`)
    lines.push(`graphics switches: ${graphics.switches.length === 0 ? '(none)' : graphics.switches.map(formatSwitch).join(' ')}`)
    const features = Object.entries(graphics.featureStatus).sort(([a], [b]) => a.localeCompare(b))
    lines.push(`gpu features: ${features.length === 0 ? '(unavailable)' : features.map(([name, status]) => `${name}=${status}`).join(', ')}`)
    if (graphics.devices.length === 0) lines.push('gpu devices: (unavailable)')
    for (const [index, device] of graphics.devices.entries()) lines.push(`gpu device ${String(index)}: ${formatGpuDevice(device)}`)
  }
  if (diagnostics.processes.length === 0) lines.push('processes: (none reported)')
  else {
    lines.push('processes:')
    for (const metric of diagnostics.processes) lines.push(`  ${formatProcess(metric)}`)
  }
  if (diagnostics.childProcessExits.length === 0) lines.push('child process exits: (none)')
  else {
    lines.push('child process exits (oldest first):')
    for (const exit of diagnostics.childProcessExits) lines.push(`  ${formatChildProcessExit(exit)}`)
  }
  if (diagnostics.previousReports.length === 0) lines.push('earlier crash reports: (none)')
  else {
    lines.push('earlier crash reports (newest first):')
    for (const name of diagnostics.previousReports) lines.push(`  ${name}`)
  }
  return lines.join('\n')
}

function formatSwitch(entry: CrashGraphicsSwitch): string {
  return entry.value === '' ? `--${entry.name}` : `--${entry.name}=${entry.value}`
}

function formatGpuDevice(device: CrashGpuDevice): string {
  const model = device.deviceString ?? `device 0x${device.deviceId.toString(16)}`
  const vendor = device.vendorString === undefined
    ? `vendor 0x${device.vendorId.toString(16)}`
    : `${device.vendorString} (vendor 0x${device.vendorId.toString(16)})`
  const driver = device.driverVersion === undefined
    ? 'driver unknown'
    : `driver ${[device.driverVendor, device.driverVersion].filter(part => part !== undefined && part !== '').join(' ')}${device.driverDate === undefined ? '' : ` (${device.driverDate})`}`
  return `${device.active ? 'active' : 'inactive'} ${model} (${vendor}), ${driver}`
}

function formatProcess(metric: CrashProcessMetric): string {
  const label = `${metric.type}${metric.serviceName === undefined ? '' : `/${metric.serviceName}`}${metric.name === undefined ? '' : ` (${metric.name})`}`
  const privateBytes = metric.privateBytesKiB === undefined ? '' : `, private ${String(metric.privateBytesKiB)} KiB`
  return `${label} pid ${String(metric.pid)}: working set ${String(metric.workingSetKiB)} KiB, peak ${String(metric.peakWorkingSetKiB)} KiB${privateBytes}`
}

function formatChildProcessExit(exit: CrashChildProcessExit): string {
  const label = `${exit.type}${exit.serviceName === undefined ? '' : `/${exit.serviceName}`}${exit.name === undefined ? '' : ` (${exit.name})`}`
  return `${new Date(exit.observedAt).toISOString()} ${label}: ${exit.reason} (exit code ${describeExitCode(exit.exitCode)})`
}
