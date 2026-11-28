import { describe, it, expect } from 'vitest'

describe('env-detector', () => {
  describe('detectAudioBackend() - edge cases', () => {
    it('should return pulse as default if ffmpegPath is null', async () => {
      const { detectAudioBackend } = await import('../../../src/main/utils/env-detector.js')
      const result = detectAudioBackend(null)
      expect(result).toBe('pulse')
    })

    it('should return pulse as default if ffmpegPath is undefined', async () => {
      const { detectAudioBackend } = await import('../../../src/main/utils/env-detector.js')
      const result = detectAudioBackend(undefined)
      expect(result).toBe('pulse')
    })

    it('should return pulse as default if ffmpegPath is empty string', async () => {
      const { detectAudioBackend } = await import('../../../src/main/utils/env-detector.js')
      const result = detectAudioBackend('')
      expect(result).toBe('pulse')
    })
  })

  describe('getSystemAudioMonitorALSA()', () => {
    it('should return default', async () => {
      const { getSystemAudioMonitorALSA } = await import('../../../src/main/utils/env-detector.js')
      const result = getSystemAudioMonitorALSA()
      expect(result).toBe('default')
    })
  })

  describe('getSystemMicrophoneALSA()', () => {
    it('should return a string value', async () => {
      const { getSystemMicrophoneALSA } = await import('../../../src/main/utils/env-detector.js')
      const result = getSystemMicrophoneALSA()
      expect(typeof result).toBe('string')
    })
  })
})

describe('detectWaylandBackend()', () => {
  it('uses wf-recorder on Hyprland', async () => {
    const { detectWaylandBackend } = await import('../../../src/main/utils/env-detector.js')
    expect(detectWaylandBackend({ HYPRLAND_INSTANCE_SIGNATURE: 'abc' })).toBe('wf-recorder')
  })

  it('uses wf-recorder on Sway', async () => {
    const { detectWaylandBackend } = await import('../../../src/main/utils/env-detector.js')
    expect(detectWaylandBackend({ SWAYSOCK: '/run/user/1000/sway.sock' })).toBe('wf-recorder')
  })

  it('uses the portal on GNOME, KDE and unknown compositors', async () => {
    const { detectWaylandBackend } = await import('../../../src/main/utils/env-detector.js')
    expect(detectWaylandBackend({ XDG_CURRENT_DESKTOP: 'GNOME' })).toBe('portal')
    expect(detectWaylandBackend({ XDG_CURRENT_DESKTOP: 'KDE' })).toBe('portal')
    expect(detectWaylandBackend({})).toBe('portal')
  })

  it('honours MOCHI_WAYLAND_BACKEND', async () => {
    const { detectWaylandBackend } = await import('../../../src/main/utils/env-detector.js')
    expect(detectWaylandBackend({ HYPRLAND_INSTANCE_SIGNATURE: 'abc', MOCHI_WAYLAND_BACKEND: 'portal' })).toBe('portal')
    expect(detectWaylandBackend({ MOCHI_WAYLAND_BACKEND: ' WF-Recorder ' })).toBe('wf-recorder')
  })

  it('ignores an unknown MOCHI_WAYLAND_BACKEND value', async () => {
    const { detectWaylandBackend } = await import('../../../src/main/utils/env-detector.js')
    expect(detectWaylandBackend({ MOCHI_WAYLAND_BACKEND: 'pipewire', SWAYSOCK: 's' })).toBe('wf-recorder')
  })
})

describe('shouldRelaunchWithX11()', () => {
  const wayland = { WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }
  const argv = ['/opt/Mochi/mochi', '--no-sandbox']

  it('relaunches on a Wayland session with XWayland', async () => {
    const { shouldRelaunchWithX11 } = await import('../../../src/main/utils/env-detector.js')
    expect(shouldRelaunchWithX11(wayland, argv)).toBe(true)
  })

  it('does not relaunch when --ozone-platform was passed on the command line', async () => {
    const { shouldRelaunchWithX11 } = await import('../../../src/main/utils/env-detector.js')
    expect(shouldRelaunchWithX11(wayland, [...argv, '--ozone-platform=x11'])).toBe(false)
    expect(shouldRelaunchWithX11(wayland, [...argv, '--ozone-platform=wayland'])).toBe(false)
  })

  it('does not relaunch on X11 or without XWayland', async () => {
    const { shouldRelaunchWithX11 } = await import('../../../src/main/utils/env-detector.js')
    expect(shouldRelaunchWithX11({ DISPLAY: ':0' }, argv)).toBe(false)
    expect(shouldRelaunchWithX11({ WAYLAND_DISPLAY: 'wayland-0' }, argv)).toBe(false)
  })

  it('does not relaunch when MOCHI_NATIVE_WAYLAND=1', async () => {
    const { shouldRelaunchWithX11 } = await import('../../../src/main/utils/env-detector.js')
    expect(shouldRelaunchWithX11({ ...wayland, MOCHI_NATIVE_WAYLAND: '1' }, argv)).toBe(false)
  })
})
