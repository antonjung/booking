# overview
A PWA app to manage room bookings at a village hall. Configurable for any venue with multiple rooms or facilities.

# tech stack
- **Frontend**: React + Vite + TypeScript + Tailwind CSS, on GitHub Pages: https://antonjung.github.io/booking/
- **Database/Auth**: Firebase project `hall-booking-antonjung` (Firestore in europe-west2, email+password Auth), free Spark plan
- **No server code**: no Cloud Functions. The app writes to Firestore directly and `firestore.rules` enforces permissions
- **Deploy frontend**: push to `master` (`.github/workflows/pages.yml`)
- **Deploy rules**: `firebase deploy --only firestore:rules,auth`
- **Test**: `npm test` runs the data layer and rules against local emulators (needs Java). Run it after changing `client.ts` or `firestore.rules`
- Login uses **email** (not username)
- User role stored in `users/{uid}.role`; no access without a profile document that is not `disabled`

# data (Firestore collections)
- `users/{uid}`, `facilities/{id}`, `bookings/{id}`, `notifications/{id}` (ids are numbers, used as document ids)
- `days/{date}`: approved slots for that date, used for clash checks inside transactions; written by staff only
- `staff/{uid}`: admin/controller ids, so bookers know who to notify
- `registration_requests/{email}`: public sign-up form

# limits of the no-server design
- Notifications are in-app only; the only emails are Firebase's set/reset password ones
- Deleting a user disables their profile; the Auth login remains (add them again to restore)
- Admins cannot change another user's password or email
- First admin is added by hand in the Firebase console (Auth user plus `users/{uid}` with `role`, `name`, `email`)

# user roles
- **admin** — manage users and facilities; can make bookings
- **controller** — approve/deny bookings; can make bookings
- **booker** — make booking requests, view calendar

All roles can create bookings.

# bookings
- For a date, time, and duration (in 30-minute slots), for a specific facility
- On creation, controller receives a notification
- Controller approves or denies; booker is notified of outcome
- Pending bookings can be rescheduled by drag-and-drop in calendar (bookers: own bookings only; controllers/admins: any)
- `client.patch(`/bookings/:id`)` handles reschedule (pending only)

# users
Profile: name, email, phone, organisation, contact preference (email / notification / both)

# all-day bookings
- "All day" replaces start time and duration; stored as `all_day`, `start_time` 00:00, `duration_slots` 48 and an inclusive `end_date` (at most 31 days)
- Blocks only the booked facility (whole-hall rule still applies), and only once approved
- A multi-day booking cannot repeat; all-day bookings cannot be dragged to another date
- Date and time wording lives in `frontend/src/lib/when.ts`

# facilities
- Types: `room`, `service`, `equipment`
- `is_whole_hall = true` marks a facility that represents the entire venue (requires all rooms free)
- Whole-hall bookings appear in calendar when a `room`-type facility is filtered, but not when a service/equipment facility is filtered

# calendar (home screen `/`)
- Views: month, week, day, list
- Week view: days across top, hours down side; `WEEK_SLOT_PX = 12` (24px/hour, no scroll)
- Day view: `SLOT_PX = 48` (96px/hour, scrollable)
- Bookings shown as solid color blocks (no text) in month and week views
- Facility color key shown on all views
- Facility filter dropdown ("All rooms" default)
- Swipe left/right animates navigation between periods
- Long press (1 second) on empty day cell opens new booking form
- Fixed-width date title (`w-64`) to prevent layout shift when navigating
- Month view pills: `h-6` for touch-friendly tap targets

# navigation
- Bottom nav bar (mobile-first)
- Top bar shows app name, version, notification bell, user avatar, logout
- Routes: `/` (Calendar), `/dashboard`, `/bookings`, `/bookings/new`, `/bookings/:id`, `/controller`, `/admin/users`, `/admin/facilities`, `/profile`

# version
Current: `v1.4.0` (shown in top navbar and login screen)

# key files
- `frontend/src/pages/Calendar.tsx` — main calendar with all views, drag-drop, swipe, long press
- `frontend/src/pages/BookingsList.tsx` — booking list with filters
- `frontend/src/pages/NewBooking.tsx` — booking creation form
- `frontend/src/pages/BookingDetail.tsx` — view/edit single booking
- `frontend/src/pages/ControllerPanel.tsx` — approve/deny queue
- `frontend/src/components/Layout.tsx` — nav shell
- `frontend/src/api/client.ts` — data layer: REST-style routes over Firestore, including booking clash checks and notifications
- `frontend/src/lib/firebase.ts` — Firebase setup and `createLogin` (adds users without signing the admin out)
- `frontend/src/contexts/AuthContext.tsx` — Firebase Auth login and profile loading
- `firestore.rules` — permissions
- `tests/e2e.ts` — emulator tests
- `supabase/`, `backend/` — earlier versions, no longer used
