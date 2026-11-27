// Runs the app's data layer against local emulators with the real
// firestore.rules. Use `npm test` (needs Java and the Firebase CLI).
import assert from 'node:assert/strict'

// Never let this run against the live project
process.env.VITE_USE_EMULATORS = '1'
assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Run with `npm test` so the emulators are used')

const PROJECT = 'hall-booking-antonjung'
const PASSWORD = 'test-password-1'

async function main() {
  const { auth, db } = await import('../frontend/src/lib/firebase')
  const { default: client, submitRegistration } = await import('../frontend/src/api/client')
  const { createUserWithEmailAndPassword, signInWithEmailAndPassword, signOut } = await import('firebase/auth')
  const { doc, getDoc, getDocs, setDoc, updateDoc, collection, runTransaction } = await import('firebase/firestore')

  const signIn = (email: string) => signInWithEmailAndPassword(auth, email, PASSWORD)
  const errorOf = (e: unknown) => (e as { response?: { data?: { error?: string } } }).response?.data?.error ?? String(e)
  let passed = 0
  const ok = (name: string) => { passed++; console.log(`  ok  ${name}`) }
  const refused = async (name: string, action: () => Promise<unknown>, pattern = /permission|insufficient/i) => {
    await assert.rejects(action, e => {
      assert.match(errorOf(e), pattern, name)
      return true
    }, name)
    ok(name)
  }

  // First admin, made the way the console would: a login plus a minimal profile
  const admin = (await createUserWithEmailAndPassword(auth, 'admin@test.local', PASSWORD)).user
  const seeded = await fetch(
    `http://${process.env.FIRESTORE_EMULATOR_HOST}/v1/projects/${PROJECT}/databases/(default)/documents/users/${admin.uid}`,
    {
      method: 'PATCH',
      headers: { Authorization: 'Bearer owner', 'Content-Type': 'application/json' },
      body: JSON.stringify({ fields: {
        name: { stringValue: 'Ada Admin' }, email: { stringValue: 'admin@test.local' }, role: { stringValue: 'admin' },
      } }),
    })
  assert.ok(seeded.ok)
  await setDoc(doc(db, 'staff', admin.uid), {})

  const room = (await client.post('/facilities', { name: 'Small Room', type: 'room', capacity: undefined })).data
  const hall = (await client.post('/facilities', { name: 'Whole Hall', type: 'room', is_whole_hall: true })).data
  ok('admin adds facilities')

  const person = (name: string, role: string) => ({
    username: name, name, email: `${name}@test.local`, password: PASSWORD, role,
  })
  const booker = (await client.post('/users', person('bella', 'booker'))).data
  const other = (await client.post('/users', person('oscar', 'booker'))).data
  await client.post('/users', person('colin', 'controller'))
  assert.equal(auth.currentUser?.uid, admin.uid)
  assert.equal((await client.get('/users')).data.length, 4)
  ok('admin adds users and stays signed in')

  // ---- sign-up form
  await signOut(auth)
  await submitRegistration({ name: 'Nina New', email: 'Nina@test.local' })
  ok('signed-out visitor can request access')
  await assert.rejects(() => submitRegistration({ name: 'Nina Again', email: 'nina@test.local' }), /already been made/)
  ok('second request for the same email is refused')
  await refused('signed-out visitor cannot read requests', () => client.get('/registrations'), /permission|signed in/i)

  // ---- a self-made login with no profile
  await createUserWithEmailAndPassword(auth, 'stranger@test.local', PASSWORD)
  await refused('stranger cannot read bookings', () => getDocs(collection(db, 'bookings')))
  await refused('stranger cannot read facilities', () => getDocs(collection(db, 'facilities')))
  await refused('stranger cannot make themselves a profile', () =>
    setDoc(doc(db, 'users', auth.currentUser!.uid), { name: 'x', role: 'admin', disabled: false }))

  // ---- booking
  await signIn('bella@test.local')
  const request = { facility_id: room.id, date: '2027-03-01', start_time: '10:00', duration_slots: 4, notes: 'Yoga' }
  const first = (await client.post('/bookings', request)).data
  assert.equal(first.status, 'pending')
  assert.equal(first.facility_name, 'Small Room')
  assert.equal(first.booker_name, 'bella')
  assert.equal(first.end_time, '12:00')
  assert.equal(first.ref, 1)
  ok('booker creates a booking')
  await refused('a booking cannot skip the numbering', () =>
    setDoc(doc(db, 'bookings', '3'), { id: 3, ref: 99, facility_id: room.id, booker_id: booker.id, date: '2027-03-09',
      start_time: '09:00', duration_slots: 2, status: 'pending', controller_id: null, controller_notes: null }))
  await refused('a booking cannot reuse a number', () =>
    setDoc(doc(db, 'bookings', '4'), { id: 4, ref: 1, facility_id: room.id, booker_id: booker.id, date: '2027-03-09',
      start_time: '09:00', duration_slots: 2, status: 'pending', controller_id: null, controller_notes: null }))
  await refused('counter cannot be reset', () => setDoc(doc(db, 'counters', 'bookings'), { last: 0 }))

  await refused('booker cannot approve', () => client.put(`/bookings/${first.id}/approve`, {}))
  await refused('booker cannot approve by writing directly', () =>
    updateDoc(doc(db, 'bookings', String(first.id)), { status: 'approved' }))
  await refused('booker cannot write the clash record', () => setDoc(doc(db, 'days', '2027-03-01'), { slots: {} }))
  await refused('booker cannot make themselves admin', () =>
    updateDoc(doc(db, 'users', booker.id), { role: 'admin' }))
  await refused('booker cannot read another user', () => getDoc(doc(db, 'users', other.id)))
  await refused('booker cannot add a facility', () => client.post('/facilities', { name: 'Shed', type: 'room' }))
  await refused('booker cannot book as someone else', () =>
    setDoc(doc(db, 'bookings', '1'), { ...request, id: 1, booker_id: other.id, status: 'pending', controller_id: null, controller_notes: null }))

  await signIn('oscar@test.local')
  const rival = (await client.post('/bookings', { ...request, start_time: '11:00' })).data
  await refused('booker cannot move another booking', () =>
    client.patch(`/bookings/${first.id}`, { date: '2027-03-02', start_time: '09:00' }), /Not your booking/)
  await refused('nor by writing directly', () =>
    updateDoc(doc(db, 'bookings', String(first.id)), { date: '2027-03-02' }))
  await refused('booker cannot delete another booking', () => client.delete(`/bookings/${first.id}`))

  assert.equal(rival.ref, 2)
  assert.equal((await client.get('/bookings?ref=1')).data[0].id, first.id)
  assert.equal((await client.get('/bookings?ref=77')).data.length, 0)
  ok('numbers run in order and can be looked up')
  const burst = await Promise.all(['13:00', '15:00', '17:00'].map(async (start_time, i) =>
    (await client.post('/bookings', { ...request, date: `2027-06-0${i + 1}`, start_time })).data.ref))
  assert.deepEqual([...burst].sort(), [3, 4, 5])
  for (const b of (await client.get('/bookings?status=pending')).data) {
    if (b.date.startsWith('2027-06')) await client.delete(`/bookings/${b.id}`)
  }
  ok('simultaneous requests get different numbers')

  // ---- approval and clashes
  await signIn('colin@test.local')
  assert.equal((await client.get('/notifications/count')).data.count, 5)
  ok('staff are told about new requests')
  const approved = (await client.put(`/bookings/${first.id}/approve`, { controller_notes: 'Enjoy' })).data
  assert.equal(approved.status, 'approved')
  assert.equal(approved.controller_name, 'colin')
  ok('controller approves')
  await refused('overlapping request cannot also be approved', () =>
    client.put(`/bookings/${rival.id}/approve`, {}), /conflicts/)
  assert.equal((await client.put(`/bookings/${rival.id}/deny`, {})).data.status, 'denied')
  ok('controller denies')

  await signIn('oscar@test.local')
  await refused('whole hall clashes with an approved room', () =>
    client.post('/bookings', { ...request, facility_id: hall.id }), /conflicts/)
  const later = (await client.post('/bookings', { ...request, start_time: '12:00' })).data
  await refused('cannot move into an approved slot', () =>
    client.patch(`/bookings/${later.id}`, { date: '2027-03-01', start_time: '11:00' }), /conflicts/)
  assert.equal((await client.patch(`/bookings/${later.id}`, { date: '2027-03-02', start_time: '09:00' })).data.date, '2027-03-02')
  ok('booker moves own pending booking')
  await client.delete(`/bookings/${later.id}`)
  ok('booker deletes own pending booking')

  // ---- notifications and cancellation
  await signIn('bella@test.local')
  const mine = (await client.get('/notifications')).data
  assert.equal(mine.length, 1)
  assert.match(mine[0].message, /approved: Enjoy/)
  await client.put(`/notifications/${mine[0].id}/read`)
  assert.equal((await client.get('/notifications/count')).data.count, 0)
  await client.put('/notifications/read-all')
  ok('booker reads own notification')
  await refused('booker cannot delete an approved booking', () => client.delete(`/bookings/${first.id}`), /pending/)
  await client.put(`/bookings/${first.id}/request-cancellation`, {})
  ok('booker asks to cancel')
  await refused('slot stays held while cancellation waits', () => client.post('/bookings', request), /conflicts/)

  await signIn('colin@test.local')
  assert.equal((await client.put(`/bookings/${first.id}/approve`, {})).data.status, 'cancelled')
  await signIn('bella@test.local')
  const again = (await client.post('/bookings', request)).data
  ok('slot is free after cancellation is approved')

  await signIn('colin@test.local')
  await client.put(`/bookings/${again.id}/approve`, {})
  await client.delete(`/bookings/${again.id}`)
  assert.deepEqual((await getDoc(doc(db, 'days', '2027-03-01'))).data()?.slots, {})
  ok('staff delete frees the slot')

  // ---- all day, over several days
  await signIn('bella@test.local')
  const fair = (await client.post('/bookings', {
    facility_id: room.id, date: '2027-04-09', end_date: '2027-04-11', all_day: true,
  })).data
  assert.equal(fair.duration_slots, 48)
  assert.equal(fair.end_date, '2027-04-11')
  ok('booker requests an all-day booking with an end date')
  await refused('end date before start is refused', () =>
    client.post('/bookings', { facility_id: room.id, date: '2027-04-09', end_date: '2027-04-08', all_day: true }), /End date/)
  await refused('over-long booking is refused', () =>
    client.post('/bookings', { facility_id: room.id, date: '2027-05-01', end_date: '2027-07-01', all_day: true }), /at most/)
  await refused('timed booking cannot claim extra hours', () =>
    setDoc(doc(db, 'bookings', '2'), { id: 2, facility_id: room.id, booker_id: auth.currentUser!.uid, date: '2027-04-20',
      start_time: '00:00', duration_slots: 48, status: 'pending', controller_id: null, controller_notes: null }))

  await signIn('colin@test.local')
  await client.put(`/bookings/${fair.id}/approve`, {})
  assert.equal((await client.get('/bookings?date=2027-04-10&status=approved')).data.length, 1)
  assert.equal((await client.get('/bookings?date=2027-04-12')).data.length, 0)
  ok('it shows on every date it covers')

  await signIn('oscar@test.local')
  for (const date of ['2027-04-09', '2027-04-10', '2027-04-11']) {
    await refused(`facility is blocked on ${date}`, () =>
      client.post('/bookings', { ...request, date }), /conflicts/)
  }
  const kitchen = (await (async () => {
    await signIn('admin@test.local')
    const k = (await client.post('/facilities', { name: 'Kitchen', type: 'room' })).data
    await signIn('oscar@test.local')
    return client.post('/bookings', { ...request, facility_id: k.id, date: '2027-04-10' })
  })()).data
  assert.equal(kitchen.status, 'pending')
  ok('other facilities stay bookable')
  await client.post('/bookings', { ...request, date: '2027-04-12' })
  ok('the day after is free')
  await refused('all-day request over a booked range is refused', () =>
    client.post('/bookings', { facility_id: room.id, date: '2027-04-08', end_date: '2027-04-09', all_day: true }), /conflicts/)

  await signIn('colin@test.local')
  await client.delete(`/bookings/${fair.id}`)
  for (const date of ['2027-04-09', '2027-04-10', '2027-04-11']) {
    assert.deepEqual((await getDoc(doc(db, 'days', date))).data()?.slots, {})
  }
  ok('deleting frees every date')

  // ---- booking slots
  await signIn('admin@test.local')
  const morning = (await client.post('/timeslots', { name: 'Morning', start_time: '09:00', duration_slots: 8 })).data
  const long = (await client.post('/timeslots', { name: 'Long day', start_time: '09:00', duration_slots: 24 })).data
  assert.equal((await client.get('/timeslots')).data.length, 2)
  ok('admin creates booking slots')

  await signIn('bella@test.local')
  await refused('booker cannot create a slot', () =>
    client.post('/timeslots', { name: 'Mine', start_time: '09:00', duration_slots: 2 }))
  const am = (await client.post('/bookings', { facility_id: room.id, date: '2027-07-01', slot_id: morning.id })).data
  assert.equal(am.start_time, '09:00')
  assert.equal(am.end_time, '13:00')
  assert.equal(am.slot_name, 'Morning')
  ok('booker books by slot')
  assert.equal((await client.post('/bookings', { facility_id: room.id, date: '2027-07-02', slot_id: long.id })).data.end_time, '21:00')
  ok('a slot may be longer than a custom time')
  const custom = (await client.post('/bookings', { facility_id: room.id, date: '2027-07-03', start_time: '14:00', duration_slots: 2 })).data
  assert.equal(custom.slot_name, null)
  ok('booking by time still works')
  await refused('cannot claim a slot with different times', () => runTransaction(db, async tx => {
    const counter = doc(db, 'counters', 'bookings')
    const ref = (await tx.get(counter)).data()!.last + 1
    tx.set(counter, { last: ref })
    tx.set(doc(db, 'bookings', '5'), { id: 5, ref, facility_id: room.id, booker_id: auth.currentUser!.uid, date: '2027-07-04',
      slot_id: morning.id, slot_name: 'Morning', start_time: '07:00', duration_slots: 30, status: 'pending',
      controller_id: null, controller_notes: null })
  }))
  assert.equal((await client.patch(`/bookings/${am.id}`, { date: '2027-07-05', start_time: '09:00' })).data.slot_name, 'Morning')
  assert.equal((await client.patch(`/bookings/${am.id}`, { date: '2027-07-05', start_time: '10:00' })).data.slot_name, null)
  ok('moving to another time drops the slot name')

  await signIn('admin@test.local')
  await client.delete(`/timeslots/${long.id}`)
  assert.equal((await client.get('/bookings?date=2027-07-02')).data[0].slot_name, 'Long day')
  ok('deleting a slot leaves bookings alone')
  await signIn('colin@test.local')

  // ---- moving bookings
  const slotsOn = async (date: string) => Object.keys((await getDoc(doc(db, 'days', date))).data()?.slots ?? {})
  await signIn('bella@test.local')
  const show = (await client.post('/bookings', {
    facility_id: room.id, date: '2027-09-01', end_date: '2027-09-03', all_day: true,
  })).data
  let moved = (await client.patch(`/bookings/${show.id}`, { date: '2027-09-10' })).data
  assert.equal(moved.end_date, '2027-09-12')
  assert.equal(moved.status, 'pending')
  ok('requester moves a pending all-day booking, keeping its length')

  await signIn('colin@test.local')
  await client.put(`/bookings/${show.id}/approve`, {})
  moved = (await client.patch(`/bookings/${show.id}`, { date: '2027-09-11' })).data
  assert.equal(moved.status, 'approved')
  assert.deepEqual(await slotsOn('2027-09-10'), [])
  for (const date of ['2027-09-11', '2027-09-12', '2027-09-13']) assert.deepEqual(await slotsOn(date), [String(show.id)])
  ok('controller moves an approved booking and it stays approved')

  await signIn('bella@test.local')
  assert.ok((await client.get('/notifications')).data.some((n: { message: string }) => /was moved by colin/.test(n.message)))
  ok('requester is told')
  await refused('requester cannot keep it approved after moving it', () =>
    updateDoc(doc(db, 'bookings', String(show.id)), { date: '2027-09-20', end_date: '2027-09-22' }))
  await refused('requester cannot drop to pending without giving up the time', () =>
    updateDoc(doc(db, 'bookings', String(show.id)), { status: 'pending', date: '2027-09-20', end_date: '2027-09-22' }))
  await refused('requester cannot release the time and stay approved', () =>
    setDoc(doc(db, 'days', '2027-09-11'), { slots: {}, released: String(show.id) }))
  moved = (await client.patch(`/bookings/${show.id}`, { date: '2027-09-20' })).data
  assert.equal(moved.status, 'pending')
  assert.equal(moved.end_date, '2027-09-22')
  for (const date of ['2027-09-11', '2027-09-12', '2027-09-13']) assert.deepEqual(await slotsOn(date), [])
  ok('requester moving an approved booking sends it back for approval')

  // timed, approved
  const timed = (await client.post('/bookings', { facility_id: room.id, date: '2027-10-01', start_time: '10:00', duration_slots: 2 })).data
  await signIn('colin@test.local')
  assert.ok((await client.get('/notifications')).data.some((n: { message: string }) => /needs approval again/.test(n.message)))
  await client.put(`/bookings/${timed.id}/approve`, {})
  await signIn('oscar@test.local')
  await refused('another booker cannot move it', () => client.patch(`/bookings/${timed.id}`, { date: '2027-10-02' }), /Not your booking/)
  await refused('another booker cannot release its time', () =>
    setDoc(doc(db, 'days', '2027-10-01'), { slots: {}, released: String(timed.id) }))
  await signIn('bella@test.local')
  assert.equal((await client.patch(`/bookings/${timed.id}`, { date: '2027-10-01', start_time: '15:00' })).data.status, 'pending')
  assert.deepEqual(await slotsOn('2027-10-01'), [])
  ok('requester changes the time of an approved booking')
  await refused('cannot move into the past', () => client.patch(`/bookings/${timed.id}`, { date: '2020-01-01' }), /past/)

  await signIn('colin@test.local')
  await client.put(`/bookings/${timed.id}/approve`, {})
  const blocker = (await client.post('/bookings', { facility_id: room.id, date: '2027-10-05', start_time: '15:00', duration_slots: 2 })).data
  await client.put(`/bookings/${blocker.id}/approve`, {})
  await refused('controller cannot move onto an approved booking', () =>
    client.patch(`/bookings/${timed.id}`, { date: '2027-10-05' }), /conflicts/)

  // ---- sign-up review
  assert.equal((await client.get('/registrations/count')).data.count, 1)
  const pending = (await client.get('/registrations?status=pending')).data[0]
  await client.put(`/registrations/${pending.id}/approve`, {})
  assert.equal((await client.get('/registrations/count')).data.count, 0)
  assert.equal(auth.currentUser?.email, 'colin@test.local')
  await signIn('admin@test.local')
  const nina = (await client.get('/users')).data.find((u: { email: string }) => u.email === 'nina@test.local')
  assert.equal(nina.role, 'booker')
  ok('controller approves a sign-up request')

  // ---- user management
  await refused('facility with bookings is kept', () => client.delete(`/facilities/${room.id}`), /has bookings/)
  await client.put(`/users/${other.id}`, { role: 'controller', name: 'oscar' })
  assert.ok((await getDoc(doc(db, 'staff', other.id))).exists())
  ok('admin changes a role')
  await client.delete(`/users/${other.id}`)
  assert.ok(!(await client.get('/users')).data.some((u: { id: string }) => u.id === other.id))
  await signIn('oscar@test.local')
  await refused('removed user loses access', () => getDocs(collection(db, 'bookings')))
  await signIn('admin@test.local')
  await client.post('/users', person('oscar', 'booker'))
  await signIn('oscar@test.local')
  await getDocs(collection(db, 'bookings'))
  ok('removed user can be added back')

  console.log(`\n${passed} checks passed`)
  process.exit(0)
}

main().catch(e => {
  console.error('FAILED:', e?.response?.data?.error ?? e)
  process.exit(1)
})
