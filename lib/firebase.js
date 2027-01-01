import { initializeApp, getApps, getApp } from 'firebase/app';
import { getAuth, GoogleAuthProvider } from 'firebase/auth';
import { getFirestore } from 'firebase/firestore';

const firebaseConfig = {
  apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY?.trim(),
  authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN?.trim(),
  projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID?.trim(),
  storageBucket: process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET?.trim(),
  messagingSenderId: process.env.NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID?.trim(),
  appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID?.trim(),
};

const hasFirebaseEnv = Boolean(
  firebaseConfig.apiKey &&
    firebaseConfig.apiKey !== 'your_firebase_api_key' &&
    firebaseConfig.authDomain &&
    firebaseConfig.authDomain !== 'your_auth_domain' &&
    firebaseConfig.projectId &&
    firebaseConfig.projectId !== 'your_project_id' &&
    firebaseConfig.appId &&
    firebaseConfig.appId !== 'your_app_id'
);

/**
 * Indicates whether Firebase has valid credentials and initialized successfully
 */
let isFirebaseConfigured = false;
let app = null;
let auth = null;
let db = null;
let googleProvider = null;

if (hasFirebaseEnv) {
  try {
    app = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    auth = getAuth(app);
    db = getFirestore(app);
    googleProvider = new GoogleAuthProvider();
    googleProvider.setCustomParameters({ prompt: 'select_account' });
    isFirebaseConfigured = true;
  } catch (err) {
    app = null;
    auth = null;
    db = null;
    googleProvider = null;
    isFirebaseConfigured = false;
    console.warn('[PriorityAI Firebase] Initialization fallback to mock mode:', err?.message || err);
  }
}

export { isFirebaseConfigured, app, auth, db, googleProvider };
