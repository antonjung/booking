import { useState, useEffect, FormEvent } from 'react'
import client from '../api/client'
import { TimeSlot } from '../types'
import { slotEnd } from '../lib/when'

// Every half hour, 00:00 to 24:00
const TIMES = Array.from({ length: 49 }, (_, i) =>
  `${String(Math.floor(i / 2)).padStart(2, '0')}:${i % 2 ? '30' : '00'}`)
const toIndex = (t: string) => TIMES.indexOf(t)

const empty = { name: '', start: '09:00', end: '13:00' }

function message(err: unknown) {
  return (err as { response?: { data?: { error?: string } } })?.response?.data?.error || 'Something went wrong'
}

export default function BookingSlots() {
  const [slots, setSlots] = useState<TimeSlot[]>([])
  const [form, setForm] = useState(empty)
  const [editId, setEditId] = useState<number | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const load = () => client.get('/timeslots').then(r => setSlots(r.data)).catch(e => setError(message(e)))
  useEffect(() => { load() }, [])

  const reset = () => { setForm(empty); setEditId(null) }

  const save = async (e: FormEvent) => {
    e.preventDefault()
    setError('')
    setSaving(true)
    const body = { name: form.name, start_time: form.start, duration_slots: toIndex(form.end) - toIndex(form.start) }
    try {
      if (editId) await client.put(`/timeslots/${editId}`, body)
      else await client.post('/timeslots', body)
      reset()
      await load()
    } catch (err) {
      setError(message(err))
    } finally {
      setSaving(false)
    }
  }

  const remove = async (slot: TimeSlot) => {
    if (!confirm(`Delete the "${slot.name}" slot? Existing bookings keep their times.`)) return
    try {
      await client.delete(`/timeslots/${slot.id}`)
      if (editId === slot.id) reset()
      await load()
    } catch (err) {
      setError(message(err))
    }
  }

  return (
    <div className="card space-y-4">
      <div>
        <h2>Booking slots</h2>
        <p className="text-sm text-gray-500 mt-1">
          Named times offered on the booking form, such as Morning or Afternoon. "All day" and "Choose a time" are always offered.
        </p>
      </div>

      {error && <div className="bg-red-50 border border-red-200 text-red-700 px-3 py-2 rounded text-sm">{error}</div>}

      {slots.length > 0 && (
        <ul className="divide-y divide-gray-100">
          {slots.map(s => (
            <li key={s.id} className="flex items-center gap-3 py-2">
              <span className="font-medium flex-1">{s.name}</span>
              <span className="text-sm text-gray-500 font-mono">{s.start_time} – {slotEnd(s)}</span>
              <button type="button" className="btn-secondary btn-sm"
                onClick={() => { setEditId(s.id); setForm({ name: s.name, start: s.start_time, end: slotEnd(s) }) }}>
                Edit
              </button>
              <button type="button" className="btn-danger btn-sm" onClick={() => remove(s)}>Delete</button>
            </li>
          ))}
        </ul>
      )}

      <form onSubmit={save} className="flex flex-wrap gap-3 items-end">
        <div className="flex-1 min-w-[9rem]">
          <label className="label">Name</label>
          <input value={form.name} onChange={e => setForm(f => ({ ...f, name: e.target.value }))}
            className="input" placeholder="Morning" maxLength={40} required />
        </div>
        <div>
          <label className="label">From</label>
          <select value={form.start} className="input"
            onChange={e => {
              const start = e.target.value
              setForm(f => ({ ...f, start, end: toIndex(f.end) > toIndex(start) ? f.end : TIMES[toIndex(start) + 1] }))
            }}>
            {TIMES.slice(0, -1).map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <div>
          <label className="label">To</label>
          <select value={form.end} onChange={e => setForm(f => ({ ...f, end: e.target.value }))} className="input">
            {TIMES.slice(toIndex(form.start) + 1).map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </div>
        <button type="submit" disabled={saving} className="btn-primary">{editId ? 'Save slot' : 'Add slot'}</button>
        {editId && <button type="button" onClick={reset} className="btn-secondary">Cancel</button>}
      </form>
    </div>
  )
}
