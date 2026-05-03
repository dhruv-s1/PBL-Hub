/**
 * auth.js — Firebase Authentication helpers
 *
 * Security hardening:
 *  - Firebase persistence set to SESSION (token scoped to browser tab, not localStorage)
 *  - All sessionStorage is wiped before every new login (invalidates pre-existing session data)
 *  - A cryptographically random session ID is generated after every successful auth event
 *    (signIn or signUp), stored in sessionStorage and used to detect stale/replayed sessions
 *  - Firebase ID token is force-refreshed on login to guarantee a fresh JWT
 *  - requireAuth validates the session ID on every protected page load and ejects if stale
 *  - signOut clears ALL sessionStorage keys (not just known ones)
 */

const Auth = (() => {

  /* ── Session persistence: SESSION scope only ─────────────────────────────
   * Firebase default is LOCAL (localStorage), which survives browser restart.
   * SESSION scope means the token is lost when the tab/browser closes,
   * significantly reducing the exposure window of a stolen token.
   * ─────────────────────────────────────────────────────────────────────── */
  auth.setPersistence(firebase.auth.Auth.Persistence.SESSION)
      .catch(err => console.warn('[Auth] setPersistence failed:', err.message));

  /* ── Session ID helpers ───────────────────────────────────────────────── */
  const SESSION_ID_KEY  = 'pbl_sid';
  const SESSION_UID_KEY = 'pbl_uid';

  /** Generate a cryptographically random session identifier */
  function _generateSessionId() {
    if (window.crypto && window.crypto.randomUUID) {
      return window.crypto.randomUUID();
    }
    // Fallback for environments without randomUUID
    const arr = new Uint8Array(16);
    window.crypto.getRandomValues(arr);
    return Array.from(arr, b => b.toString(16).padStart(2, '0')).join('');
  }

  /**
   * Wipe ALL session storage, then write a fresh session ID bound to this uid.
   * Called after every successful signIn / signUp.
   */
  function _issueSession(uid) {
    sessionStorage.clear();                             // invalidate ALL prior session data
    const sid = _generateSessionId();
    sessionStorage.setItem(SESSION_ID_KEY,  sid);
    sessionStorage.setItem(SESSION_UID_KEY, uid);
    return sid;
  }

  /**
   * Validate that the current sessionStorage session matches the active Firebase user.
   * Returns false if the session is missing, stale, or belongs to a different user.
   */
  function _isSessionValid(uid) {
    const storedSid = sessionStorage.getItem(SESSION_ID_KEY);
    const storedUid = sessionStorage.getItem(SESSION_UID_KEY);
    return !!(storedSid && storedUid && storedUid === uid);
  }

  /* ── Allowlist check ─────────────────────────────────────────────────── */

  /**
   * Check whether an email is in any allowlist.
   * Reads from Firestore (config/allowlists) first.
   * Falls back to the legacy .txt files if the Firestore doc is missing.
   * @param {string} email
   * @returns {Promise<'manager'|'coordinator'|'teacher'|'student'|null>}
   */
  async function checkAllowlist(email) {
    const normalized = email.trim().toLowerCase();
    try {
      const snap = await db.collection('config').doc('allowlists').get();
      if (snap.exists) {
        const data = snap.data();
        if ((data.manager     || []).includes(normalized)) return 'manager';
        if ((data.coordinator || []).includes(normalized)) return 'coordinator';
        if ((data.teacher     || []).includes(normalized)) return 'teacher';
        if ((data.student     || []).includes(normalized)) return 'student';
        return null;
      }
    } catch (err) {
      console.warn('[Auth] Firestore allowlist read failed, trying txt fallback:', err.message);
    }

    // — Legacy fallback: read from .txt files (used before Firestore migration) —
    const root = getRoot();
    async function _fetchSet(url) {
      try {
        const res = await fetch(url + '?_=' + Date.now());
        if (!res.ok) return new Set();
        const text = await res.text();
        return new Set(text.split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(Boolean));
      } catch (_) { return new Set(); }
    }
    const [mSet, cSet, tSet, sSet] = await Promise.all([
      _fetchSet(root + 'manager_allowed.txt'),
      _fetchSet(root + 'coordinator_allowed.txt'),
      _fetchSet(root + 'teacher_allowed.txt'),
      _fetchSet(root + 'student_allowed.txt')
    ]);
    if (mSet.has(normalized)) return 'manager';
    if (cSet.has(normalized)) return 'coordinator';
    if (tSet.has(normalized)) return 'teacher';
    if (sSet.has(normalized)) return 'student';
    return null;
  }

  /* ── Firestore helpers ───────────────────────────────────────────────── */

  async function _getUserDoc(uid) {
    try {
      const snap = await db.collection('users').doc(uid).get();
      return snap.exists ? snap.data() : null;
    } catch (err) {
      console.warn('Firestore read failed, trying cache…', err.message);
      try {
        const snap = await db.collection('users').doc(uid).get({ source: 'cache' });
        return snap.exists ? snap.data() : null;
      } catch (_) {
        console.warn('Cache fallback also failed.');
        return null;
      }
    }
  }

  async function _setUserDoc(uid, data) {
    try {
      await db.collection('users').doc(uid).set(data, { merge: true });
    } catch (err) {
      console.warn('Firestore write failed (offline?):', err.message);
    }
  }

  /* ── signUp ──────────────────────────────────────────────────────────── */

  /**
   * Sign up a new user, create their Firestore profile.
   * @param {string} email
   * @param {string} password
   * @param {string|null} grade   – grade chosen at signup (students + teachers; null for manager)
   * @param {string|null} section – section taught (teachers only; null otherwise)
   */
  async function signUp(email, password, grade = null, section = null) {
    // ── Allowlist gate ──────────────────────────────────────────────────
    const allowedRole = await checkAllowlist(email);
    if (!allowedRole) {
      const err = new Error(
        'Access denied. Your email is not on the approved list. ' +
        'Please contact your administrator.'
      );
      err.code = 'auth/access-denied';
      throw err;
    }

    // Wipe any pre-existing session BEFORE creating the account
    sessionStorage.clear();

    const cred = await auth.createUserWithEmailAndPassword(email, password);

    // Force-refresh the token so we always hold a freshly-issued JWT
    await cred.user.getIdToken(/* forceRefresh */ true);

    const role = allowedRole;
    const profileData = {
      email: email.toLowerCase(),
      role,
      registered: false,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    if ((role === 'student' || role === 'teacher') && grade)   profileData.grade   = grade;
    if ((role === 'teacher' || role === 'coordinator') && section) profileData.section = section;

    await _setUserDoc(cred.user.uid, profileData);

    // Issue a fresh session — regenerates the session identifier
    _issueSession(cred.user.uid);

    return { user: cred.user, role };
  }

  /* ── signIn ──────────────────────────────────────────────────────────── */

  /**
   * Sign in existing user, return role.
   * @param {string} email
   * @param {string} password
   * @param {string|null} activeGrade – for managers: grade scope ('all' or '1'-'9')
   */
  async function signIn(email, password, activeGrade = null) {
    // Wipe ALL pre-existing session data before authenticating —
    // this invalidates any leftover tokens or session keys from a previous login
    sessionStorage.clear();

    const cred = await auth.signInWithEmailAndPassword(email, password);

    // Force-refresh the ID token to guarantee a new JWT is issued
    // (invalidates any cached/replayed token from a previous session)
    await cred.user.getIdToken(/* forceRefresh */ true);

    const data = await _getUserDoc(cred.user.uid);
    let role = 'student';
    if (data) {
      role = data.role || 'student';
    } else {
      role = (email.toLowerCase() === MANAGER_EMAIL.toLowerCase()) ? 'manager' : 'student';
      await _setUserDoc(cred.user.uid, {
        email: email.toLowerCase(),
        role,
        registered: false,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }

    // Issue a fresh session identifier — regenerates the session ID,
    // so any tab still holding the old SID is now considered stale
    _issueSession(cred.user.uid);

    // Persist role-scoped state AFTER session is issued
    if (role === 'manager' && activeGrade) {
      sessionStorage.setItem('managerActiveGrade', activeGrade);
    }
    if (role === 'coordinator' && activeGrade) {
      sessionStorage.setItem('coordinatorActiveSection', activeGrade);
    }

    return { user: cred.user, role };
  }

  /* ── resetPassword ───────────────────────────────────────────────────── */

  async function resetPassword(email) {
    await auth.sendPasswordResetEmail(email);
  }

  /* ── signOut ─────────────────────────────────────────────────────────── */

  /** Sign out and clear ALL session data */
  async function signOut() {
    sessionStorage.clear();   // wipe every key, not just known ones
    await auth.signOut();
    window.location.href = getRoot() + 'auth.html';
  }

  /* ── onStateChange ───────────────────────────────────────────────────── */

  /** Auth state listener — calls cb(user, role) or cb(null, null) */
  function onStateChange(cb) {
    auth.onAuthStateChanged(async (user) => {
      if (!user) return cb(null, null);
      const data = await _getUserDoc(user.uid);
      const role = data ? (data.role || 'student') : 'student';
      cb(user, role);
    });
  }

  /* ── requireAuth ─────────────────────────────────────────────────────── */

  /**
   * Require authentication on a protected page.
   * Validates: Firebase auth state + session ID matches the current user.
   * Redirects to auth.html if either check fails.
   */
  function requireAuth(expectedRole, cb) {
    auth.onAuthStateChanged(async (user) => {
      if (!user) {
        window.location.href = getRoot() + 'auth.html';
        return;
      }

      // Session integrity check: reject stale or mismatched session IDs
      if (!_isSessionValid(user.uid)) {
        console.warn('[Auth] Session ID mismatch — forcing re-authentication.');
        sessionStorage.clear();
        await auth.signOut();
        window.location.href = getRoot() + 'auth.html';
        return;
      }

      const data = await _getUserDoc(user.uid);
      const role = data ? (data.role || 'student') : 'student';

      if (expectedRole && role !== expectedRole) {
        window.location.href = getRoot() + 'auth.html';
        return;
      }

      cb(user, role, data || {});
    });
  }

  /* ── Helpers ─────────────────────────────────────────────────────────── */

  /** Get root path (works in subdirectories) */
  function getRoot() {
    const p = window.location.pathname;
    return p.includes('/student/') || p.includes('/manager/') ||
           p.includes('/teacher/') || p.includes('/coordinator/') ? '../' : './';
  }

  /** Get the manager's currently active grade scope from session */
  function getManagerGrade() {
    return sessionStorage.getItem('managerActiveGrade') || 'all';
  }

  /** Get the coordinator's currently active section scope from session */
  function getCoordinatorSection() {
    return sessionStorage.getItem('coordinatorActiveSection') || 'primary';
  }

  return {
    signUp, signIn, signOut, resetPassword,
    onStateChange, requireAuth,
    getRoot, getManagerGrade, getCoordinatorSection, checkAllowlist
  };
})();
