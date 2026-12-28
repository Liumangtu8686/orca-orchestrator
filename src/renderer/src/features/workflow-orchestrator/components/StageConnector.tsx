import React from 'react'

// Matches NodeEntityCard height (~94px) + vertical gap-3 (12px)
const CARD_PITCH_PX = 106
const CONNECTOR_WIDTH_PX = 96

function computeCardCenterYs(count: number, totalHeight: number): number[] {
  const safeCount = Math.max(1, count)
  const mid = totalHeight / 2
  const span = (safeCount - 1) * CARD_PITCH_PX
  const first = mid - span / 2
  return Array.from({ length: safeCount }, (_, i) => first + i * CARD_PITCH_PX)
}

type StageConnectorSvgProps = {
  leftCount: number
  rightCount: number
}

/** Crisp SVG hairline fork/merge curves connecting parallel and linear orchestration stages. */
export function StageConnectorSvg({
  leftCount,
  rightCount
}: StageConnectorSvgProps): React.JSX.Element {
  const maxCount = Math.max(1, leftCount, rightCount)
  const height = Math.max(112, maxCount * CARD_PITCH_PX)
  const midY = height / 2
  const midX = CONNECTOR_WIDTH_PX / 2
  const leftYs = computeCardCenterYs(leftCount, height)
  const rightYs = computeCardCenterYs(rightCount, height)

  const paths: string[] = []
  if (leftCount === 1 && rightCount === 1) {
    paths.push(`M 0 ${midY} L ${CONNECTOR_WIDTH_PX} ${midY}`)
  } else {
    for (const y of leftYs) {
      if (Math.abs(y - midY) < 0.5) {
        paths.push(`M 0 ${midY} L ${midX} ${midY}`)
      } else {
        paths.push(`M 0 ${y} C ${midX * 0.52} ${y}, ${midX * 0.48} ${midY}, ${midX} ${midY}`)
      }
    }
    for (const y of rightYs) {
      if (Math.abs(y - midY) < 0.5) {
        paths.push(`M ${midX} ${midY} L ${CONNECTOR_WIDTH_PX} ${midY}`)
      } else {
        const c1 = midX + midX * 0.48
        const c2 = midX + midX * 0.52
        paths.push(`M ${midX} ${midY} C ${c1} ${midY}, ${c2} ${y}, ${CONNECTOR_WIDTH_PX} ${y}`)
      }
    }
  }

  return (
    <svg
      width={CONNECTOR_WIDTH_PX}
      height={height}
      viewBox={`0 0 ${CONNECTOR_WIDTH_PX} ${height}`}
      className="pointer-events-none block shrink-0 overflow-visible"
      aria-hidden
    >
      {paths.map((d, idx) => (
        <path
          key={idx}
          d={d}
          fill="none"
          stroke="rgba(255, 255, 255, 0.16)"
          strokeWidth={1.15}
          strokeLinecap="round"
        />
      ))}
    </svg>
  )
}
