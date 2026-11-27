// Data layer on Firestore. Keeps the REST-style get/post/put/patch/delete
// interface the pages were written against. Permissions are enforced by
// firestore.rules; clash checks use one `days/{date}` document per date.
import { sendPasswordResetEmail } from 'firebase/auth'
import {
  collection, deleteDoc, doc, getCountFromServer, getDoc, getDocs, limit, query,
  runTransaction, setDoc, updateDoc, where, writeBatch, QueryConstraint, Transaction,
} from 'firebase/firestore'
import { auth, createLogin, db } from '../lib/firebase'
import { bookingDates, lastDate, whenText, MAX_DAYS, When } from '../lib/when'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Row = Record<string, any>
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type R = { data: any }

interface Slot {
  facility_id: number
  start_time: string
  duration_slots: number
  type: string
  is_whole_hall: boolean
}

const CLASH = 'This time slot conflicts with an existing approved booking'

function fail(message: string): never {
  throw { response: { data: { error: message } } }
}

const now = () => new Date().toISOString()
const newId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000)
const text = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null)

function timeToMinutes(t: string) {
  const [h, m] = t.split(':').map(Number)
  return h * 60 + m
}

function minutesToTime(m: number) {
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`
}

function uid(): string {
  return auth.currentUser?.uid ?? fail('Not signed in')
}

async function list(name: string, ...constraints: QueryConstraint[]): Promise<Row[]> {
  const snap = await getDocs(query(collection(db, name), ...constraints))
  // A user's id is the document id (a hand-made first admin has no id field)
  return snap.docs.map(d => name === 'users' ? { ...d.data(), id: d.id } : d.data())
}

async function read(name: string, id: string | number): Promise<Row | null> {
  const snap = await getDoc(doc(db, name, String(id)))
  if (!snap.exists()) return null
  return name === 'users' ? { ...snap.data(), id: snap.id } : snap.data()
}

async function me(): Promise<Row> {
  return (await read('users', uid())) ?? fail('Your account has no access')
}

const isStaff = (user: Row) => user.role === 'admin' || user.role === 'controller'
const byName = (a: Row, b: Row) => String(a.name).localeCompare(String(b.name))
const newestFirst = (a: Row, b: Row) => String(b.created_at).localeCompare(String(a.created_at))

function hasClash(slots: Record<string, Slot>, slot: Slot, bookingId: number) {
  const start = timeToMinutes(slot.start_time)
  const end = start + slot.duration_slots * 30
  return Object.entries(slots).some(([id, other]) => {
    if (id === String(bookingId)) return false
    const otherStart = timeToMinutes(other.start_time)
    const otherEnd = otherStart + other.duration_slots * 30
    if (start >= otherEnd || end <= otherStart) return false
    if (other.facility_id === slot.facility_id) return true
    if (slot.is_whole_hall && other.type === 'room') return true
    return other.is_whole_hall && slot.type === 'room'
  })
}

function toSlot(booking: Row, facility: Row): Slot {
  return {
    facility_id: booking.facility_id,
    start_time: booking.start_time,
    duration_slots: booking.duration_slots,
    type: facility.type,
    is_whole_hall: !!facility.is_whole_hall,
  }
}

/** The clash records for every date a booking covers. */
async function readDays(tx: Transaction, booking: Row) {
  return Promise.all(bookingDates(booking as When).map(async date => {
    const ref = doc(db, 'days', date)
    const slots: Record<string, Slot> = { ...((await tx.get(ref)).data()?.slots ?? {}) }
    return { ref, slots }
  }))
}

/** Adds facility and people names. Bookers can only see their own profile. */
async function describe(bookings: Row[]): Promise<Row[]> {
  const user = await me()
  const [facilities, users] = await Promise.all([
    list('facilities'),
    isStaff(user) ? list('users') : Promise.resolve([user]),
  ])
  const facilityById = new Map(facilities.map(f => [f.id, f]))
  const userById = new Map(users.map(u => [u.id, u]))
  return bookings.map(b => {
    const booker = userById.get(b.booker_id)
    return {
      ...b,
      facility_name: facilityById.get(b.facility_id)?.name ?? '',
      booker_name: booker?.name ?? '',
      booker_email: booker?.email ?? '',
      booker_organisation: booker?.organisation,
      organisation: b.organisation ?? booker?.organisation ?? null,
      controller_name: userById.get(b.controller_id)?.name,
      end_time: minutesToTime(timeToMinutes(b.start_time) + b.duration_slots * 30),
    }
  })
}

async function describeOne(id: number): Promise<R> {
  const booking = (await read('bookings', id)) ?? fail('Booking not found')
  return { data: (await describe([booking]))[0] }
}

// Notification failures must not undo or mask the action that caused them
async function notify(userId: string, bookingId: number, message: string, type: string) {
  const id = newId()
  try {
    await setDoc(doc(db, 'notifications', String(id)), {
      id, user_id: userId, booking_id: bookingId, message, type, read: false, created_at: now(),
    })
  } catch (e) {
    console.warn('Notification not sent', e)
  }
}

async function notifyStaff(bookingId: number, message: string) {
  const staff = await getDocs(collection(db, 'staff'))
  await Promise.all(staff.docs.map(s => notify(s.id, bookingId, message, 'booking_request')))
}

// ---- bookings ---------------------------------------------------------------

/**
 * Saves a new booking with the next number, in one transaction so numbers are
 * never reused. If someone else takes the number first, the rules refuse the
 * write (as "permission denied", which Firestore does not retry), so try again.
 */
async function saveNumbered(booking: Row, attempts = 8): Promise<void> {
  try {
    await runTransaction(db, async tx => {
      const counter = doc(db, 'counters', 'bookings')
      booking.ref = ((await tx.get(counter)).data()?.last ?? 0) + 1
      tx.set(counter, { last: booking.ref })
      tx.set(doc(db, 'bookings', String(booking.id)), booking)
    })
  } catch (e) {
    if (attempts <= 1 || (e as { code?: string }).code !== 'permission-denied') throw e
    await new Promise(resolve => setTimeout(resolve, 50 + Math.random() * 250))
    await saveNumbered(booking, attempts - 1)
  }
}

async function createBooking(body: Row): Promise<R> {
  const { facility_id, date } = body
  const allDay = !!body.all_day
  // A named slot sets the times; otherwise they come from the form
  const slot = !allDay && body.slot_id ? await read('timeslots', body.slot_id) : null
  if (!allDay && body.slot_id && !slot) fail('That booking slot no longer exists')
  const start_time = allDay ? '00:00' : slot?.start_time ?? body.start_time
  const duration_slots = allDay ? 48 : slot?.duration_slots ?? body.duration_slots
  if (!facility_id || !date || !start_time || !duration_slots)
    fail('facility_id, date, start_time, and duration_slots are required')
  const end_date = allDay ? body.end_date || date : null
  if (end_date && end_date < date) fail('End date cannot be before the start date')
  const dates = bookingDates({ date, end_date })
  if (dates.length > MAX_DAYS) fail(`A booking can be at most ${MAX_DAYS} days`)

  const facility = await read('facilities', facility_id)
  if (!facility || !facility.active) fail('Facility not found or inactive')

  const days = await Promise.all(dates.map(d => read('days', d)))
  const booking: Row = {
    id: newId(),
    facility_id,
    booker_id: uid(),
    date,
    end_date,
    all_day: allDay,
    slot_id: slot?.id ?? null,
    slot_name: slot?.name ?? null,
    start_time,
    duration_slots,
    status: 'pending',
    notes: text(body.notes),
    organisation: text(body.organisation),
    batch_id: body.batch_id || null,
    controller_id: null,
    controller_notes: null,
    created_at: now(),
    updated_at: now(),
  }
  if (days.some(day => hasClash(day?.slots ?? {}, toSlot(booking, facility), booking.id))) fail(CLASH)

  await saveNumbered(booking)
  const user = await me()
  await notifyStaff(booking.id,
    `Booking #${booking.ref}: new request from ${user.name} for ${facility.name} ${whenText(booking as When)}`)
  return describeOne(booking.id)
}

/** Approve or deny a pending booking, or a pending cancellation. */
async function decide(id: number, approve: boolean, notes: string | null): Promise<R> {
  const result = await runTransaction(db, async tx => {
    const ref = doc(db, 'bookings', String(id))
    const booking = (await tx.get(ref)).data() ?? fail('Booking not found')
    if (!['pending', 'cancellation_pending'].includes(booking.status))
      fail('Only pending or cancellation-pending bookings can be actioned')
    const cancelling = booking.status === 'cancellation_pending'
    if (bookingDates(booking as When).length > MAX_DAYS) fail(`A booking can be at most ${MAX_DAYS} days`)

    const facility = (await tx.get(doc(db, 'facilities', String(booking.facility_id)))).data()
    const days = await readDays(tx, booking)

    let status: string
    if (cancelling) {
      // The slot stays held until the cancellation is actually approved
      status = approve ? 'cancelled' : 'approved'
      if (approve) days.forEach(day => delete day.slots[String(id)])
    } else {
      status = approve ? 'approved' : 'denied'
      if (approve) {
        const slot = toSlot(booking, facility ?? fail('Facility not found'))
        if (days.some(day => hasClash(day.slots, slot, id)))
          fail('Cannot approve: conflicts with another approved booking')
        days.forEach(day => { day.slots[String(id)] = slot })
      }
    }

    days.forEach(day => tx.set(day.ref, { slots: day.slots }))
    tx.update(ref, { status, controller_id: uid(), controller_notes: notes, updated_at: now() })
    return { booking, facility, cancelling }
  })

  const { booking, facility, cancelling } = result
  const subject = `${facility?.name ?? ''} ${whenText(booking as When)}`
  let message = (booking.ref ? `Booking #${booking.ref}: ` : '') + (cancelling
    ? `Your cancellation request for ${subject} has been ${approve ? 'approved' : 'declined'}`
    : `Your booking for ${subject} has been ${approve ? 'approved' : 'denied'}`)
  if (notes) message += `: ${notes}`
  else if (cancelling && !approve) message += ' — the booking remains confirmed'
  await notify(booking.booker_id, id, message, approve ? 'booking_approved' : 'booking_denied')

  return describeOne(id)
}

async function requestCancellation(id: number, notes: string | null): Promise<R> {
  const booking = (await read('bookings', id)) ?? fail('Booking not found')
  if (booking.booker_id !== uid()) fail('Not your booking')
  if (booking.status !== 'approved') fail('Only approved bookings can be cancelled')

  await updateDoc(doc(db, 'bookings', String(id)), {
    status: 'cancellation_pending', controller_notes: notes, updated_at: now(),
  })
  const [user, facility] = await Promise.all([me(), read('facilities', booking.facility_id)])
  await notifyStaff(id,
    `${booking.ref ? `Booking #${booking.ref}: ` : ''}${user.name} has requested cancellation of their booking for ${facility?.name ?? ''} ${whenText(booking as When)}`)
  return { data: { message: 'Cancellation request submitted' } }
}

/** A date some days after another, as yyyy-mm-dd. */
const addDays = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10)
const daysFrom = (from: string, to: string) =>
  Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86400000)

function today() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Moves a booking to another date, and optionally another time. The owner of an
 * approved booking sends it back for approval; staff moves keep it approved.
 */
async function reschedule(id: number, body: Row): Promise<R> {
  const { date } = body
  if (!date) fail('date is required')
  if (date < today()) fail('A booking cannot be moved into the past')
  const user = await me()
  const staff = isStaff(user)

  const result = await runTransaction(db, async tx => {
    const ref = doc(db, 'bookings', String(id))
    const booking = (await tx.get(ref)).data() ?? fail('Booking not found')
    if (!['pending', 'approved'].includes(booking.status)) fail('Only pending or approved bookings can be moved')
    if (!staff && booking.booker_id !== user.id) fail('Not your booking')

    const start_time = booking.all_day ? '00:00' : body.start_time || booking.start_time
    const end_date = booking.all_day ? addDays(date, daysFrom(booking.date, lastDate(booking as When))) : null
    const moved: Row = { ...booking, date, start_time, end_date }
    // Moved to a different time, it is no longer the named slot
    const leftSlot = start_time !== booking.start_time ? { slot_id: null, slot_name: null } : {}
    Object.assign(moved, leftSlot)

    const approved = booking.status === 'approved'
    const needsApproval = approved && !staff
    const facility = (await tx.get(doc(db, 'facilities', String(booking.facility_id)))).data()
      ?? fail('Facility not found')
    const slot = toSlot(moved, facility)
    const oldDays = approved ? await readDays(tx, booking) : []
    const newDays = await readDays(tx, moved)
    if (newDays.some(day => hasClash(day.slots, slot, id))) fail(CLASH)

    if (needsApproval) {
      // Give up the old time; `released` tells the rules which entry was removed
      for (const day of oldDays) {
        if (!day.slots[String(id)]) continue
        delete day.slots[String(id)]
        tx.set(day.ref, { slots: day.slots, released: String(id) })
      }
    } else if (approved) {
      const changed = new Map(oldDays.map(day => [day.ref.path, day]))
      changed.forEach(day => delete day.slots[String(id)])
      for (const day of newDays) {
        const entry = changed.get(day.ref.path) ?? day
        entry.slots[String(id)] = slot
        changed.set(day.ref.path, entry)
      }
      changed.forEach(day => tx.set(day.ref, { slots: day.slots }))
    }

    tx.update(ref, {
      date, start_time, ...leftSlot,
      ...(booking.all_day ? { end_date } : {}),
      ...(needsApproval ? { status: 'pending' } : {}),
      updated_at: now(),
    })
    return { moved, facility, needsApproval }
  })

  const { moved, facility, needsApproval } = result
  const number = moved.ref ? `Booking #${moved.ref}: ` : ''
  const target = `${facility.name} ${whenText(moved as When)}`
  if (needsApproval) {
    await notifyStaff(id, `${number}${user.name} moved an approved booking to ${target}. It needs approval again.`)
  } else if (moved.booker_id !== user.id) {
    await notify(moved.booker_id, id, `${number}your booking was moved by ${user.name} to ${target}`, 'booking_moved')
  }
  return describeOne(id)
}

async function removeBooking(id: number): Promise<R> {
  const staff = isStaff(await me())
  await runTransaction(db, async tx => {
    const ref = doc(db, 'bookings', String(id))
    const booking = (await tx.get(ref)).data() ?? fail('Booking not found')
    if (!staff && booking.status !== 'pending') fail('Only pending bookings can be deleted')
    if (staff) {
      for (const day of await readDays(tx, booking)) {
        if (!day.slots[String(id)]) continue
        delete day.slots[String(id)]
        tx.set(day.ref, { slots: day.slots })
      }
    }
    tx.delete(ref)
  })
  return { data: { message: 'Booking cancelled' } }
}

// ---- booking slots ----------------------------------------------------------

async function saveTimeSlot(id: number, body: Row): Promise<R> {
  const name = text(body.name) ?? fail('Give the slot a name')
  const data = { id, name, start_time: body.start_time, duration_slots: body.duration_slots }
  if (!(data.duration_slots >= 1)) fail('The end time must be after the start time')
  await setDoc(doc(db, 'timeslots', String(id)), data)
  return { data }
}

// ---- users ------------------------------------------------------------------

async function setStaff(userId: string, role: string) {
  const ref = doc(db, 'staff', userId)
  if (role === 'admin' || role === 'controller') await setDoc(ref, {})
  else await deleteDoc(ref)
}

/** Creates a login and profile, or restores a previously removed user. */
async function addUser(profile: Row, password: string): Promise<{ id: string; restored: boolean }> {
  const email = String(profile.email).trim().toLowerCase()
  let id: string
  let restored = false
  try {
    id = await createLogin(email, password)
  } catch (e) {
    const code = (e as { code?: string }).code
    if (code === 'auth/weak-password') fail('Password must be at least 6 characters')
    if (code === 'auth/invalid-email') fail('Invalid email address')
    if (code !== 'auth/email-already-in-use') throw e
    const existing = (await list('users', where('email', '==', email)))[0]
    if (!existing) fail('This email already has a login with no profile. Delete it in the Firebase console, then try again.')
    if (!existing.disabled) fail('A user with this email already exists')
    id = existing.id
    restored = true
  }

  const data = {
    username: profile.username,
    name: profile.name,
    organisation: text(profile.organisation),
    phone: text(profile.phone),
    role: profile.role || 'booker',
    contact_preference: profile.contact_preference || 'notification',
    disabled: false,
  }
  const ref = doc(db, 'users', id)
  if (restored) await updateDoc(ref, data)
  else await setDoc(ref, { ...data, id, email, created_at: now() })
  return { id, restored }
}

async function createUser(body: Row): Promise<R> {
  const { username, email, password, name } = body
  if (!username || !email || !password || !name) fail('username, email, password, and name are required')
  if ((await me()).role !== 'admin') fail('Forbidden: admin only')
  const { id, restored } = await addUser(body, password)
  await setStaff(id, body.role || 'booker')
  // A restored login keeps its old password, so send a link to choose a new one
  if (restored) await sendPasswordResetEmail(auth, String(email).trim().toLowerCase())
  return { data: await read('users', id) }
}

async function editUser(id: string, body: Row): Promise<R> {
  const updates: Row = {}
  for (const key of ['username', 'name', 'organisation', 'phone', 'contact_preference']) {
    if (body[key] !== undefined) updates[key] = body[key]
  }
  // Own role is locked by the rules
  if (body.role !== undefined && id !== uid()) updates.role = body.role
  await updateDoc(doc(db, 'users', id), updates)
  if (updates.role) await setStaff(id, updates.role)
  return { data: await read('users', id) }
}

// The login itself stays (deleting it needs server code); access is revoked
async function removeUser(id: string): Promise<R> {
  if (id === uid()) fail('Cannot delete your own account')
  await updateDoc(doc(db, 'users', id), { disabled: true })
  await setStaff(id, 'booker')
  return { data: { message: 'User deleted' } }
}

// ---- registrations ----------------------------------------------------------

async function reviewRegistration(id: number, approve: boolean, reason: string | null): Promise<R> {
  const request = (await list('registration_requests', where('id', '==', id)))[0]
    ?? fail('Registration request not found')
  if (request.status !== 'pending') fail('Request has already been reviewed')
  const ref = doc(db, 'registration_requests', request.email)
  const reviewed = { reviewed_by: uid(), updated_at: now() }

  if (!approve) {
    await updateDoc(ref, { ...reviewed, status: 'denied', denial_reason: reason })
    return { data: { message: 'Registration request denied' } }
  }

  const existing = (await list('users', where('email', '==', request.email)))[0]
  if (!existing || existing.disabled) {
    if (existing && (await me()).role !== 'admin') fail('This user was removed. Ask an admin to add them again.')
    await addUser({
      ...request,
      username: `${request.email.split('@')[0].replace(/[^a-z0-9_]/gi, '')}_${Date.now().toString(36)}`,
      role: 'booker',
    }, crypto.randomUUID())
    // Firebase emails a "set your password" link
    await sendPasswordResetEmail(auth, request.email)
  }
  await updateDoc(ref, { ...reviewed, status: 'approved' })
  return { data: { message: 'Registration approved' } }
}

export async function submitRegistration(form: Row): Promise<void> {
  const email = String(form.email).trim().toLowerCase()
  try {
    await setDoc(doc(db, 'registration_requests', email), {
      id: newId(),
      name: String(form.name).trim(),
      email,
      phone: text(form.phone),
      organisation: text(form.organisation),
      notes: text(form.notes),
      status: 'pending',
      created_at: now(),
      updated_at: now(),
    })
  } catch (e) {
    if ((e as { code?: string }).code === 'permission-denied')
      throw new Error('A request for this email has already been made. If it was approved, use "Forgot password?" on the sign-in page.')
    throw e
  }
}

// ---- routing ----------------------------------------------------------------

async function myNotifications() {
  return list('notifications', where('user_id', '==', uid()))
}

// Firestore rejects undefined values
const clean = (body: Row) => Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined))

async function handleGet(url: string): Promise<R> {
  const [path, qs] = url.split('?')
  const params = new URLSearchParams(qs || '')

  if (path === '/bookings') {
    const filters: QueryConstraint[] = []
    const date = params.get('date')
    if (params.get('status')) filters.push(where('status', '==', params.get('status')))
    if (params.get('ref')) filters.push(where('ref', '==', Number(params.get('ref'))))
    if (params.get('facility_id')) filters.push(where('facility_id', '==', Number(params.get('facility_id'))))
    let rows: Row[]
    if (date) {
      const [starting, allDay] = await Promise.all([
        list('bookings', ...filters, where('date', '==', date)),
        list('bookings', ...filters, where('all_day', '==', true)),
      ])
      const running = allDay.filter(b => b.date < date && lastDate(b as When) >= date)
      rows = [...starting, ...running]
    } else {
      rows = await list('bookings', ...filters)
    }
    rows.sort((a, b) => `${b.date} ${b.start_time}`.localeCompare(`${a.date} ${a.start_time}`))
    return { data: await describe(rows) }
  }

  if (path === '/timeslots') {
    const rows = await list('timeslots')
    return { data: rows.sort((a, b) => a.start_time.localeCompare(b.start_time) || byName(a, b)) }
  }
  if (path === '/facilities') return { data: (await list('facilities', where('active', '==', true))).sort(byName) }
  if (path === '/facilities/all') return { data: (await list('facilities')).sort(byName) }
  if (path === '/users') return { data: (await list('users')).filter(u => !u.disabled).sort(byName) }

  if (path === '/notifications') {
    const rows = await myNotifications()
    rows.sort((a, b) => Number(a.read) - Number(b.read) || newestFirst(a, b))
    return { data: rows.slice(0, 50) }
  }

  if (path === '/notifications/count') {
    return { data: { count: (await myNotifications()).filter(n => !n.read).length } }
  }

  if (path === '/registrations') {
    const filters = params.get('status') ? [where('status', '==', params.get('status'))] : []
    return { data: (await list('registration_requests', ...filters)).sort(newestFirst) }
  }

  if (path === '/registrations/count') {
    const snap = await getCountFromServer(
      query(collection(db, 'registration_requests'), where('status', '==', 'pending')))
    return { data: { count: snap.data().count } }
  }

  return fail(`Unknown GET: ${url}`)
}

async function handlePost(url: string, body: Row = {}): Promise<R> {
  if (url === '/bookings') return createBooking(body)
  if (url === '/users') return createUser(body)
  if (url === '/timeslots') return saveTimeSlot(newId(), body)
  if (url === '/facilities') {
    const id = newId()
    const data = { active: true, is_whole_hall: false, ...clean(body), id, created_at: now() }
    await setDoc(doc(db, 'facilities', String(id)), data)
    return { data }
  }
  return fail(`Unknown POST: ${url}`)
}

async function handlePut(url: string, body: Row = {}): Promise<R> {
  let m = url.match(/^\/bookings\/(\d+)\/(approve|deny)$/)
  if (m) return decide(Number(m[1]), m[2] === 'approve', text(body.controller_notes))

  m = url.match(/^\/bookings\/(\d+)\/request-cancellation$/)
  if (m) return requestCancellation(Number(m[1]), text(body.notes))

  m = url.match(/^\/registrations\/(\d+)\/(approve|deny)$/)
  if (m) return reviewRegistration(Number(m[1]), m[2] === 'approve', text(body.reason))

  m = url.match(/^\/users\/(.+)$/)
  if (m) return editUser(m[1], body)

  m = url.match(/^\/timeslots\/(\d+)$/)
  if (m) return saveTimeSlot(Number(m[1]), body)

  if (url === '/notifications/read-all') {
    const unread = (await myNotifications()).filter(n => !n.read).slice(0, 500)
    const batch = writeBatch(db)
    unread.forEach(n => batch.update(doc(db, 'notifications', String(n.id)), { read: true }))
    await batch.commit()
    return { data: { message: 'All notifications marked as read' } }
  }

  m = url.match(/^\/notifications\/(\d+)\/read$/)
  if (m) {
    await updateDoc(doc(db, 'notifications', m[1]), { read: true })
    return { data: { message: 'Notification marked as read' } }
  }

  m = url.match(/^\/facilities\/(\d+)$/)
  if (m) {
    await updateDoc(doc(db, 'facilities', m[1]), clean(body))
    return { data: await read('facilities', m[1]) }
  }

  return fail(`Unknown PUT: ${url}`)
}

async function handlePatch(url: string, body: Row = {}): Promise<R> {
  const m = url.match(/^\/bookings\/(\d+)$/)
  if (m) return reschedule(Number(m[1]), body)
  return fail(`Unknown PATCH: ${url}`)
}

async function handleDelete(url: string): Promise<R> {
  let m = url.match(/^\/bookings\/(\d+)$/)
  if (m) return removeBooking(Number(m[1]))

  m = url.match(/^\/users\/(.+)$/)
  if (m) return removeUser(m[1])

  m = url.match(/^\/timeslots\/(\d+)$/)
  if (m) {
    await deleteDoc(doc(db, 'timeslots', m[1]))
    return { data: { message: 'Slot deleted' } }
  }

  m = url.match(/^\/facilities\/(\d+)$/)
  if (m) {
    const used = await list('bookings', where('facility_id', '==', Number(m[1])), limit(1))
    if (used.length) fail('This facility has bookings. Make it inactive instead.')
    await deleteDoc(doc(db, 'facilities', m[1]))
    return { data: { message: 'Facility deleted' } }
  }

  return fail(`Unknown DELETE: ${url}`)
}

/** Gives every failure the same shape the pages read their message from. */
function wrap(fn: (url: string, body?: Row) => Promise<R>) {
  return async (url: string, body?: unknown): Promise<R> => {
    try {
      return await fn(url, body as Row | undefined)
    } catch (e) {
      if ((e as { response?: unknown }).response) throw e
      const err = e as { code?: string; message?: string }
      return fail(err.code === 'permission-denied'
        ? 'You do not have permission to do that'
        : err.message || 'Request failed')
    }
  }
}

const client = {
  get: wrap(handleGet),
  post: wrap(handlePost),
  put: wrap(handlePut),
  patch: wrap(handlePatch),
  delete: wrap(handleDelete),
}

export default client
