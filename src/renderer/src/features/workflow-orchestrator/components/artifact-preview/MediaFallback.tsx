import React from 'react'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../shared/execution-host/execution-host'

export function MediaFallback({
  name,
  detail,
  folder
}: {
  name: string
  detail: string
  folder: string
}): React.JSX.Element {
  return (
    <div
      data-testid="artifact-media-fallback"
      className="flex w-full flex-col items-start gap-1 bg-[#141416] p-2 text-left"
    >
      <span className="w-full truncate text-[11px] text-[#E4E4E7]">{name}</span>
      <span className="text-[10px] leading-snug text-[#FCA5A5]">{detail}</span>
      {folder ? (
        <button
          type="button"
          className="text-[10px] text-[#7DD3FC] hover:underline"
          onClick={(event) => {
            event.stopPropagation()
            void window.api?.shell.openFilePath(folder, LOCAL_EXECUTION_HOST_ID)
          }}
        >
          打开所在文件夹
        </button>
      ) : null}
    </div>
  )
}
