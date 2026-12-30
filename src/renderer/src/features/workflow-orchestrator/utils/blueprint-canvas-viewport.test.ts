import { describe, expect, it } from 'vitest'
import {
  canvasHostSize,
  computeDrawerAvoidance,
  computeFitView,
  shouldResumeAutoScroll,
  zoomAtPoint
} from './blueprint-canvas-viewport'

describe('blueprint canvas viewport', () => {
  it('fits the whole canvas inside the viewport', () => {
    const fit = computeFitView(1000, 400, 500, 400, 0)
    expect(fit.scale).toBeCloseTo(0.5)
    expect(fit.translateX).toBeCloseTo(0)
    const identity = canvasHostSize(1000, 400, { scale: 1, translateX: 0, translateY: 0 })
    expect(identity).toEqual({ width: 1000, height: 400, offsetX: 0, offsetY: 0 })
    const shifted = canvasHostSize(200, 100, { scale: 1, translateX: 80, translateY: -20 })
    expect(shifted.offsetX).toBe(0)
    expect(shifted.offsetY).toBe(-20)
    expect(shifted.width).toBe(280)
    expect(shifted.height).toBe(120)
  })

  it('keeps the selected stage fully inside the space left beside the drawer', () => {
    const view = computeDrawerAvoidance({
      stageX: 0,
      stageY: 40,
      stageWidth: 600,
      stageHeight: 200,
      viewportWidth: 400,
      viewportHeight: 360,
      padding: 20
    })
    const left = view.translateX
    const right = view.translateX + 600 * view.scale
    const top = view.translateY + 40 * view.scale
    const bottom = view.translateY + 240 * view.scale
    expect(left).toBeGreaterThanOrEqual(0)
    expect(right).toBeLessThanOrEqual(400)
    expect(top).toBeGreaterThanOrEqual(0)
    expect(bottom).toBeLessThanOrEqual(360)
  })

  it('zooms around the cursor and pauses auto-scroll away from the bottom', () => {
    const next = zoomAtPoint({ scale: 1, translateX: 0, translateY: 0 }, 2, 100, 40)
    expect(next.scale).toBe(1.6)
    expect(next.translateX).not.toBe(0)
    expect(shouldResumeAutoScroll(0, 100, 400)).toBe(false)
    expect(shouldResumeAutoScroll(280, 100, 400)).toBe(true)
  })
})
