import React, { createContext, useContext, useState, useEffect } from 'react';
import {
  EmailAuthProvider, onAuthStateChanged, reauthenticateWithCredential,
  sendPasswordResetEmail, signInWithEmailAndPassword, signOut, updatePassword,
} from 'firebase/auth';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { auth, db } from '../lib/firebase';
import { User } from '../types';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  resetPassword: (email: string) => Promise<void>;
  updateUser: (data: Partial<User> & { current_password?: string; new_password?: string }) => Promise<void>;
}

const AuthContext = createContext<AuthContextType | null>(null);

async function loadProfile(userId: string): Promise<User | null> {
  const snap = await getDoc(doc(db, 'users', userId));
  const data = snap.data();
  if (!data || data.disabled) return null;
  // Staff list is who bookers notify; covers the first admin, added by hand
  if (data.role === 'admin') await setDoc(doc(db, 'staff', userId), {}).catch(() => {});
  return { ...data, id: userId, email: data.email ?? auth.currentUser?.email } as User;
}

function fail(error: string): never {
  throw { response: { data: { error } } };
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => onAuthStateChanged(auth, async account => {
    try {
      setUser(account ? await loadProfile(account.uid) : null);
    } catch {
      setUser(null);
    }
    setLoading(false);
  }), []);

  const login = async (email: string, password: string) => {
    let userId: string;
    try {
      userId = (await signInWithEmailAndPassword(auth, email, password)).user.uid;
    } catch {
      fail('Invalid email or password');
    }
    const profile = await loadProfile(userId).catch(() => null);
    if (!profile) {
      await signOut(auth);
      fail('This account does not have access. Contact the hall.');
    }
    setUser(profile);
  };

  const logout = () => {
    signOut(auth);
    setUser(null);
  };

  const resetPassword = (email: string) => sendPasswordResetEmail(auth, email);

  const updateUser = async (data: Partial<User> & { current_password?: string; new_password?: string }) => {
    const { current_password, new_password, ...profileData } = data;

    if (new_password) {
      if (!current_password) fail('Current password is required');
      const account = auth.currentUser!;
      try {
        await reauthenticateWithCredential(account, EmailAuthProvider.credential(account.email!, current_password));
      } catch {
        fail('Current password is incorrect');
      }
      await updatePassword(account, new_password).catch((e: Error) => fail(e.message));
      return;
    }

    const allowed = ['name', 'organisation', 'phone', 'contact_preference'];
    const updates = Object.fromEntries(
      Object.entries(profileData).filter(([k, v]) => allowed.includes(k) && v !== undefined));
    if (Object.keys(updates).length === 0) return;

    await updateDoc(doc(db, 'users', user!.id), updates).catch((e: Error) => fail(e.message));
    setUser(prev => prev ? { ...prev, ...updates } : null);
  };

  return (
    <AuthContext.Provider value={{ user, loading, login, logout, resetPassword, updateUser }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextType {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
}
