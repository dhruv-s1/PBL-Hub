/**
 * firestore.js — Firestore read/write helpers
 * All reads try the server first, then fall back to local cache if offline.
 *
 * GRADE SCOPING
 * =============
 * Settings and Tasks are now grade-scoped:
 *   - Grade-specific: config/settings_grade_{g}  and  tasks_grade_{g}/{docId}
 *   - "All grades" (manager-global):  config/settings_all  and  tasks_all/{docId}
 *
 * Pass grade = 'all' for cross-grade manager operations.
 * Students always pass their own grade string (e.g. '8').
 */

const FS = (() => {

  /** Resilient get: tries server, falls back to cache on network failure */
  async function _get(ref) {
    try {
      return await ref.get();
    } catch (err) {
      console.warn('Firestore server read failed, trying cache…', err.message);
      try {
        return await ref.get({ source: 'cache' });
      } catch (_) {
        console.warn('Cache fallback also failed for', ref.path || ref);
        return { exists: false, docs: [], data: () => null };
      }
    }
  }

  /** Resilient query get: returns snapshot or a stub with empty docs[] */
  async function _query(ref) {
    try {
      return await ref.get();
    } catch (err) {
      console.warn('Firestore query failed, trying cache…', err.message);
      try {
        return await ref.get({ source: 'cache' });
      } catch (_) {
        console.warn('Cache fallback failed for query.');
        return { docs: [] };
      }
    }
  }

  // ── Settings ──────────────────────────────────────────
  /**
   * @param {string} grade  'all' | '1' … '9'
   */
  function _settingsDocRef(grade) {
    const docId = grade === 'all' ? 'settings_all' : `settings_grade_${grade}`;
    return db.collection('config').doc(docId);
  }

  async function getSettings(grade) {
    const snap = await _get(_settingsDocRef(grade));
    if (snap.exists) return snap.data();

    // If grade-specific doc doesn't exist yet, fall back to the legacy 'settings' doc
    // so existing deployments aren't broken.
    const legacySnap = await _get(db.collection('config').doc('settings'));
    return legacySnap.exists ? legacySnap.data() : {};
  }

  async function saveSettings(grade, data) {
    await _settingsDocRef(grade).set(data, { merge: true });
  }

  // ── Tasks ─────────────────────────────────────────────
  /**
   * @param {string} grade  'all' | '1' … '9'
   */
  function _tasksCollection(grade) {
    const colId = grade === 'all' ? 'tasks_all' : `tasks_grade_${grade}`;
    return db.collection(colId);
  }

  async function getTasks(grade) {
    const snap = await _query(_tasksCollection(grade).orderBy('order', 'asc'));
    if (snap.docs.length > 0) {
      return snap.docs.map(d => ({ id: d.id, ...d.data() }));
    }
    // Only fall back to legacy 'tasks' collection if no grade-scoped doc
    // has EVER been written (i.e. the collection is genuinely empty, not
    // just empty because everything was deleted).
    // We detect this by checking if a sentinel marker doc exists.
    const sentinel = await _get(db.collection('config').doc(`tasks_initialized_${grade}`));
    if (sentinel.exists) {
      // Grade-scoped collection was explicitly initialised — do NOT fall back.
      return [];
    }
    // Fall back to legacy 'tasks' collection so existing data still works
    const legacy = await _query(db.collection('tasks').orderBy('order', 'asc'));
    return legacy.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  async function saveTask(grade, taskData) {
    const col = _tasksCollection(grade);
    // Write a sentinel so getTasks knows this grade-scoped collection
    // has been explicitly used and should not fall back to legacy.
    await db.collection('config').doc(`tasks_initialized_${grade}`).set({ initialized: true }, { merge: true });
    if (taskData.id) {
      const { id, ...rest } = taskData;
      await col.doc(id).set(rest, { merge: true });
      return id;
    } else {
      const ref = await col.add({
        ...taskData,
        createdAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      return ref.id;
    }
  }

  async function deleteTask(grade, taskId) {
    // Delete from grade-scoped collection
    await _tasksCollection(grade).doc(taskId).delete();
    // Also delete from legacy 'tasks' collection in case the task
    // originated there (before grade scoping was introduced).
    // This prevents the getTasks fallback from resurrecting it.
    try {
      await db.collection('tasks').doc(taskId).delete();
    } catch (_) { /* ignore — doc may not exist in legacy collection */ }
  }

  async function reorderTasks(grade, orderedIds) {
    const batch = db.batch();
    const col = _tasksCollection(grade);
    orderedIds.forEach((id, idx) => {
      batch.update(col.doc(id), { order: idx });
    });
    await batch.commit();
  }

  /**
   * Real-time listener for tasks of a given grade.
   * Calls cb(tasks[]) immediately and on every remote change.
   * Returns an unsubscribe function — call it when switching grades.
   */
  function onTasksChange(grade, cb) {
    return _tasksCollection(grade)
      .orderBy('order', 'asc')
      .onSnapshot(snap => {
        const tasks = snap.docs.map(d => ({ id: d.id, ...d.data() }));
        cb(tasks);
      }, err => console.warn('onTasksChange error:', err.message));
  }

  /**
   * Real-time listener for settings of a given grade.
   * Calls cb(settingsObj) immediately and on every remote change.
   * Returns an unsubscribe function.
   */
  function onSettingsChange(grade, cb) {
    return _settingsDocRef(grade)
      .onSnapshot(snap => {
        cb(snap.exists ? snap.data() : {});
      }, err => console.warn('onSettingsChange error:', err.message));
  }

  // ── User Profiles ─────────────────────────────────────
  async function getUserProfile(uid) {
    const snap = await _get(db.collection('users').doc(uid));
    return snap.exists ? { id: snap.id, ...snap.data() } : null;
  }

  async function updateUserProfile(uid, data) {
    await db.collection('users').doc(uid).set(data, { merge: true });
  }

  async function getAllStudents(grade) {
    let q = db.collection('users').where('role', '==', 'student');
    if (grade && grade !== 'all') {
      q = q.where('grade', '==', grade);
    }
    const snap = await _query(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  /** Get students scoped to a specific grade AND section (for teacher view) */
  async function getStudentsBySection(grade, section) {
    let q = db.collection('users')
              .where('role', '==', 'student')
              .where('grade', '==', grade)
              .where('section', '==', section);
    const snap = await _query(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  // ── Submissions ───────────────────────────────────────
  async function getSubmissions(uid) {
    const snap = await _query(db.collection('submissions').where('uid', '==', uid));
    const result = {};
    snap.docs.forEach(d => { result[d.data().taskId] = { id: d.id, ...d.data() }; });
    return result;
  }

  async function getAllSubmissions(grade) {
    let q = db.collection('submissions');
    if (grade && grade !== 'all') {
      q = q.where('grade', '==', grade);
    }
    const snap = await _query(q);
    return snap.docs.map(d => ({ id: d.id, ...d.data() }));
  }

  async function saveSubmission(uid, taskId, grade, data) {
    const docId = `${uid}_${taskId}`;
    await db.collection('submissions').doc(docId).set({
      uid, taskId,
      grade: grade || null,
      submittedAt: firebase.firestore.FieldValue.serverTimestamp(),
      ...data
    }, { merge: true });
    return docId;
  }

  // ── Allowlists ────────────────────────────────────────
  const _allowlistsRef = () => db.collection('config').doc('allowlists');

  /** Returns the allowlist doc as { manager:[], coordinator:[], teacher:[], student:[] } */
  async function getAllowlists() {
    const snap = await _get(_allowlistsRef());
    const defaults = { manager: [], coordinator: [], teacher: [], student: [] };
    return snap.exists ? { ...defaults, ...snap.data() } : defaults;
  }

  /** Add an email to a specific role's allowlist */
  async function addToAllowlist(role, email) {
    await _allowlistsRef().set({
      [role]: firebase.firestore.FieldValue.arrayUnion(email.trim().toLowerCase())
    }, { merge: true });
  }

  /** Remove an email from a specific role's allowlist */
  async function removeFromAllowlist(role, email) {
    await _allowlistsRef().set({
      [role]: firebase.firestore.FieldValue.arrayRemove(email.trim().toLowerCase())
    }, { merge: true });
  }

  /** Real-time listener for the allowlists doc */
  function onAllowlistsChange(cb) {
    const defaults = { manager: [], coordinator: [], teacher: [], student: [] };
    return _allowlistsRef().onSnapshot(
      snap => cb(snap.exists ? { ...defaults, ...snap.data() } : defaults),
      err => console.warn('onAllowlistsChange error:', err.message)
    );
  }

  return {
    getSettings, saveSettings, onSettingsChange,
    getTasks, saveTask, deleteTask, reorderTasks, onTasksChange,
    getUserProfile, updateUserProfile, getAllStudents, getStudentsBySection,
    getSubmissions, getAllSubmissions, saveSubmission,
    getAllowlists, addToAllowlist, removeFromAllowlist, onAllowlistsChange
  };
})();
