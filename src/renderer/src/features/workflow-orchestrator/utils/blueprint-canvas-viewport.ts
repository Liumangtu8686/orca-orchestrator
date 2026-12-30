export type CanvasViewport = {
  scale: number
  translateX: number
  translateY: number
}

export const CANVAS_ZOOM_MIN = 0.45
export const CANVAS_ZOOM_MAX = 1.6

export function clampCanvasZoom(scale: number): number {
  if (!Number.isFinite(scale)) {
    return 1
  }
  return Math.min(CANVAS_ZOOM_MAX, Math.max(CANVAS_ZOOM_MIN, scale))
}

export function computeFitView(
  contentWidth: number,
  contentHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  padding = 32
): CanvasViewport {
  if (contentWidth <= 0 || contentHeight <= 0 || viewportWidth <= 0 || viewportHeight <= 0) {
    return { scale: 1, translateX: 0, translateY: 0 }
  }
  const availW = Math.max(1, viewportWidth - padding * 2)
  const availH = Math.max(1, viewportHeight - padding * 2)
  const scale = clampCanvasZoom(Math.min(availW / contentWidth, availH / contentHeight, 1))
  return {
    scale,
    translateX: (viewportWidth - contentWidth * scale) / 2,
    translateY: Math.max(padding, (viewportHeight - contentHeight * scale) / 2)
  }
}

/** Pan/zoom so the selected stage sits fully inside the viewport that remains beside the drawer. */
export function computeDrawerAvoidance(args: {
  stageX: number
  stageY: number
  stageWidth: number
  stageHeight: number
  viewportWidth: number
  viewportHeight: number
  padding?: number
}): CanvasViewport {
  const padding = args.padding ?? 24
  if (
    args.viewportWidth <= 0 ||
    args.viewportHeight <= 0 ||
    args.stageWidth <= 0 ||
    args.stageHeight <= 0
  ) {
    return { scale: 1, translateX: 0, translateY: 0 }
  }
  const availW = Math.max(1, args.viewportWidth - padding * 2)
  const availH = Math.max(1, args.viewportHeight - padding * 2)
  const scale = clampCanvasZoom(Math.min(availW / args.stageWidth, availH / args.stageHeight, 1))
  const centerX = args.stageX + args.stageWidth / 2
  const centerY = args.stageY + args.stageHeight / 2
  return {
    scale,
    translateX: args.viewportWidth / 2 - centerX * scale,
    translateY: args.viewportHeight / 2 - centerY * scale
  }
}

/** Sized scroll surface that includes translated content so Fit/pan is not clipped. */
export function canvasHostSize(
  contentWidth: number,
  contentHeight: number,
  viewport: CanvasViewport
): { width: number; height: number; offsetX: number; offsetY: number } {
  const scaledW = contentWidth * viewport.scale
  const scaledH = contentHeight * viewport.scale
  const offsetX = Math.min(0, viewport.translateX)
  const offsetY = Math.min(0, viewport.translateY)
  return {
    offsetX,
    offsetY,
    width: Math.max(scaledW, viewport.translateX + scaledW) - offsetX,
    height: Math.max(scaledH, viewport.translateY + scaledH) - offsetY
  }
}

export function zoomAtPoint(
  current: CanvasViewport,
  nextScale: number,
  originX: number,
  originY: number
): CanvasViewport {
  const scale = clampCanvasZoom(nextScale)
  const ratio = scale / (current.scale || 1)
  return {
    scale,
    translateX: originX - (originX - current.translateX) * ratio,
    translateY: originY - (originY - current.translateY) * ratio
  }
}

/** True when the reader is already near the bottom and auto-scroll should continue. */
export function shouldResumeAutoScroll(
  scrollTop: number,
  clientHeight: number,
  scrollHeight: number,
  threshold = 28
): boolean {
  if (clientHeight <= 0) {
    return true
  }
  return scrollHeight - (scrollTop + clientHeight) <= threshold
}
