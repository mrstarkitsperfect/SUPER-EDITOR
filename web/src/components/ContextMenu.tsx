import { useEffect, useRef } from 'react'

export interface MenuEntry {
  label?: string
  hint?: string
  onClick?: () => void
  disabled?: boolean
  /** A heading or a divider (no label = divider). */
  kind?: 'heading' | 'divider'
}

/** Right-click menu at the mouse. Closes on click elsewhere, Esc, scroll or after picking. */
export function ContextMenu({ x, y, entries, onClose }: { x: number; y: number; entries: MenuEntry[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const away = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('mousedown', away, true)
    window.addEventListener('keydown', key)
    window.addEventListener('blur', onClose)
    return () => { window.removeEventListener('mousedown', away, true); window.removeEventListener('keydown', key); window.removeEventListener('blur', onClose) }
  }, [onClose])
  // keep it on screen
  const W = 250, H = Math.min(entries.length * 30 + 12, window.innerHeight - 20)
  const left = Math.min(x, window.innerWidth - W - 8), top = Math.min(y, window.innerHeight - H - 8)
  return (
    <div ref={ref} className="ctx-menu" style={{ left, top, width: W, maxHeight: H }} onContextMenu={(e) => e.preventDefault()}>
      {entries.map((e, i) =>
        e.kind === 'divider' ? <hr key={i} /> :
          e.kind === 'heading' ? <div key={i} className="ctx-head">{e.label}</div> :
            <button key={i} disabled={e.disabled} onClick={() => { onClose(); e.onClick?.() }}>
              <span>{e.label}</span>{e.hint && <kbd>{e.hint}</kbd>}
            </button>,
      )}
    </div>
  )
}
