// Drag and drop for calendar bookings with both mouse and touch (HTML drag and
// drop is unreliable on phones). A mouse drags straight away; a finger has to
// press and hold first, so that swiping and scrolling still work.
//
// Drop targets are elements with data-drop-date. Time grids also set
// data-slot-px, and the drop then includes a time.
import { useEffect, useRef, useState, PointerEvent as ReactPointerEvent } from 'react'
import { Booking } from '../types'

const HOLD_MS = 400
const SLACK_PX = 8
const EDGE_PX = 70

export interface Drop {
  date: string
  /** Pixels from the top of the time grid to the top of the dragged block */
  gridY?: number
  slotPx?: number
}

interface Ghost { x: number; y: number; label: string; over: string | null }

export function useCalendarDrag(
  canDrag: (b: Booking) => boolean,
  onDrop: (b: Booking, fromDate: string, drop: Drop) => void,
) {
  const [ghost, setGhost] = useState<Ghost | null>(null)
  const dragging = useRef(false)
  const cleanup = useRef<() => void>(() => {})

  useEffect(() => {
    // Registered up front: a listener added mid-touch cannot stop scrolling on iOS
    const hold = (e: TouchEvent) => { if (dragging.current) e.preventDefault() }
    window.addEventListener('touchmove', hold, { passive: false })
    return () => {
      window.removeEventListener('touchmove', hold)
      cleanup.current()
    }
  }, [])

  const start = (e: ReactPointerEvent<HTMLElement>, b: Booking, fromDate: string) => {
    if (!canDrag(b) || e.button !== 0) return
    cleanup.current()
    const touch = e.pointerType !== 'mouse'
    const origin = { x: e.clientX, y: e.clientY }
    const point = { ...origin }
    // Only a block in a time grid keeps its grab point
    const el = e.currentTarget
    const grabY = el.closest('[data-slot-px]') ? origin.y - el.getBoundingClientRect().top : 0
    let timer: number | undefined
    let scroller: number | undefined

    const target = () => document.elementFromPoint(point.x, point.y)?.closest<HTMLElement>('[data-drop-date]')
    const show = () => setGhost({ ...point, label: b.facility_name, over: target()?.dataset.dropDate ?? null })

    const begin = () => {
      dragging.current = true
      if (touch) navigator.vibrate?.(30)
      show()
      // Scroll the page, or the day view's own box, when held near an edge
      scroller = window.setInterval(() => {
        const box = document.querySelector<HTMLElement>('[data-drag-scroll]')
        if (box) {
          const r = box.getBoundingClientRect()
          if (point.y < r.top + EDGE_PX) box.scrollTop -= 10
          else if (point.y > r.bottom - EDGE_PX) box.scrollTop += 10
        }
        if (point.y < EDGE_PX) window.scrollBy(0, -10)
        else if (point.y > window.innerHeight - EDGE_PX) window.scrollBy(0, 10)
      }, 30)
    }

    const move = (ev: PointerEvent) => {
      point.x = ev.clientX
      point.y = ev.clientY
      if (dragging.current) { show(); return }
      if (Math.hypot(point.x - origin.x, point.y - origin.y) < SLACK_PX) return
      if (touch) stop() // a swipe or scroll, not a hold
      else begin()
    }

    const up = () => {
      const wasDragging = dragging.current
      const over = target()
      stop()
      if (!wasDragging) return
      // Letting go must not also open the booking or start a new one
      const swallow = (ev: Event) => { ev.stopPropagation(); ev.preventDefault() }
      window.addEventListener('click', swallow, true)
      window.setTimeout(() => window.removeEventListener('click', swallow, true), 50)
      if (!over) return
      const slotPx = Number(over.dataset.slotPx) || undefined
      onDrop(b, fromDate, {
        date: over.dataset.dropDate!,
        slotPx,
        gridY: slotPx ? point.y - over.getBoundingClientRect().top - grabY : undefined,
      })
    }

    function stop() {
      window.clearTimeout(timer)
      window.clearInterval(scroller)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', stop)
      dragging.current = false
      setGhost(null)
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', stop)
    if (touch) timer = window.setTimeout(begin, HOLD_MS)
    cleanup.current = stop
  }

  /** Spread onto a booking's element. */
  const handle = (b: Booking, fromDate: string) => canDrag(b) ? {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => start(e, b, fromDate),
    // Keep the month view's long press and the calendar swipe out of it
    onTouchStart: (e: React.TouchEvent) => e.stopPropagation(),
    onContextMenu: (e: React.MouseEvent) => e.preventDefault(),
    onDragStart: (e: React.DragEvent) => e.preventDefault(),
    'data-draggable': true,
  } : {}

  return { ghost, handle }
}

export type CalendarDrag = ReturnType<typeof useCalendarDrag>
