import { initializeApp, deleteApp } from 'firebase/app'
import {
  getAuth, connectAuthEmulator, createUserWithEmailAndPassword, inMemoryPersistence,
  initializeAuth, signOut,
} from 'firebase/auth'
import { getFirestore, connectFirestoreEmulator } from 'firebase/firestore'

// Public web config: safe to commit, access is controlled by firestore.rules
const config = {
  apiKey: 'AIzaSyAdzVMrZe_sMgjQMStYOdoYAyg_rYnmFy0',
  authDomain: 'hall-booking-antonjung.firebaseapp.com',
  projectId: 'hall-booking-antonjung',
  appId: '1:578083697772:web:5fb04e631c4e493c6e5449',
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const env = (import.meta as any).env ?? (globalThis as any).process?.env ?? {}
const useEmulators = env.VITE_USE_EMULATORS === '1'
const AUTH_EMULATOR = 'http://127.0.0.1:9099'

const app = initializeApp(config)
export const auth = getAuth(app)
export const db = getFirestore(app)

if (useEmulators) {
  connectAuthEmulator(auth, AUTH_EMULATOR, { disableWarnings: true })
  connectFirestoreEmulator(db, '127.0.0.1', 8080)
}

/**
 * Creates a login for someone else. A throwaway second app instance is used so
 * the signed-in admin or controller stays signed in.
 */
export async function createLogin(email: string, password: string): Promise<string> {
  const secondary = initializeApp(config, `create-${Date.now()}`)
  try {
    const secondaryAuth = initializeAuth(secondary, { persistence: inMemoryPersistence })
    if (useEmulators) connectAuthEmulator(secondaryAuth, AUTH_EMULATOR, { disableWarnings: true })
    const { user } = await createUserWithEmailAndPassword(secondaryAuth, email, password)
    await signOut(secondaryAuth)
    return user.uid
  } finally {
    await deleteApp(secondary)
  }
}
