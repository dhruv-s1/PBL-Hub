/**
 * student.js — Student dashboard logic
 */

/* ── State ─────────────────────────────────────── */
let currentUser   = null;
let userProfile   = null;
let settings      = {};
let tasks         = [];
let submissions   = {};
let selectedFiles = [];
let activeTaskId  = null;
let driveReady    = false;
let gapiReady_    = false;
let gisReady_     = false;

/* ── Google API load callbacks ─────────────────── */
function gapiLoaded() { gapiReady_ = true;  tryInitDrive(); }
function gisLoaded()  { gisReady_  = true;  tryInitDrive(); }
async function tryInitDrive() {
  if (!gapiReady_ || !gisReady_) return;
  try {
    await Drive.init();
    driveReady = true;
    DriveQueue.init();   // ← patch Drive uploads with queueing + rate-limit retry
    console.log('[Drive] Ready ✓  [DriveQueue] Active ✓');
  } catch(e) {
    driveReady = false;
    console.error('[Drive] Init failed:', e);
    toast('⚠ Google Drive failed to load: ' + (e.message || e), 'error');
  }
}

// In case api.js / gsi scripts already fired onload before student.js parsed,
// the window stubs set these flags — pick them up now.
if (window._gapiLoaded) { gapiReady_ = true; }
if (window._gisLoaded)  { gisReady_  = true; }
tryInitDrive(); // no-op if neither is ready yet

/* ── Init ──────────────────────────────────────── */
Auth.requireAuth('student', async (user, role, profile) => {
  currentUser = user;
  userProfile = profile;

  // Navbar avatar/email
  const initials = (user.email || '?')[0].toUpperCase();
  document.getElementById('user-avatar').textContent = initials;
  document.getElementById('user-email-label').textContent = user.email;

  // Load settings, tasks, and submissions with error handling
  const studentGrade = (profile && profile.grade) || null;
  try {
    const [s, t, sub] = await Promise.all([
      FS.getSettings(studentGrade || 'all'),
      FS.getTasks(studentGrade || 'all'),
      FS.getSubmissions(user.uid)
    ]);
    settings = s;
    tasks = t;
    submissions = sub;
  } catch (loadErr) {
    console.error('Dashboard load error:', loadErr);
    toast('Failed to load dashboard data. Please try again later.', 'error');
    // Hide loading spinner
    const loadingEl = document.getElementById('loading-screen');
    if (loadingEl) loadingEl.style.display = 'none';
    return; // stop further rendering
  }

  // Refresh profile in case of stale data
  userProfile = await FS.getUserProfile(user.uid);

  if (!userProfile || !userProfile.registered) {
    renderRegistration();
  } else {
    renderTimeline();
  }
});

/* ── Registration Flow ─────────────────────────── */
function renderRegistration() {
  const step = (userProfile && userProfile.regStep === 2) ? 2 : 1;
  const main = document.getElementById('main-content');

  main.innerHTML = `
    <div style="max-width:560px;margin:0 auto;padding-top:16px">
      <!-- Step indicator -->
      <div class="step-indicator">
        <div class="step ${step >= 1 ? 'active' : ''}" id="si-1">
          <div class="step-num">1</div>
          <span>External Form</span>
        </div>
        <div class="step-line ${step >= 2 ? 'done' : ''}"></div>
        <div class="step ${step >= 2 ? 'active' : ''}" id="si-2">
          <div class="step-num">2</div>
          <span>Team Setup</span>
        </div>
      </div>

      ${step === 1 ? renderRegStep1() : renderRegStep2()}
    </div>`;

  // If on step 2 and grade is pre-filled, auto-populate sections dropdown
  if (step === 2) {
    const prefilledGrade = (userProfile && userProfile.grade) || '';
    if (prefilledGrade) {
      // Grade dropdown is disabled/pre-selected; trigger section population manually
      const gradeEl = document.getElementById('reg-grade');
      if (gradeEl) updateSections();
    }
  }
}

function renderRegStep1() {
  const url = settings.registrationFormUrl || '#';
  return `
    <div class="reg-hero">
      <div class="reg-icon">📋</div>
      <h2>Welcome to PBL!</h2>
      <p style="margin-top:8px">Before you begin, you need to complete the registration form.<br>
      Click below to open it in a new tab, then come back here.</p>
      <div style="display:flex;gap:12px;justify-content:center;margin-top:20px;flex-wrap:wrap">
        <a href="${url}" target="_blank" class="btn btn-primary btn-lg" id="ext-form-link">
          Open Registration Form ↗
        </a>
        <button class="btn btn-secondary btn-lg" onclick="advanceToStep2()">
          I've completed the form →
        </button>
      </div>
    </div>
    ${url === '#' ? '<p style="text-align:center;color:var(--amber);font-size:.83rem;margin-top:12px">⚠️ Registration form link not set yet. Contact your manager.</p>' : ''}`;
}

function renderRegStep2() {
  const gradeSections = settings.gradeSections || {};
  const grades = Object.keys(gradeSections).sort((a,b) => Number(a)-Number(b));
  if (!grades.length) {
    for (let g = 1; g <= 9; g++) grades.push(String(g));
  }

  // Pre-fill grade from profile (set during signup)
  const prefilledGrade = (userProfile && userProfile.grade) || '';

  return `
    <div class="card" style="margin-top:0">
      <h3 style="margin-bottom:4px">Set Up Your Team</h3>
      <p style="font-size:.85rem;margin-bottom:20px">This creates your team folder in Google Drive.</p>
      <div class="flex flex-col gap-md">
        <div class="form-row">
          <div class="form-group">
            <label class="form-label" for="reg-grade">Grade</label>
            <select class="form-select" id="reg-grade" onchange="updateSections()" ${prefilledGrade ? 'disabled' : ''}>
              <option value="">Select grade…</option>
              ${grades.map(g => `<option value="${g}" ${prefilledGrade === g ? 'selected' : ''}>Grade ${g}</option>`).join('')}
            </select>
            ${prefilledGrade ? `<span class="form-hint">Grade locked to <strong>Grade ${prefilledGrade}</strong> (set during sign-up).</span>` : ''}
          </div>
          <div class="form-group">
            <label class="form-label" for="reg-section">Section</label>
            <select class="form-select" id="reg-section">
              <option value="">Select grade first…</option>
            </select>
          </div>
        </div>
        <div class="form-group">
          <label class="form-label" for="reg-team">Team Name</label>
          <input class="form-input" type="text" id="reg-team" placeholder="e.g. Phoenix Team" maxlength="50"/>
          <span class="form-hint">This will be your folder name in Google Drive.</span>
        </div>
        <div id="reg-error" class="form-error hidden"></div>
        <div style="padding:10px 14px;background:var(--accent-glow);border:1px solid var(--accent);border-radius:var(--r-md);font-size:.83rem;color:var(--accent)">
          📁 You'll be asked to authorize Google Drive access to create your team folder.
        </div>
        <button class="btn btn-primary btn-full btn-lg" id="reg-submit-btn" onclick="submitRegistration()">
          <span id="reg-btn-label">Create Team &amp; Continue</span>
          <span class="spinner hidden" id="reg-spinner"></span>
        </button>
      </div>
    </div>`;
}

function updateSections() {
  const grade = document.getElementById('reg-grade').value;
  const secSel = document.getElementById('reg-section');
  const gradeSections = settings.gradeSections || {};
  const sections = gradeSections[grade] || ['A','B','C','D','E','F','G','H','I','J'];
  secSel.innerHTML = `<option value="">Select section…</option>` +
    sections.map(s => `<option value="${s}">Section ${s}</option>`).join('');

  // Auto-populate sections if grade was pre-filled from profile
  const prefilledGrade = (userProfile && userProfile.grade) || '';
  if (prefilledGrade && grade === prefilledGrade) {
    // Trigger immediately so sections are populated on render
    secSel.dispatchEvent(new Event('change'));
  }
}

async function advanceToStep2() {
  await FS.updateUserProfile(currentUser.uid, { regStep: 2 });
  userProfile = { ...(userProfile || {}), regStep: 2 };
  renderRegistration();
}

async function submitRegistration() {
  // Grade may be from a disabled select (pre-filled at signup); fall back to profile
  const grade   = document.getElementById('reg-grade').value
                  || (userProfile && userProfile.grade)
                  || '';
  const section = document.getElementById('reg-section').value;
  const team    = document.getElementById('reg-team').value.trim();

  const errEl = document.getElementById('reg-error');
  errEl.classList.add('hidden');

  if (!grade || !section || !team) {
    errEl.textContent = 'Please fill in all fields.';
    errEl.classList.remove('hidden');
    return;
  }

  setRegLoading(true);
  try {
    if (!driveReady) throw new Error('Google Drive not ready. Reload the page and try again.');

    const pblRootId = settings.pblDriveFolderId;
    if (!pblRootId) throw new Error('Drive root folder not configured. Contact your manager.');

    const { teamFolderId } = await Drive.buildTeamFolder(grade, section, team, pblRootId);

    await FS.updateUserProfile(currentUser.uid, {
      grade, section, teamName: team,
      driveFolderId: teamFolderId,
      registered: true,
      regStep: 2
    });

    toast('Team folder created! Welcome to your dashboard.', 'success');
    userProfile = { ...(userProfile||{}), grade, section, teamName: team, driveFolderId: teamFolderId, registered: true };
    setTimeout(renderTimeline, 800);
  } catch (err) {
    console.error('[Registration] Full error:', err);
    const msg = err?.message || err?.result?.error?.message || JSON.stringify(err) || 'Unknown error';
    errEl.textContent = 'Registration failed: ' + msg;
    errEl.classList.remove('hidden');
    setRegLoading(false);
  }
}

function setRegLoading(on) {
  const btn  = document.getElementById('reg-submit-btn');
  const lbl  = document.getElementById('reg-btn-label');
  const spin = document.getElementById('reg-spinner');
  btn.disabled = on;
  lbl.textContent = on ? 'Setting up…' : 'Create Team & Continue';
  spin.classList.toggle('hidden', !on);
}

/* ── Timeline Dashboard ─────────────────────────── */
function renderTimeline() {
  const main = document.getElementById('main-content');

  // Find the active task index (first not submitted)
  const sortedTasks = [...tasks].sort((a,b) => a.order - b.order);
  let activeIdx = sortedTasks.findIndex(t => !submissions[t.id]);
  if (activeIdx === -1) activeIdx = sortedTasks.length; // all done

  const teamInfo = userProfile
    ? `Grade ${userProfile.grade} · Section ${userProfile.section} · <strong>${userProfile.teamName}</strong>`
    : '';

  const driveLink = userProfile && userProfile.driveFolderId
    ? `<a href="${Drive.getFolderUrl(userProfile.driveFolderId)}" target="_blank" class="btn btn-ghost btn-sm" style="font-size:.78rem">📁 Open Drive Folder</a>`
    : '';

  main.innerHTML = `
    <div style="display:flex;align-items:flex-start;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:28px">
      <div>
        <h1 style="margin-bottom:4px">Project Timeline</h1>
        <p style="font-size:.875rem">${teamInfo}</p>
      </div>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap">
        ${driveLink}
        <div style="padding:6px 14px;background:var(--bg-3);border:1px solid var(--border);border-radius:var(--r-full);font-size:.8rem;color:var(--text-2)">
          ${activeIdx === sortedTasks.length
            ? '<span style="color:var(--green)">✓ All tasks submitted</span>'
            : `${activeIdx} / ${sortedTasks.length} completed`}
        </div>
      </div>
    </div>

    ${sortedTasks.length === 0
      ? `<div class="empty-state"><p>No tasks have been assigned yet.<br>Check back soon!</p></div>`
      : `<div class="timeline" id="timeline-root">${sortedTasks.map((t, i) => renderTaskCard(t, i, activeIdx)).join('')}</div>`
    }`;
}

function renderTaskCard(task, idx, activeIdx) {
  const sub = submissions[task.id];
  const status = sub ? 'done' : idx < activeIdx ? 'done' : idx === activeIdx ? 'active' : 'locked';
  const deadline = task.deadline ? new Date(task.deadline.seconds ? task.deadline.seconds*1000 : task.deadline) : null;
  const isOverdue = deadline && deadline < new Date() && status !== 'done';
  const deadlineStr = deadline
    ? deadline.toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' })
    : 'No deadline';

  const badgeMap = {
    done:   '<span class="badge badge-green">Submitted</span>',
    active: '<span class="badge badge-accent">Active</span>',
    locked: '<span class="badge badge-gray">Locked</span>'
  };

  const submitBtn = status === 'active'
    ? `<div class="tl-actions"><button class="btn btn-primary btn-sm" onclick="openSubmitModal('${task.id}','${escHtml(task.title)}')">Submit Response →</button></div>`
    : status === 'done' && sub
      ? `<div class="tl-actions" style="justify-content:flex-start;gap:8px">
           <span style="font-size:.78rem;color:var(--green)">✓ Submitted ${formatDate(sub.submittedAt)}</span>
           ${sub.driveFileIds && sub.driveFileIds.length ? `<a href="${Drive.getFolderUrl(userProfile.driveFolderId)}" target="_blank" class="btn btn-ghost btn-sm">View in Drive ↗</a>` : ''}
         </div>`
      : '';

  return `
    <div class="tl-item">
      <div class="tl-dot ${status}"></div>
      <div class="card tl-card ${status}" style="position:relative">
        <div class="tl-card-header">
          <div>
            <div style="font-size:.72rem;color:var(--text-2);margin-bottom:4px;text-transform:uppercase;letter-spacing:.05em;font-weight:600">Task ${idx+1}</div>
            <div class="tl-card-title">${escHtml(task.title)}</div>
          </div>
          ${badgeMap[status]}
        </div>
        ${task.description ? `<div class="tl-card-desc">${escHtml(task.description)}</div>` : ''}
        ${task.attachmentName ? `
        <div style="margin:8px 0">
          <a href="${escHtml(task.attachmentUrl || '#')}" target="_blank"
             class="btn btn-ghost btn-sm"
             style="font-size:.78rem;display:inline-flex;align-items:center;gap:5px;border-color:var(--accent);color:var(--accent)">
            📎 ${escHtml(task.attachmentName)} ↗
          </a>
        </div>` : ''}
        <div class="tl-deadline ${isOverdue ? 'overdue' : ''}">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg>
          ${isOverdue ? '⚠ Overdue — ' : ''}${deadlineStr}
        </div>
        ${submitBtn}
        ${status === 'locked' ? '<div style="position:absolute;inset:0;cursor:not-allowed;border-radius:var(--r-lg)"></div>' : ''}
      </div>
    </div>`;
}

/* ── Submit Modal ────────────────────────────────── */
function openSubmitModal(taskId, taskTitle) {
  activeTaskId = taskId;
  selectedFiles = [];
  document.getElementById('submit-modal-title').textContent = `Submit: ${taskTitle}`;
  document.getElementById('submit-text').value = '';
  document.getElementById('file-list').innerHTML = '';
  document.getElementById('submit-drive-notice').classList.toggle('hidden', !userProfile.driveFolderId);
  document.getElementById('submit-modal').classList.remove('hidden');
}

function closeSubmitModal() {
  document.getElementById('submit-modal').classList.add('hidden');
  activeTaskId = null;
  selectedFiles = [];
}

function handleFileSelect(e) {
  const files = Array.from(e.target.files);
  selectedFiles = [...selectedFiles, ...files];
  renderFileList();
}

function renderFileList() {
  const list = document.getElementById('file-list');
  list.innerHTML = selectedFiles.map((f, i) => `
    <div class="file-item">
      <span>${escHtml(f.name)} <span style="color:var(--text-3)">(${formatBytes(f.size)})</span></span>
      <button class="btn btn-ghost btn-icon" onclick="removeFile(${i})" title="Remove">✕</button>
    </div>`).join('');
}

function removeFile(idx) {
  selectedFiles.splice(idx, 1);
  renderFileList();
}

async function doSubmitTask() {
  const text = document.getElementById('submit-text').value.trim();
  if (!text && selectedFiles.length === 0) {
    toast('Please add a text response or attach files.', 'error');
    return;
  }

  setSubmitLoading(true);
  try {
    const folderId = userProfile.driveFolderId;
    if (!folderId) throw new Error('Team folder not found. Contact your manager.');
    if (!driveReady) throw new Error('Google Drive not ready. Reload and try again.');

    const task = tasks.find(t => t.id === activeTaskId);
    const taskTitle = task ? task.title : activeTaskId;
    const driveFileIds = [];

    // Upload text as .txt
    if (text) {
      const filename = `${sanitize(taskTitle)}_response.txt`;
      const result = await Drive.uploadTextFile(filename, text, folderId);
      driveFileIds.push(result.id);
    }

    // Upload attached files
    for (const file of selectedFiles) {
      const result = await Drive.uploadFile(file, folderId);
      driveFileIds.push(result.id);
    }

    // Save submission to Firestore
    await FS.saveSubmission(currentUser.uid, activeTaskId, userProfile.grade || null, {
      textContent: text,
      driveFileIds,
      fileNames: selectedFiles.map(f => f.name)
    });

    submissions[activeTaskId] = {
      taskId: activeTaskId, uid: currentUser.uid,
      textContent: text, driveFileIds,
      submittedAt: { seconds: Date.now()/1000 }
    };

    closeSubmitModal();
    toast('Task submitted successfully!', 'success');
    renderTimeline();
  } catch (err) {
    toast(err.message || 'Submission failed.', 'error');
    setSubmitLoading(false);
  }
}

function setSubmitLoading(on) {
  const btn  = document.getElementById('submit-task-btn');
  const lbl  = document.getElementById('submit-btn-label');
  const spin = document.getElementById('submit-spinner');
  btn.disabled = on;
  lbl.textContent = on ? 'Uploading…' : 'Submit Task';
  spin.classList.toggle('hidden', !on);
}

/* ── Drag-over on file drop ─────────────────────── */
window.addEventListener('DOMContentLoaded', () => {
  const zone = document.getElementById('file-drop-zone');
  if (!zone) return;
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.classList.add('drag-over'); });
  zone.addEventListener('dragleave', () => zone.classList.remove('drag-over'));
  zone.addEventListener('drop', e => {
    e.preventDefault();
    zone.classList.remove('drag-over');
    selectedFiles = [...selectedFiles, ...Array.from(e.dataTransfer.files)];
    renderFileList();
  });
});

/* ── Utilities ───────────────────────────────────── */
function toast(msg, type='info') {
  const wrap = document.getElementById('toast-wrap');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function escHtml(str) {
  return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function formatDate(ts) {
  if (!ts) return '';
  const d = ts.seconds ? new Date(ts.seconds*1000) : new Date(ts);
  return d.toLocaleDateString('en-GB', { day:'numeric', month:'short' });
}

function formatBytes(bytes) {
  if (bytes < 1024) return bytes + ' B';
  if (bytes < 1048576) return (bytes/1024).toFixed(1) + ' KB';
  return (bytes/1048576).toFixed(1) + ' MB';
}

function sanitize(str) {
  return str.replace(/[^a-z0-9_\-]/gi, '_').substring(0, 40);
}
