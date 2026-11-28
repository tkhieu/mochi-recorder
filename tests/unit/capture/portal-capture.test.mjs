import { describe, it, expect } from 'vitest'
import { createRequire } from 'module'

const require = createRequire(import.meta.url)
const PortalCapture = require('../../../src/main/capture/portal-capture')

describe('PortalCapture', () => {
  describe('buildRegionFilter()', () => {
    const display = { x: 0, y: 0, width: 1920, height: 1080 }

    it('crops the region as fractions of the shared screen and scales to logical size', () => {
      const filter = PortalCapture.buildRegionFilter(
        { x: 480, y: 270, width: 960, height: 540 },
        display
      )
      expect(filter).toBe(
        'crop=w=trunc(iw*0.5/2)*2:h=trunc(ih*0.5/2)*2:x=trunc(iw*0.25):y=trunc(ih*0.25),scale=960:540'
      )
    })

    it('uses coordinates relative to a display with an offset', () => {
      const filter = PortalCapture.buildRegionFilter(
        { x: 1920, y: 0, width: 1280, height: 720 },
        { x: 1920, y: 0, width: 2560, height: 1440 }
      )
      expect(filter).toBe(
        'crop=w=trunc(iw*0.5/2)*2:h=trunc(ih*0.5/2)*2:x=trunc(iw*0):y=trunc(ih*0),scale=1280:720'
      )
    })

    it('clamps a region that overflows the display', () => {
      const filter = PortalCapture.buildRegionFilter(
        { x: 1440, y: 810, width: 960, height: 540 },
        display
      )
      expect(filter).toBe(
        'crop=w=trunc(iw*0.25/2)*2:h=trunc(ih*0.25/2)*2:x=trunc(iw*0.75):y=trunc(ih*0.75),scale=480:270'
      )
    })

    it('keeps the output size even', () => {
      const filter = PortalCapture.buildRegionFilter(
        { x: 407, y: 187, width: 1101, height: 705 },
        display
      )
      expect(filter.endsWith(',scale=1100:704')).toBe(true)
    })

    it('throws when the region is outside the display', () => {
      expect(() =>
        PortalCapture.buildRegionFilter({ x: 2000, y: 0, width: 100, height: 100 }, display)
      ).toThrow('Capture area is outside screen bounds')
    })
  })

  describe('buildVideoFilter()', () => {
    it('labels the region filter for the video input', () => {
      const capture = new PortalCapture()
      capture.setRegion({ x: 0, y: 0, width: 960, height: 540 })
      capture.displayBounds = { x: 0, y: 0, width: 1920, height: 1080 }
      expect(capture.buildVideoFilter(2)).toMatch(/^\[2:v\]crop=.*,scale=960:540\[vout\]$/)
    })

    it('returns null without a region', () => {
      const capture = new PortalCapture()
      expect(capture.buildVideoFilter(0)).toBeNull()
    })
  })

  describe('buildVideoArgs()', () => {
    it('reads the WebM stream from stdin', async () => {
      const capture = new PortalCapture()
      const args = await capture.buildVideoArgs()
      expect(args).toEqual(['-thread_queue_size', '4096', '-f', 'webm', '-i', '-', '-r', '30'])
    })
  })
})

describe('PortalCapture region rounding', () => {
  it('keeps the even region size despite floating point error', () => {
    const filter = PortalCapture.buildRegionFilter(
      { x: 406, y: 186, width: 1100, height: 704 },
      { x: 0, y: 0, width: 1920, height: 1080 }
    )
    expect(filter.endsWith(',scale=1100:704')).toBe(true)
  })
})
