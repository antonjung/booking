// How a booking's dates and times are described. All-day bookings are stored
// with start_time 00:00, duration 48 slots and an inclusive end_date.

export const MAX_DAYS = 31

export interface When {
  date: string
  end_date?: string | null
  all_day?: boolean
  start_time: string
  end_time?: string
  slot_name?: string | null
  duration_slots: number
}

export const lastDate = (b: Pick<When, 'date' | 'end_date'>) => b.end_date || b.date

/** Every date from start to end inclusive, as yyyy-mm-dd. */
export function datesBetween(start: string, end: string): string[] {
  const dates: string[] = []
  const last = Date.parse(`${end}T00:00:00Z`)
  // Stops one past the limit so callers can tell the range is too long
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= last && dates.length <= MAX_DAYS; t += 86400000) {
    dates.push(new Date(t).toISOString().slice(0, 10))
  }
  return dates
}

export const bookingDates = (b: Pick<When, 'date' | 'end_date'>) => datesBetween(b.date, lastDate(b))

const shortDate = (d: string) =>
  new Date(`${d}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

/** " – 5 Mar 2027" for a booking that runs over several days, otherwise "". */
export const untilLabel = (b: Pick<When, 'date' | 'end_date'>) =>
  lastDate(b) > b.date ? ` – ${shortDate(lastDate(b))}` : ''

export function timeRange(b: When): string {
  if (b.all_day) return 'All day'
  const times = `${b.start_time} – ${b.end_time ?? '?'}`
  return b.slot_name ? `${b.slot_name} (${times})` : times
}

/** End time of a booking slot, e.g. 13:00. */
export function slotEnd(s: { start_time: string; duration_slots: number }): string {
  const [h, m] = s.start_time.split(':').map(Number)
  const end = h * 60 + m + s.duration_slots * 30
  return `${String(Math.floor(end / 60)).padStart(2, '0')}:${String(end % 60).padStart(2, '0')}`
}

export function durationLabel(b: When): string {
  if (b.all_day) {
    const days = bookingDates(b).length
    return days === 1 ? '1 day' : `${days} days`
  }
  const hours = Math.floor(b.duration_slots / 2)
  const mins = (b.duration_slots % 2) * 30
  if (hours && mins) return `${hours} hr ${mins} min`
  return hours ? `${hours} hr` : `${mins} min`
}

/** For notification messages. */
export function whenText(b: When): string {
  if (!b.all_day) return b.slot_name ? `on ${b.date} (${b.slot_name}, ${b.start_time})` : `on ${b.date} at ${b.start_time}`
  return lastDate(b) > b.date ? `from ${b.date} to ${lastDate(b)} (all day)` : `on ${b.date} (all day)`
}
