/**
 * FIREBASE CONFIGURATION
 * ======================
 * Replace placeholder values with your Firebase project credentials.
 * Firebase Console > Project Settings > General > Your apps > Web app
 *
 * Enable in Firebase Console:
 *  - Authentication > Sign-in method > Email/Password
 *  - Firestore Database (start in test mode)
 */
const firebaseConfig = {
  apiKey: "AIzaSyCj4Sw7tB81RRu4Hsrd_FOPNTy0bSrUCtM",
  authDomain: "ois-pbl.firebaseapp.com",
  projectId: "ois-pbl",
  storageBucket: "ois-pbl.firebasestorage.app",
  messagingSenderId: "198794995164",
  appId: "1:198794995164:web:613fdcab9fc21c217c1b19",
  measurementId: "G-QTQTJ3PB1R"
};

/**
 * MANAGER EMAIL
 * =============
 * This email will have manager privileges.
 * Create this account through the normal signup page —
 * the app auto-assigns the manager role when this email is detected.
 */
const MANAGER_EMAIL = "dhruvsyam21@gmail.com";

/**
 * GOOGLE OAUTH CLIENT ID
 * ======================
 * Required for Google Drive API access.
 * Google Cloud Console > APIs & Services > Credentials > OAuth 2.0 Client ID
 * App type: Web application
 * Add your domain to Authorized JavaScript Origins.
 */
const GOOGLE_CLIENT_ID = "164851164992-i1tasb2kqes2lh98bn395snlng9jlb6l.apps.googleusercontent.com";

// Initialize Firebase
firebase.initializeApp(firebaseConfig);
const db = firebase.firestore();
db.enablePersistence().catch((err) => {
  if (err.code === 'failed-precondition') {
    console.warn('Firestore persistence failed: multiple tabs open.');
  } else if (err.code === 'unimplemented') {
    console.warn('Firestore persistence is not available in this environment.');
  }
});
const auth = firebase.auth();
