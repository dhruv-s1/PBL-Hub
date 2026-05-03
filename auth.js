/**
 * auth.js — Firebase Authentication helpers
 */

const Auth = (() => {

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

  /**
   * Safely read a user profile from Firestore.
   * Falls back to cache, then to a default object if offline.
   */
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

  /**
   * Safely write a user profile to Firestore.
   * Silently logs on failure so auth flow is not blocked.
   */
  async function _setUserDoc(uid, data) {
    try {
      await db.collection('users').doc(uid).set(data, { merge: true });
    } catch (err) {
      console.warn('Firestore write failed (offline?):', err.message);
    }
  }

  /** Sign up a new user, create their Firestore profile.
   *  @param {string} email
   *  @param {string} password
   *  @param {string|null} grade   – grade chosen at signup (students + teachers; null for manager)
   *  @param {string|null} section – section taught (teachers only; null otherwise)
   */
  async function signUp(email, password, grade = null, section = null) {
    // ── Allowlist gate ──────────────────────────────────────────────────────
    const allowedRole = await checkAllowlist(email);
    if (!allowedRole) {
      const err = new Error(
        'Access denied. Your email is not on the approved list. ' +
        'Please contact your administrator.'
      );
      err.code = 'auth/access-denied';
      throw err;
    }
    // ────────────────────────────────────────────────────────────────────────
    const cred = await auth.createUserWithEmailAndPassword(email, password);
    const role = allowedRole; // determined by the allowlist
    const profileData = {
      email: email.toLowerCase(),
      role,
      registered: false,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    // Store grade for students and teachers at signup time
    if ((role === 'student' || role === 'teacher') && grade) {
      profileData.grade = grade;
    }
    // Store section for teachers and coordinators
    if ((role === 'teacher' || role === 'coordinator') && section) {
      profileData.section = section;
    }
    await _setUserDoc(cred.user.uid, profileData);
    return { user: cred.user, role };
  }

  /**
   * Sign in existing user, return role.
   * @param {string} email
   * @param {string} password
   * @param {string|null} activeGrade – for managers: which grade scope they selected ('all' or '1'-'9')
   */
  async function signIn(email, password, activeGrade = null) {
    const cred = await auth.signInWithEmailAndPassword(email, password);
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

    // For managers: persist which grade scope they chose for this session
    if (role === 'manager' && activeGrade) {
      sessionStorage.setItem('managerActiveGrade', activeGrade);
    }
    // For coordinators: persist which section scope they chose for this session
    if (role === 'coordinator' && activeGrade) {
      sessionStorage.setItem('coordinatorActiveSection', activeGrade);
    }

    return { user: cred.user, role };
  }

  /**
   * Send password reset email
   */
  async function resetPassword(email) {
    await auth.sendPasswordResetEmail(email);
  }

  /** Sign out */
  async function signOut() {
    sessionStorage.removeItem('managerActiveGrade');
    sessionStorage.removeItem('coordinatorActiveSection');
    await auth.signOut();
    window.location.href = getRoot() + 'auth.html';
  }

  /** Auth state listener – calls cb(user, role) or cb(null) */
  function onStateChange(cb) {
    auth.onAuthStateChanged(async (user) => {
      if (!user) return cb(null, null);
      const data = await _getUserDoc(user.uid);
      const role = data ? (data.role || 'student') : 'student';
      cb(user, role);
    });
  }

  /** Require auth – redirects to login if not authenticated */
  function requireAuth(expectedRole, cb) {
    auth.onAuthStateChanged(async (user) => {
      if (!user) {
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

  /** Helper: get root path (works in subdirectories) */
  function getRoot() {
    const p = window.location.pathname;
    return p.includes('/student/') || p.includes('/manager/') || p.includes('/teacher/') || p.includes('/coordinator/') ? '../' : './';
  }

  /** Get the manager's currently active grade scope from session */
  function getManagerGrade() {
    return sessionStorage.getItem('managerActiveGrade') || 'all';
  }

  /** Get the coordinator's currently active section scope from session */
  function getCoordinatorSection() {
    return sessionStorage.getItem('coordinatorActiveSection') || 'primary';
  }

  return { signUp, signIn, signOut, resetPassword, onStateChange, requireAuth, getRoot, getManagerGrade, getCoordinatorSection, checkAllowlist };
})();
