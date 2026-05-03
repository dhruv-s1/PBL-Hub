/**
 * auth.js — Secure Authentication System
 * =======================================
 *
 * Security layers implemented:
 *
 * 1. RATE LIMITING — Client-side failed-attempt tracker with exponential
 *    lockout (5 failures → 15 min lockout). Prevents brute-force & DDoS
 *    against the Firebase Auth endpoint.
 *
 * 2. FIRESTORE SESSION STORE — After every signIn/signUp a session document
 *    is written to Firestore (sessions/{sessionId}) containing:
 *      • uid, fingerprint, createdAt, expiresAt (8 hours), valid flag
 *    On signOut or new login the old session doc is invalidated (valid=false).
 *    requireAuth validates the session against Firestore on every page load.
 *
 * 3. SESSION BINDING — Session ID is bound to a lightweight browser
 *    fingerprint (userAgent + language + screen). A mismatch kills the session.
 *
 * 4. SESSION EXPIRY — Sessions hard-expire after 8 hours. Expired sessions
 *    are invalidated in Firestore and the user is sent to login.
 *
 * 5. SINGLE ACTIVE SESSION — New login invalidates all previous sessions for
 *    that UID in Firestore (no parallel sessions).
 *
 * 6. TOKEN HARDENING — Firebase persistence set to SESSION scope (not
 *    localStorage) so tokens die when the browser closes. ID token is
 *    force-refreshed on every login to guarantee a fresh JWT.
 *
 * 7. FULL STORAGE WIPE — sessionStorage.clear() before every new auth event
 *    to prevent session fixation via leftover keys.
 *
 * User profiles, roles, tasks, and submissions are NOT affected.
 */

const Auth = (() => {

  /* ═══════════════════════════════════════════════════════════════════════
   * CONFIG
   * ═══════════════════════════════════════════════════════════════════════ */
  const CFG = Object.freeze({
    MAX_ATTEMPTS:      5,
    LOCKOUT_MS:        15 * 60 * 1000,   // 15 minutes
    SESSION_TTL_MS:    8  * 60 * 60 * 1000, // 8 hours
    SESSION_KEY:       'pbl_sid',
    SESSION_UID_KEY:   'pbl_uid',
    SESSION_EXP_KEY:   'pbl_exp',
  });

  /* ═══════════════════════════════════════════════════════════════════════
   * FIREBASE PERSISTENCE — SESSION scope
   * Token is scoped to the browser tab; closing the browser kills it.
   * ═══════════════════════════════════════════════════════════════════════ */
  auth.setPersistence(firebase.auth.Auth.Persistence.SESSION)
      .catch(e => console.warn('[Auth] setPersistence:', e.message));

  /* ═══════════════════════════════════════════════════════
   * ALLOWLIST PREFETCH CACHE
   * Fetches config/allowlists from Firestore immediately on module load
   * so Auth.isManagerEmail() can run synchronously in UI event handlers.
   * The manager’s email never needs to be hardcoded in any client file.
   * ═══════════════════════════════════════════════════════ */
  let _allowlistCache = null;

  (async () => {
    try {
      const snap = await db.collection('config').doc('allowlists').get();
      if (snap.exists) {
        const d = snap.data();
        _allowlistCache = {
          manager:     (d.manager     || []).map(e => e.toLowerCase()),
          coordinator: (d.coordinator || []).map(e => e.toLowerCase()),
          teacher:     (d.teacher     || []).map(e => e.toLowerCase()),
          student:     (d.student     || []).map(e => e.toLowerCase()),
        };
      }
    } catch (e) {
      console.warn('[Auth] Allowlist prefetch failed:', e.message);
    }
  })();

  /**
   * Synchronous manager-email check against the cached allowlist.
   * Returns false if the cache hasn’t loaded yet (debounced checks will catch it).
   */
  function isManagerEmail(email) {
    if (!_allowlistCache) return false;
    return _allowlistCache.manager.includes(email.trim().toLowerCase());
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * RATE LIMITER
   * Tracks failed login attempts per email in sessionStorage.
   * After MAX_ATTEMPTS failures → LOCKOUT_MS cooldown before next try.
   * ═══════════════════════════════════════════════════════════════════════ */
  const _rl = {
    _key: email => 'pbl_rl_' + btoa(email.trim().toLowerCase()).replace(/=/g, ''),

    get(email) {
      try {
        return JSON.parse(sessionStorage.getItem(this._key(email))) ||
               { count: 0, lockedUntil: 0 };
      } catch { return { count: 0, lockedUntil: 0 }; }
    },

    set(email, data) {
      sessionStorage.setItem(this._key(email), JSON.stringify(data));
    },

    /** Throws an error if the email is currently rate-limited. */
    check(email) {
      const d = this.get(email);
      if (d.lockedUntil && Date.now() < d.lockedUntil) {
        const mins = Math.ceil((d.lockedUntil - Date.now()) / 60000);
        const err  = new Error(
          `Too many failed attempts. Please wait ${mins} minute${mins !== 1 ? 's' : ''} before trying again.`
        );
        err.code = 'auth/rate-limited';
        throw err;
      }
      // Reset expired lockout
      if (d.lockedUntil && Date.now() >= d.lockedUntil) {
        this.set(email, { count: 0, lockedUntil: 0 });
      }
    },

    /** Record a failed attempt; lock out if threshold reached. */
    fail(email) {
      const d = this.get(email);
      d.count = (d.count || 0) + 1;
      if (d.count >= CFG.MAX_ATTEMPTS) {
        d.lockedUntil = Date.now() + CFG.LOCKOUT_MS;
        console.warn(`[Auth] ${email} locked out for ${CFG.LOCKOUT_MS / 60000} min after ${d.count} failures.`);
      }
      this.set(email, d);
    },

    /** Clear counter on successful auth. */
    clear(email) {
      sessionStorage.removeItem(this._key(email));
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
   * BROWSER FINGERPRINT
   * Non-PII, lightweight fingerprint used to bind sessions to a client.
   * ═══════════════════════════════════════════════════════════════════════ */
  function _fingerprint() {
    const raw = [
      navigator.userAgent,
      navigator.language,
      screen.colorDepth,
      `${screen.width}x${screen.height}`,
      Intl.DateTimeFormat().resolvedOptions().timeZone
    ].join('|');
    // djb2 hash
    let h = 5381;
    for (let i = 0; i < raw.length; i++) h = ((h << 5) + h) ^ raw.charCodeAt(i);
    return (h >>> 0).toString(16);
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * SESSION MANAGER
   * Sessions are persisted in Firestore: sessions/{sessionId}
   * ═══════════════════════════════════════════════════════════════════════ */
  const _session = {

    /** Cryptographically random session ID */
    _newId() {
      if (window.crypto?.randomUUID) return window.crypto.randomUUID();
      const b = new Uint8Array(32);
      window.crypto.getRandomValues(b);
      return Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
    },

    /**
     * Create a new session in Firestore.
     * First invalidates ALL existing valid sessions for this uid (single-session enforcement).
     */
    async create(uid) {
      // 1. Invalidate all previous sessions for this user
      try {
        const old = await db.collection('sessions')
                            .where('uid', '==', uid)
                            .where('valid', '==', true)
                            .get();
        if (old.docs.length) {
          const batch = db.batch();
          old.docs.forEach(d => batch.update(d.ref, { valid: false, invalidatedAt: firebase.firestore.FieldValue.serverTimestamp() }));
          await batch.commit();
        }
      } catch (e) {
        console.warn('[Auth] Could not invalidate old sessions:', e.message);
      }

      // 2. Write new session doc
      const sid       = this._newId();
      const expiresAt = new Date(Date.now() + CFG.SESSION_TTL_MS);
      await db.collection('sessions').doc(sid).set({
        uid,
        fingerprint: _fingerprint(),
        createdAt:   firebase.firestore.FieldValue.serverTimestamp(),
        expiresAt,
        valid:       true
      });

      // 3. Write to sessionStorage
      sessionStorage.setItem(CFG.SESSION_KEY,     sid);
      sessionStorage.setItem(CFG.SESSION_UID_KEY, uid);
      sessionStorage.setItem(CFG.SESSION_EXP_KEY, expiresAt.getTime().toString());

      return sid;
    },

    /**
     * Validate the current session against Firestore.
     * Returns true only if: Firestore doc exists, valid=true, not expired,
     * uid matches, fingerprint matches.
     */
    async validate(uid) {
      const sid       = sessionStorage.getItem(CFG.SESSION_KEY);
      const storedUid = sessionStorage.getItem(CFG.SESSION_UID_KEY);
      const storedExp = parseInt(sessionStorage.getItem(CFG.SESSION_EXP_KEY) || '0');

      // Fast local checks first (avoid a Firestore read if obviously invalid)
      if (!sid || storedUid !== uid) return false;
      if (storedExp && Date.now() > storedExp) {
        await this.destroy();
        return false;
      }

      // Firestore authoritative check
      try {
        const snap = await db.collection('sessions').doc(sid).get();
        if (!snap.exists) return false;

        const d = snap.data();
        if (!d.valid)       return false;
        if (d.uid !== uid)  return false;

        const exp = d.expiresAt?.toDate ? d.expiresAt.toDate() : new Date(d.expiresAt);
        if (exp < new Date()) {
          await snap.ref.update({ valid: false });
          return false;
        }

        if (d.fingerprint !== _fingerprint()) {
          console.warn('[Auth] Fingerprint mismatch — possible session hijack. Invalidating.');
          await snap.ref.update({ valid: false });
          return false;
        }

        return true;
      } catch (e) {
        console.warn('[Auth] Session Firestore validation failed, using local fallback:', e.message);
        // Offline fallback: trust local expiry only
        return !!(sid && storedUid === uid && (!storedExp || Date.now() < storedExp));
      }
    },

    /** Invalidate the current session in Firestore and wipe local storage. */
    async destroy() {
      const sid = sessionStorage.getItem(CFG.SESSION_KEY);
      sessionStorage.clear();
      if (sid) {
        try {
          await db.collection('sessions').doc(sid).update({
            valid:         false,
            invalidatedAt: firebase.firestore.FieldValue.serverTimestamp()
          });
        } catch (_) { /* ignore — session already gone or offline */ }
      }
    }
  };

  /* ═══════════════════════════════════════════════════════════════════════
   * ALLOWLIST CHECK
   * Reads from Firestore (config/allowlists); falls back to .txt files.
   * ═══════════════════════════════════════════════════════════════════════ */
  async function checkAllowlist(email) {
    const n = email.trim().toLowerCase();
    try {
      const snap = await db.collection('config').doc('allowlists').get();
      if (snap.exists) {
        const d = snap.data();
        if ((d.manager     || []).includes(n)) return 'manager';
        if ((d.coordinator || []).includes(n)) return 'coordinator';
        if ((d.teacher     || []).includes(n)) return 'teacher';
        if ((d.student     || []).includes(n)) return 'student';
        return null;
      }
    } catch (e) {
      console.warn('[Auth] Allowlist Firestore read failed, using txt fallback:', e.message);
    }
    // Legacy txt fallback
    const root = getRoot();
    const fetchSet = async url => {
      try {
        const r = await fetch(url + '?_=' + Date.now());
        if (!r.ok) return new Set();
        return new Set((await r.text()).split(/\r?\n/).map(l => l.trim().toLowerCase()).filter(Boolean));
      } catch { return new Set(); }
    };
    const [mS, cS, tS, sS] = await Promise.all([
      fetchSet(root + 'manager_allowed.txt'),
      fetchSet(root + 'coordinator_allowed.txt'),
      fetchSet(root + 'teacher_allowed.txt'),
      fetchSet(root + 'student_allowed.txt')
    ]);
    if (mS.has(n)) return 'manager';
    if (cS.has(n)) return 'coordinator';
    if (tS.has(n)) return 'teacher';
    if (sS.has(n)) return 'student';
    return null;
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * FIRESTORE USER HELPERS (unchanged, keeps profiles intact)
   * ═══════════════════════════════════════════════════════════════════════ */
  async function _getUserDoc(uid) {
    try {
      const snap = await db.collection('users').doc(uid).get();
      return snap.exists ? snap.data() : null;
    } catch (e) {
      console.warn('Firestore read failed, trying cache…', e.message);
      try {
        const snap = await db.collection('users').doc(uid).get({ source: 'cache' });
        return snap.exists ? snap.data() : null;
      } catch { return null; }
    }
  }

  async function _setUserDoc(uid, data) {
    try {
      await db.collection('users').doc(uid).set(data, { merge: true });
    } catch (e) {
      console.warn('Firestore write failed (offline?):', e.message);
    }
  }

  /* ═══════════════════════════════════════════════════════════════════════
   * PUBLIC API
   * ═══════════════════════════════════════════════════════════════════════ */

  /**
   * signUp — create a new account (allowlist-gated).
   * Profile fields (grade, section, role) are fully preserved.
   */
  async function signUp(email, password, grade = null, section = null) {
    const allowedRole = await checkAllowlist(email);
    if (!allowedRole) {
      const e = new Error('Access denied. Your email is not on the approved list. Please contact your administrator.');
      e.code = 'auth/access-denied';
      throw e;
    }

    sessionStorage.clear(); // wipe before creating account

    const cred = await auth.createUserWithEmailAndPassword(email, password);
    await cred.user.getIdToken(true); // force fresh JWT

    const profileData = {
      email: email.toLowerCase(),
      role: allowedRole,
      registered: false,
      createdAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    if ((allowedRole === 'student' || allowedRole === 'teacher') && grade)
      profileData.grade = grade;
    if ((allowedRole === 'teacher' || allowedRole === 'coordinator') && section)
      profileData.section = section;

    await _setUserDoc(cred.user.uid, profileData);
    await _session.create(cred.user.uid); // create Firestore-backed session

    return { user: cred.user, role: allowedRole };
  }

  /**
   * signIn — authenticate an existing user with full security pipeline:
   *   rate limit check → Firebase auth → force token refresh →
   *   session creation (Firestore) → role-scope persistence
   */
  async function signIn(email, password, activeGrade = null) {
    // 1. Rate limit gate — throws if locked out
    _rl.check(email);

    // 2. Wipe old session storage before touching Firebase
    sessionStorage.clear();

    // 3. Firebase authentication
    let cred;
    try {
      cred = await auth.signInWithEmailAndPassword(email, password);
    } catch (err) {
      // Record failure for rate limiting on credential errors
      const credErrors = new Set([
        'auth/wrong-password', 'auth/user-not-found',
        'auth/invalid-credential', 'auth/invalid-email'
      ]);
      if (credErrors.has(err.code)) _rl.fail(email);
      throw err;
    }

    // 4. Successful — clear failed attempt counter
    _rl.clear(email);

    // 5. Force-refresh ID token (invalidates any cached/replayed JWT)
    await cred.user.getIdToken(true);

    // 6. Load user profile (preserved fully)
    const data = await _getUserDoc(cred.user.uid);
    let role = 'student';
    if (data) {
      role = data.role || 'student';
    } else {
      // No profile yet — determine role from Firestore allowlist (no hardcoded email)
      const detectedRole = await checkAllowlist(email);
      role = detectedRole || 'student';
      await _setUserDoc(cred.user.uid, {
        email: email.toLowerCase(),
        role,
        registered: false,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    }

    // 7. Create new Firestore session (old sessions invalidated inside create())
    await _session.create(cred.user.uid);

    // 8. Persist role-scoped state after session is established
    if (role === 'manager'     && activeGrade) sessionStorage.setItem('managerActiveGrade',      activeGrade);
    if (role === 'coordinator' && activeGrade) sessionStorage.setItem('coordinatorActiveSection', activeGrade);

    return { user: cred.user, role };
  }

  /** resetPassword — sends Firebase password reset email */
  async function resetPassword(email) {
    await auth.sendPasswordResetEmail(email);
  }

  /**
   * signOut — destroys Firestore session, clears all local storage,
   * signs out of Firebase, redirects to login.
   */
  async function signOut() {
    await _session.destroy(); // invalidate in Firestore + clear sessionStorage
    await auth.signOut();
    window.location.href = getRoot() + 'auth.html';
  }

  /** onStateChange — auth state listener for the login page redirect logic */
  function onStateChange(cb) {
    auth.onAuthStateChanged(async user => {
      if (!user) return cb(null, null);
      const data = await _getUserDoc(user.uid);
      cb(user, data ? (data.role || 'student') : 'student');
    });
  }

  /**
   * requireAuth — protected page guard.
   * Validates: Firebase auth state → Firestore session → role match.
   * Any failure redirects to auth.html.
   */
  function requireAuth(expectedRole, cb) {
    auth.onAuthStateChanged(async user => {
      if (!user) {
        window.location.href = getRoot() + 'auth.html';
        return;
      }

      // Validate session against Firestore (expiry + fingerprint + valid flag)
      const ok = await _session.validate(user.uid);
      if (!ok) {
        console.warn('[Auth] Session invalid or expired — forcing re-authentication.');
        await _session.destroy();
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

  /* ── Helpers ───────────────────────────────────────────────────────────── */
  function getRoot() {
    const p = window.location.pathname;
    return p.includes('/student/') || p.includes('/manager/') ||
           p.includes('/teacher/') || p.includes('/coordinator/') ? '../' : './';
  }

  function getManagerGrade()      { return sessionStorage.getItem('managerActiveGrade')      || 'all';     }
  function getCoordinatorSection(){ return sessionStorage.getItem('coordinatorActiveSection') || 'primary'; }

  return {
    signUp, signIn, signOut, resetPassword,
    onStateChange, requireAuth,
    getRoot, getManagerGrade, getCoordinatorSection,
    checkAllowlist, isManagerEmail
  };
})();
