import { expect, it } from 'vitest'
import {
  CHILD_PROCESS_EXITS_RETAINED, CrashDiagnosticLog, describeExitCode, gpuDevicesOf, renderCrashDiagnostics,
  type CrashDiagnostics,
} from '../src/crash-diagnostics.ts'

it('formats exit codes as decimal, then unsigned hex, then the known Windows NTSTATUS name', () => {
  expect(describeExitCode(3221225477)).toBe('3221225477 / 0xC0000005 STATUS_ACCESS_VIOLATION')
  expect(describeExitCode(-1073741819)).toBe('-1073741819 / 0xC0000005 STATUS_ACCESS_VIOLATION')
  expect(describeExitCode(0xC0000409)).toBe('3221226505 / 0xC0000409 STATUS_STACK_BUFFER_OVERRUN')
  expect(describeExitCode(1)).toBe('1 / 0x00000001')
  expect(describeExitCode(0)).toBe('0 / 0x00000000')
})

it('reports an exit code it does not have as unknown instead of guessing', () => {
  expect(describeExitCode(undefined)).toBe('unknown')
  expect(describeExitCode(Number.NaN)).toBe('unknown')
  expect(describeExitCode(Number.POSITIVE_INFINITY)).toBe('unknown')
})

it('narrows raw GPU info to recognised devices and drops malformed entries', () => {
  const info = {
    gpuDevice: [
      {
        active: true, vendorId: 0x10de, deviceId: 0x27b1, vendorString: 'NVIDIA Corporation',
        deviceString: 'NVIDIA GeForce RTX 5060 Laptop GPU', driverVendor: 'NVIDIA', driverVersion: '32.0.15.9215', driverDate: '2026-03-15',
      },
      { vendorId: 'invalid', deviceId: 1 },
      null,
      { active: false, vendorId: 0x8086, deviceId: 0xb0a0, vendorString: 7 },
    ],
  }
  expect(gpuDevicesOf(info)).toEqual([
    {
      active: true, vendorId: 0x10de, deviceId: 0x27b1, vendorString: 'NVIDIA Corporation',
      deviceString: 'NVIDIA GeForce RTX 5060 Laptop GPU', driverVendor: 'NVIDIA', driverVersion: '32.0.15.9215', driverDate: '2026-03-15',
    },
    { active: false, vendorId: 0x8086, deviceId: 0xb0a0 },
  ])
  expect(gpuDevicesOf(undefined)).toEqual([])
  expect(gpuDevicesOf({ gpuDevice: 'none' })).toEqual([])
})

it('keeps only the most recent child process exits and never clears the record on read', () => {
  const log = new CrashDiagnosticLog()
  const total = CHILD_PROCESS_EXITS_RETAINED + 5
  for (let index = 0; index < total; index += 1) {
    log.recordChildProcessExit({ type: 'Utility', reason: 'crashed', exitCode: index, serviceName: 'service' },
      new Date(Date.UTC(2026, 11, 30, 15, 0, index)))
  }
  const exits = log.childProcessExits()
  expect(exits).toHaveLength(CHILD_PROCESS_EXITS_RETAINED)
  expect(exits[0]).toEqual({
    type: 'Utility', reason: 'crashed', exitCode: 5, serviceName: 'service', observedAt: Date.UTC(2026, 11, 30, 15, 0, 5),
  })
  expect(exits.at(-1)?.exitCode).toBe(total - 1)
  expect(log.childProcessExits()).toEqual(exits)
})

it('remembers the GPU devices it was given and returns a copy', () => {
  const log = new CrashDiagnosticLog()
  expect(log.gpuDevices()).toEqual([])
  log.rememberGpuDevices([{ active: true, vendorId: 0x10de, deviceId: 0x27b1 }])
  expect(log.gpuDevices()).toEqual([{ active: true, vendorId: 0x10de, deviceId: 0x27b1 }])
  log.rememberGpuDevices([])
  expect(log.gpuDevices()).toEqual([])
})

it('renders the captured facts: renderer exit, graphics state, processes, subprocess exits and earlier reports', () => {
  const diagnostics: CrashDiagnostics = {
    rendererExit: { reason: 'crashed', exitCode: 3221225477 },
    graphics: {
      hardwareAcceleration: true,
      featureStatus: { webgl: 'enabled', gpu_compositing: 'enabled' },
      devices: [{
        active: true, vendorId: 0x10de, deviceId: 0x27b1, vendorString: 'NVIDIA Corporation',
        deviceString: 'NVIDIA GeForce RTX 5060 Laptop GPU', driverVendor: 'NVIDIA', driverVersion: '32.0.15.9215', driverDate: '2026-03-15',
      }],
      switches: [{ name: 'use-angle', value: 'd3d11' }, { name: 'disable-gpu', value: '' }],
    },
    processes: [{ pid: 3896, type: 'Tab', name: 'dsh-app', workingSetKiB: 525000, peakWorkingSetKiB: 600000, privateBytesKiB: 512000 }],
    childProcessExits: [{ type: 'GPU', reason: 'crashed', exitCode: 3221225477, observedAt: Date.UTC(2026, 11, 30, 15, 6, 19) }],
    previousReports: ['crash-2026-12-30T15-06-19-867Z-renderer.log'],
  }
  const text = renderCrashDiagnostics(diagnostics)
  expect(text).toContain('renderer exit: crashed (exit code 3221225477 / 0xC0000005 STATUS_ACCESS_VIOLATION)')
  expect(text).toContain('hardware acceleration: enabled')
  expect(text).toContain('graphics switches: --use-angle=d3d11 --disable-gpu')
  expect(text).toContain('gpu features: gpu_compositing=enabled, webgl=enabled')
  expect(text).toContain('gpu device 0: active NVIDIA GeForce RTX 5060 Laptop GPU (NVIDIA Corporation (vendor 0x10de)), driver NVIDIA 32.0.15.9215 (2026-03-15)')
  expect(text).toContain('  Tab (dsh-app) pid 3896: working set 525000 KiB, peak 600000 KiB, private 512000 KiB')
  expect(text).toContain('  2026-12-30T15:06:19.000Z GPU: crashed (exit code 3221225477 / 0xC0000005 STATUS_ACCESS_VIOLATION)')
  expect(text).toContain('earlier crash reports (newest first):\n  crash-2026-12-30T15-06-19-867Z-renderer.log')
})

it('says a fact was unavailable instead of leaving it out silently', () => {
  const text = renderCrashDiagnostics({
    graphics: { hardwareAcceleration: false, featureStatus: {}, devices: [], switches: [] },
    processes: [], childProcessExits: [], previousReports: [],
  })
  expect(text).toContain('hardware acceleration: disabled')
  expect(text).toContain('graphics switches: (none)')
  expect(text).toContain('gpu features: (unavailable)')
  expect(text).toContain('gpu devices: (unavailable)')
  expect(text).toContain('processes: (none reported)')
  expect(text).toContain('child process exits: (none)')
  expect(text).toContain('earlier crash reports: (none)')
  expect(text).not.toContain('renderer exit:')
})

it('does not invent graphics facts when no graphics snapshot was captured', () => {
  const text = renderCrashDiagnostics({ processes: [], childProcessExits: [], previousReports: [] })
  expect(text).not.toContain('hardware acceleration')
  expect(text).not.toContain('gpu device')
})
