import {
  useEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type RefObject
} from 'react'
import {
  scrollCanvasNodeIntoView,
  type BlueprintCanvasLayout
} from '../utils/blueprint-canvas-layout'
import {
  computeDrawerAvoidance,
  computeFitView,
  zoomAtPoint,
  type CanvasViewport
} from '../utils/blueprint-canvas-viewport'

const IDENTITY_VIEWPORT: CanvasViewport = { scale: 1, translateX: 0, translateY: 0 }

export function useBlueprintCanvasViewport(
  layout: BlueprintCanvasLayout,
  selectedNodeId: string | null
): {
  scrollRef: RefObject<HTMLDivElement | null>
  viewport: CanvasViewport
  fitCanvas: () => void
  onPanPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void
} {
  const [viewport, setViewport] = useState<CanvasViewport>(IDENTITY_VIEWPORT)
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const userAdjustedRef = useRef(false)

  useEffect(() => {
    const container = scrollRef.current
    if (!container || !selectedNodeId) {
      return
    }
    const rafId = window.requestAnimationFrame(() => {
      scrollCanvasNodeIntoView(container, layout, selectedNodeId)
      if (userAdjustedRef.current) {
        return
      }
      const nodeLayout = layout.nodeById[selectedNodeId]
      const stage = nodeLayout ? layout.stages[nodeLayout.stageIndex] : undefined
      if (!stage || container.clientWidth <= 0 || container.clientHeight <= 0) {
        return
      }
      setViewport(
        computeDrawerAvoidance({
          stageX: stage.x,
          stageY: stage.y,
          stageWidth: stage.width,
          stageHeight: stage.height,
          viewportWidth: container.clientWidth,
          viewportHeight: container.clientHeight
        })
      )
    })
    return () => window.cancelAnimationFrame(rafId)
  }, [selectedNodeId, layout])

  useEffect(() => {
    const container = scrollRef.current
    if (!container) {
      return
    }
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault()
      userAdjustedRef.current = true
      const rect = container.getBoundingClientRect()
      const originX = event.clientX - rect.left
      const originY = event.clientY - rect.top
      setViewport((current) =>
        zoomAtPoint(current, current.scale * (event.deltaY < 0 ? 1.08 : 0.92), originX, originY)
      )
    }
    container.addEventListener('wheel', onWheel, { passive: false })
    return () => container.removeEventListener('wheel', onWheel)
  }, [])

  const fitCanvas = (): void => {
    const container = scrollRef.current
    userAdjustedRef.current = false
    if (!container) {
      return
    }
    setViewport(
      computeFitView(layout.width, layout.height, container.clientWidth, container.clientHeight)
    )
  }

  const onPanPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.target !== event.currentTarget) {
      return
    }
    const origin = viewport
    const startX = event.clientX
    const startY = event.clientY
    const move = (ev: PointerEvent): void => {
      userAdjustedRef.current = true
      setViewport({
        ...origin,
        translateX: origin.translateX + ev.clientX - startX,
        translateY: origin.translateY + ev.clientY - startY
      })
    }
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  return { scrollRef, viewport, fitCanvas, onPanPointerDown }
}
