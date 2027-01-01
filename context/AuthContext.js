'use client';

import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { auth, db, googleProvider, isFirebaseConfigured } from '@/lib/firebase';
import {
  signInWithPopup,
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  updateProfile,
  signOut as firebaseSignOut,
  onAuthStateChanged,
} from 'firebase/auth';
import {
  collection,
  addDoc,
  getDocs,
  doc,
  deleteDoc,
  query,
  orderBy,
  serverTimestamp,
} from 'firebase/firestore';

const AuthContext = createContext({
  user: null,
  loading: true,
  isDemoMode: true,
  signInWithGoogle: async () => {},
  loginWithEmail: async () => {},
  signupWithEmail: async () => {},
  logout: async () => {},
  saveSessionToHistory: async () => {},
  getUserHistory: async () => {},
  deleteHistoryItem: async () => {},
});

/** Simple string hash for mock user UID generation */
function hashString(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
}

/** Safely read and validate mock history array from localStorage without destroying unreadable data */
function readMockHistory() {
  if (typeof window === 'undefined') return { items: [], corrupted: false };
  try {
    const raw = localStorage.getItem('priority_history_mock');
    if (raw === null) return { items: [], corrupted: false };
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) return { items: parsed, corrupted: false };
    return { items: [], corrupted: true };
  } catch {
    return { items: [], corrupted: true };
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const isDemoMode = !isFirebaseConfigured;

  // Listen to Auth changes in Real Firebase or load from LocalStorage in Mock mode
  useEffect(() => {
    if (isFirebaseConfigured && auth) {
      const unsubscribe = onAuthStateChanged(auth, (currentUser) => {
        if (currentUser) {
          setUser({
            uid: currentUser.uid,
            email: currentUser.email,
            displayName: currentUser.displayName || currentUser.email?.split('@')[0] || 'PM User',
            photoURL: currentUser.photoURL,
          });
        } else {
          setUser(null);
        }
        setLoading(false);
      });
      return () => unsubscribe();
    } else {
      // Mock mode fallback
      if (typeof window !== 'undefined') {
        try {
          const storedMockUser = localStorage.getItem('priority_mock_user');
          if (storedMockUser) {
            const parsedUser = JSON.parse(storedMockUser);
            if (parsedUser && typeof parsedUser === 'object' && typeof parsedUser.uid === 'string') {
              setUser(parsedUser);
            } else {
              localStorage.removeItem('priority_mock_user');
            }
          }
        } catch {
          try {
            localStorage.removeItem('priority_mock_user');
          } catch {
            // Ignore storage removal errors
          }
        }
      }
      setLoading(false);
    }
  }, []);

  // ─── Auth Methods (Bolt optimization: memoized callbacks prevent unnecessary re-renders) ───

  const signInWithGoogle = useCallback(async () => {
    if (isFirebaseConfigured && auth && googleProvider) {
      const result = await signInWithPopup(auth, googleProvider);
      const u = result.user;
      const formatted = {
        uid: u.uid,
        email: u.email,
        displayName: u.displayName || u.email?.split('@')[0],
        photoURL: u.photoURL,
      };
      setUser(formatted);
      return formatted;
    } else {
      // Demo Google login (deterministic UID prevents orphaning saved demo history across re-logins)
      const mockEmail = 'alex.rivera@growthpm.ai';
      const mockUser = {
        uid: 'demo_google_user_' + hashString(mockEmail),
        email: mockEmail,
        displayName: 'Alex Rivera (Demo)',
        photoURL: 'https://images.unsplash.com/photo-1534528741775-53994a69daeb?auto=format&fit=crop&w=256&q=80',
        providerId: 'google.com',
      };
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('priority_mock_user', JSON.stringify(mockUser));
          const { items: mockHistory, corrupted } = readMockHistory();
          if (!corrupted) {
            let migrated = false;
            const updatedHistory = mockHistory.map((item) => {
              if (
                item &&
                typeof item === 'object' &&
                typeof item.userId === 'string' &&
                item.userId.startsWith('demo_google_user_') &&
                item.userId !== mockUser.uid
              ) {
                migrated = true;
                return { ...item, userId: mockUser.uid };
              }
              return item;
            });
            if (migrated) {
              localStorage.setItem('priority_history_mock', JSON.stringify(updatedHistory));
            }
          }
        } catch {
          // Non-fatal: keep in-memory session when browser storage is blocked
        }
      }
      setUser(mockUser);
      return mockUser;
    }
  }, []);

  // Security: Input validation & sanitization helper for user email and displayName
  const validateAuthInputs = (email, displayName) => {
    const cleanEmail = typeof email === 'string' ? email.trim() : '';
    if (!cleanEmail || cleanEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      throw new Error('Please enter a valid email address.');
    }
    if (displayName && (typeof displayName !== 'string' || displayName.trim().length > 100)) {
      throw new Error('Display name must not exceed 100 characters.');
    }
    return cleanEmail;
  };

  const loginWithEmail = useCallback(async (email, password) => {
    if (!email || !password) {
      throw new Error('Please fill in both email and password.');
    }
    const cleanEmail = validateAuthInputs(email);

    if (isFirebaseConfigured && auth) {
      const creds = await signInWithEmailAndPassword(auth, cleanEmail, password);
      const u = creds.user;
      const formatted = {
        uid: u.uid,
        email: u.email,
        displayName: u.displayName || u.email?.split('@')[0],
        photoURL: u.photoURL,
      };
      setUser(formatted);
      return formatted;
    } else {
      // Demo Email login
      const mockUser = {
        uid: 'demo_user_' + hashString(cleanEmail),
        email: cleanEmail,
        displayName: cleanEmail.split('@')[0],
        photoURL: null,
        providerId: 'password',
      };
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('priority_mock_user', JSON.stringify(mockUser));
        } catch {
          // Non-fatal: keep in-memory session when browser storage is blocked
        }
      }
      setUser(mockUser);
      return mockUser;
    }
  }, []);

  const signupWithEmail = useCallback(async (email, password, displayName) => {
    if (!email || !password) {
      throw new Error('Please fill in both email and password.');
    }
    if (password.length < 6) {
      throw new Error('Password must be at least 6 characters.');
    }
    const cleanEmail = validateAuthInputs(email, displayName);
    const cleanDisplayName = displayName ? displayName.trim() : '';

    if (isFirebaseConfigured && auth) {
      const creds = await createUserWithEmailAndPassword(auth, cleanEmail, password);
      const u = creds.user;
      if (cleanDisplayName) {
        try {
          await updateProfile(u, { displayName: cleanDisplayName });
        } catch {
          // ignore profile update error
        }
      }
      const formatted = {
        uid: u.uid,
        email: u.email,
        displayName: cleanDisplayName || u.displayName || u.email?.split('@')[0],
        photoURL: u.photoURL,
      };
      setUser(formatted);
      return formatted;
    } else {
      // Demo Email signup
      const mockUser = {
        uid: 'demo_user_' + hashString(cleanEmail),
        email: cleanEmail,
        displayName: cleanDisplayName || cleanEmail.split('@')[0],
        photoURL: null,
        providerId: 'password',
      };
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('priority_mock_user', JSON.stringify(mockUser));
        } catch {
          // Non-fatal: keep in-memory session when browser storage is blocked
        }
      }
      setUser(mockUser);
      return mockUser;
    }
  }, []);

  const logout = useCallback(async () => {
    if (isFirebaseConfigured && auth) {
      await firebaseSignOut(auth);
    } else {
      if (typeof window !== 'undefined') {
        try {
          localStorage.removeItem('priority_mock_user');
        } catch {
          // Non-fatal: still clear React user state
        }
      }
    }
    setUser(null);
  }, []);

  // ─── Database History Methods (Bolt optimization: memoized callbacks prevent redundant history fetches) ───

  const saveSessionToHistory = useCallback(async (sessionData) => {
    if (!user) {
      throw new Error('You must be logged in to save prioritization history.');
    }

    if (!sessionData || typeof sessionData !== 'object') {
      throw new Error('Invalid session data.');
    }

    // Security: Validate user.uid to prevent Firestore path traversal attacks (CWE-22)
    if (typeof user?.uid !== 'string' || !user.uid || !/^[a-zA-Z0-9_-]+$/.test(user.uid)) {
      throw new Error('Invalid user account ID.');
    }

    const features = Array.isArray(sessionData.features)
      ? sessionData.features.filter((f) => f && typeof f === 'object' && !Array.isArray(f))
      : [];

    let topFeature = 'N/A';
    let topRice = 0;
    for (let i = 0; i < features.length; i++) {
      const f = features[i];
      const score = Number(f.rice_score);
      const validScore = Number.isFinite(score) ? score : 0;
      if (i === 0 || validScore > topRice) {
        topRice = validScore;
        topFeature = f.name || 'N/A';
      }
    }

    const title =
      sessionData.title ||
      (features[0]?.name
        ? `${features[0].name}${features.length > 1 ? ` +${features.length - 1} more` : ''}`
        : 'Feature Prioritization');

    if (isFirebaseConfigured && db) {
      const historyCol = collection(db, 'users', user.uid, 'history');
      const docRef = await addDoc(historyCol, {
        title,
        features,
        featureCount: features.length,
        topFeature,
        topRice,
        model: sessionData.model || 'meta/llama-3.3-70b-instruct',
        createdAt: serverTimestamp(),
      });
      return docRef.id;
    } else {
      // Demo Firestore mock
      const { items: mockHistory, corrupted } = readMockHistory();
      if (corrupted) {
        throw new Error('Existing browser history could not be read. Refusing to overwrite it.');
      }
      const newItem = {
        id: 'hist_' + Date.now() + '_' + Math.random().toString(36).substring(2, 7),
        userId: user.uid,
        title,
        features,
        featureCount: features.length,
        topFeature,
        topRice,
        model: sessionData.model || 'meta/llama-3.3-70b-instruct',
        createdAt: new Date().toISOString(),
      };
      mockHistory.unshift(newItem);
      if (typeof window !== 'undefined') {
        try {
          localStorage.setItem('priority_history_mock', JSON.stringify(mockHistory));
        } catch {
          throw new Error('Unable to save session to browser storage.');
        }
      }
      return newItem.id;
    }
  }, [user]);

  const getUserHistory = useCallback(async () => {
    if (!user) return [];

    // Security: Validate user.uid to prevent Firestore path traversal attacks (CWE-22)
    if (typeof user?.uid !== 'string' || !user.uid || !/^[a-zA-Z0-9_-]+$/.test(user.uid)) {
      console.warn('[PriorityAI Auth] Invalid or potentially malicious user ID rejected:', user?.uid);
      throw new Error('Invalid user account ID.');
    }

    if (isFirebaseConfigured && db) {
      const historyCol = collection(db, 'users', user.uid, 'history');
      const q = query(historyCol, orderBy('createdAt', 'desc'));
      const snapshot = await getDocs(q);
      return snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          ...data,
          createdAt: data.createdAt?.toDate ? data.createdAt.toDate().toISOString() : data.createdAt || new Date().toISOString(),
        };
      });
    } else {
      // Demo Firestore mock
      const { items: mockHistory, corrupted } = readMockHistory();
      if (corrupted) {
        console.warn('[PriorityAI Auth] Stored browser history could not be parsed; preserving existing data.');
        throw new Error('Stored browser history could not be read.');
      }
      return mockHistory.filter((item) => item && item.userId === user.uid);
    }
  }, [user]);

  const deleteHistoryItem = useCallback(async (id) => {
    if (!user) {
      throw new Error('You must be logged in to delete prioritization history.');
    }

    // Security: Validate user.uid and history document ID to prevent Firestore path traversal attacks (CWE-22 / CWE-352)
    if (typeof user?.uid !== 'string' || !user.uid || !/^[a-zA-Z0-9_-]+$/.test(user.uid)) {
      console.warn('[PriorityAI Auth] Invalid or potentially malicious user ID rejected:', user?.uid);
      throw new Error('Invalid user account ID.');
    }
    if (typeof id !== 'string' || !id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
      console.warn('[PriorityAI Auth] Invalid or potentially malicious history document ID rejected:', id);
      throw new Error('Invalid history item ID.');
    }

    if (isFirebaseConfigured && db) {
      const docRef = doc(db, 'users', user.uid, 'history', id);
      await deleteDoc(docRef);
    } else {
      if (typeof window !== 'undefined') {
        const { items: mockHistory, corrupted } = readMockHistory();
        if (corrupted) {
          throw new Error('Existing browser history could not be read. Refusing to modify it.');
        }
        const filtered = mockHistory.filter((item) => !(item && item.id === id && item.userId === user.uid));
        try {
          localStorage.setItem('priority_history_mock', JSON.stringify(filtered));
        } catch {
          throw new Error('Unable to update browser storage.');
        }
      }
    }
  }, [user]);

  // Bolt optimization: Memoize context value to prevent unnecessary re-renders of all context consumers on parent state updates
  const contextValue = useMemo(
    () => ({
      user,
      loading,
      isDemoMode,
      signInWithGoogle,
      loginWithEmail,
      signupWithEmail,
      logout,
      saveSessionToHistory,
      getUserHistory,
      deleteHistoryItem,
    }),
    [
      user,
      loading,
      isDemoMode,
      signInWithGoogle,
      loginWithEmail,
      signupWithEmail,
      logout,
      saveSessionToHistory,
      getUserHistory,
      deleteHistoryItem,
    ]
  );

  return (
    <AuthContext.Provider value={contextValue}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}
