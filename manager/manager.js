/**
 * manager.js — Manager dashboard logic
 */

const ALL_SECTIONS = ['A','B','C','D','E','F','G','H','I','J'];
const ALL_GRADES   = ['1','2','3','4','5','6','7','8','9'];

let mgTasks       = [];
let mgSettings    = {};
let mgStudents    = [];
let mgSubmissions = [];
let mgAllowlists  = { manager: [], coordinator: [], teacher: [], student: [] };
let deleteTaskId  = null;
let activeTab     = 'tasks';
let _unsubTasks    = null;
let _unsubSettings = null;
let _unsubAllowlists = null;

// The grade scope chosen at login ('all' or '1'–'9')
let ACTIVE_GRADE  = 'all';

/* ── Init ──────────────────────────────────────── */
Auth.requireAuth('manager', async (user) => {
  ACTIVE_GRADE = Auth.getManagerGrade();

  document.getElementById('user-avatar').textContent = (user.email||'M')[0].toUpperCase();
  document.getElementById('user-email-label').textContent = user.email;

  renderGradeBadge();
  subscribeToGrade();
  loadStudentsTab();
});

/* ── Grade badge in navbar ─────────────────────── */
function renderGradeBadge() {
  const el = document.getElementById('grade-scope-badge');
  if (!el) return;
  if (ACTIVE_GRADE === 'all') {
    el.textContent = '🌐 All Grades';
    el.title = 'Changes apply to all grades globally';
  } else {
    el.textContent = `📚 Grade ${ACTIVE_GRADE}`;
    el.title = `Changes apply only to Grade ${ACTIVE_GRADE}`;
  }
}

/* ── Real-time Firestore subscriptions ─────────── */
function subscribeToGrade() {
  if (_unsubTasks)      { _unsubTasks();      _unsubTasks      = null; }
  if (_unsubSettings)   { _unsubSettings();   _unsubSettings   = null; }
  if (_unsubAllowlists) { _unsubAllowlists(); _unsubAllowlists = null; }

  _unsubTasks = FS.onTasksChange(ACTIVE_GRADE, (tasks) => {
    mgTasks = tasks;
    renderTasksList();
    if (activeTab === 'students') loadStudentsTab();
  });

  _unsubSettings = FS.onSettingsChange(ACTIVE_GRADE, (settings) => {
    mgSettings = settings;
    renderSettingsForm();
  });

  _unsubAllowlists = FS.onAllowlistsChange((lists) => {
    mgAllowlists = lists;
    if (activeTab === 'access') renderAccessTab();
  });
}

/* ── Tab Switching ─────────────────────────────── */
function switchTab(tab) {
  activeTab = tab;
  ['tasks','settings','students','access'].forEach(t => {
    document.getElementById(`tab-${t}`).classList.toggle('active', t === tab);
    document.getElementById(`tab-${t}-btn`).classList.toggle('active', t === tab);
  });
  if (tab === 'students') loadStudentsTab();
  if (tab === 'access')   renderAccessTab();
}

/* ── Tasks Tab ─────────────────────────────────── */
function renderTasksList() {
  const container = document.getElementById('tasks-list');
  const sorted = [...mgTasks].sort((a,b) => a.order - b.order);

  if (sorted.length === 0) {
    container.innerHTML = `<div class="empty-state">
      <p>No tasks yet for <strong>${ACTIVE_GRADE === 'all' ? 'All Grades' : 'Grade ' + ACTIVE_GRADE}</strong>. Click <strong>+ Add Task</strong> to create the first one.</p>
    </div>`;
    return;
  }

  container.innerHTML = sorted.map((t, i) => {
    const deadline = t.deadline ? formatDeadline(t.deadline) : 'No deadline';
    return `
      <div class="task-row" id="task-row-${t.id}">
        <div style="color:var(--text-3);font-size:.75rem;font-weight:700;min-width:24px;padding-top:2px">#${i+1}</div>
        <div class="task-row-body">
          <div class="task-row-title">${escHtml(t.title)}</div>
          ${t.description ? `<div style="font-size:.82rem;color:var(--text-2);margin-top:2px;margin-bottom:4px">${escHtml(t.description.substring(0,120))}${t.description.length>120?'…':''}</div>` : ''}
          <div class="task-row-meta">
            <span>📅 ${deadline}</span>
            <span>Order: ${t.order ?? i}</span>
          </div>
        </div>
        <div class="task-row-actions">
          <button class="btn btn-ghost btn-sm btn-icon" title="Edit" onclick="openTaskModal('${t.id}')">✏️</button>
          <button class="btn btn-danger btn-sm btn-icon" title="Delete" onclick="openDeleteModal('${t.id}','${escHtml(t.title)}')">🗑</button>
        </div>
      </div>`;
  }).join('');
}

function openTaskModal(taskId) {
  const isEdit = !!taskId;
  document.getElementById('task-modal-title').textContent = isEdit ? 'Edit Task' : 'Add Task';
  document.getElementById('task-modal-id').value = taskId || '';
  document.getElementById('task-modal-error').classList.add('hidden');

  if (isEdit) {
    const t = mgTasks.find(t => t.id === taskId);
    if (!t) return;
    document.getElementById('task-title').value          = t.title || '';
    document.getElementById('task-desc').value           = t.description || '';
    document.getElementById('task-order').value          = t.order ?? '';
    document.getElementById('task-attachment-url').value  = t.attachmentUrl  || '';
    document.getElementById('task-attachment-name').value = t.attachmentName || '';
    if (t.deadline) {
      const d = t.deadline.seconds ? new Date(t.deadline.seconds*1000) : new Date(t.deadline);
      document.getElementById('task-deadline').value = d.toISOString().split('T')[0];
    } else {
      document.getElementById('task-deadline').value = '';
    }
  } else {
    document.getElementById('task-title').value          = '';
    document.getElementById('task-desc').value           = '';
    document.getElementById('task-deadline').value       = '';
    document.getElementById('task-order').value          = mgTasks.length;
    document.getElementById('task-attachment-url').value  = '';
    document.getElementById('task-attachment-name').value = '';
  }
  document.getElementById('task-modal').classList.remove('hidden');
}

function closeTaskModal() {
  document.getElementById('task-modal').classList.add('hidden');
}

async function saveTask() {
  const id    = document.getElementById('task-modal-id').value;
  const title = document.getElementById('task-title').value.trim();
  const desc  = document.getElementById('task-desc').value.trim();
  const dl    = document.getElementById('task-deadline').value;
  const order = parseInt(document.getElementById('task-order').value) || 0;
  const attachmentUrl  = document.getElementById('task-attachment-url').value.trim();
  const attachmentName = document.getElementById('task-attachment-name').value.trim()
                         || (attachmentUrl ? attachmentUrl : null);
  const errEl = document.getElementById('task-modal-error');
  errEl.classList.add('hidden');

  if (!title) { errEl.textContent = 'Task title is required.'; errEl.classList.remove('hidden'); return; }

  setSaveLoading(true);
  try {
    const data = {
      title, description: desc, order,
      deadline: dl ? firebase.firestore.Timestamp.fromDate(new Date(dl)) : null,
      attachmentUrl:  attachmentUrl  || null,
      attachmentName: attachmentName || null
    };
    if (id) data.id = id;

    await FS.saveTask(ACTIVE_GRADE, data);
    // onSnapshot fires automatically — no need to patch mgTasks or re-render here
    closeTaskModal();
    toast(id ? 'Task updated.' : 'Task created.', 'success');
  } catch(err) {
    errEl.textContent = err.message || 'Failed to save task.';
    errEl.classList.remove('hidden');
  }
  setSaveLoading(false);
}

function setSaveLoading(on) {
  document.getElementById('task-modal').querySelector('.btn-primary').disabled = on;
  document.getElementById('save-task-label').textContent = on ? 'Saving…' : 'Save Task';
  document.getElementById('save-task-spinner').classList.toggle('hidden', !on);
}

function openDeleteModal(taskId, taskTitle) {
  deleteTaskId = taskId;
  document.getElementById('delete-task-name').textContent = `"${taskTitle}"`;
  document.getElementById('delete-modal').classList.remove('hidden');
}

function closeDeleteModal() {
  document.getElementById('delete-modal').classList.add('hidden');
  deleteTaskId = null;
}

async function confirmDeleteTask() {
  if (!deleteTaskId) return;
  const btn = document.getElementById('confirm-delete-btn');
  btn.disabled = true; btn.textContent = 'Deleting…';
  try {
    await FS.deleteTask(ACTIVE_GRADE, deleteTaskId);
    // onSnapshot handles mgTasks update and re-render automatically
    closeDeleteModal();
    toast('Task deleted.', 'info');
  } catch(err) {
    toast('Failed to delete task.', 'error');
  }
  btn.disabled = false; btn.textContent = 'Delete';
}

/* ── Settings Tab ──────────────────────────────── */
function renderSettingsForm() {
  document.getElementById('reg-url').value        = mgSettings.registrationFormUrl || '';
  document.getElementById('drive-folder-id').value = mgSettings.pblDriveFolderId   || '';

  // Show grade-scope label inside the settings panel
  const scopeEl = document.getElementById('settings-scope-label');
  if (scopeEl) {
    scopeEl.textContent = ACTIVE_GRADE === 'all'
      ? 'Editing global settings — applies to ALL grades unless overridden per grade.'
      : `Editing settings for Grade ${ACTIVE_GRADE} only.`;
  }

  renderGradeSectionsConfig();
}

function renderGradeSectionsConfig() {
  const gradeSections = mgSettings.gradeSections || {};
  const container = document.getElementById('grade-sections-config');

  // When scoped to a specific grade, only show that grade's row
  const gradesToShow = ACTIVE_GRADE === 'all' ? ALL_GRADES : [ACTIVE_GRADE];

  container.innerHTML = gradesToShow.map(g => {
    const enabled = gradeSections[g] ? [...gradeSections[g]] : [...ALL_SECTIONS];
    // Custom sections = anything not in the default A–J list
    const customSections = enabled.filter(s => !ALL_SECTIONS.includes(s));

    return `
      <div class="grade-section-row">
        <div style="font-size:.82rem;font-weight:600;color:var(--text-1);margin-bottom:8px">Grade ${g}</div>

        <!-- Standard A–J chips -->
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px" id="chips-${g}">
          ${ALL_SECTIONS.map(s => `
            <span class="section-chip ${enabled.includes(s) ? 'selected' : ''}"
              onclick="toggleSection('${g}','${s}',this)">${s}</span>`).join('')}
        </div>

        <!-- Custom sections (beyond J) -->
        ${customSections.length > 0 ? `
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px" id="custom-chips-${g}">
          ${customSections.map(s => `
            <span class="section-chip selected" style="display:inline-flex;align-items:center;gap:4px">
              ${escHtml(s)}
              <button onclick="removeCustomSection('${g}','${escHtml(s)}')"
                style="background:none;border:none;cursor:pointer;color:inherit;font-size:.8rem;line-height:1;padding:0 2px"
                title="Remove section ${escHtml(s)}">✕</button>
            </span>`).join('')}
        </div>` : ''}

        <!-- Add custom section input -->
        <div style="display:flex;gap:6px;align-items:center;margin-top:4px">
          <input class="form-input" type="text" id="custom-input-${g}"
            placeholder="Add section beyond J (e.g. K, L, SP1…)"
            maxlength="10"
            style="max-width:240px;font-size:.82rem;padding:7px 10px"
            onkeydown="if(event.key==='Enter'){event.preventDefault();addCustomSection('${g}')}"/>
          <button class="btn btn-secondary btn-sm" onclick="addCustomSection('${g}')">+ Add</button>
        </div>
      </div>`;
  }).join('');
}

function toggleSection(grade, section, el) {
  el.classList.toggle('selected');
  const gradeSections = mgSettings.gradeSections || {};
  if (!gradeSections[grade]) gradeSections[grade] = [...ALL_SECTIONS];
  if (el.classList.contains('selected')) {
    if (!gradeSections[grade].includes(section)) gradeSections[grade].push(section);
  } else {
    gradeSections[grade] = gradeSections[grade].filter(s => s !== section);
  }
  mgSettings.gradeSections = gradeSections;
}

function addCustomSection(grade) {
  const input = document.getElementById(`custom-input-${grade}`);
  if (!input) return;
  const val = input.value.trim().toUpperCase();
  if (!val) { input.focus(); return; }

  const gradeSections = mgSettings.gradeSections || {};
  if (!gradeSections[grade]) gradeSections[grade] = [...ALL_SECTIONS];

  if (gradeSections[grade].includes(val)) {
    input.value = '';
    toast(`Section ${val} is already added for Grade ${grade}.`, 'info');
    return;
  }

  gradeSections[grade].push(val);
  mgSettings.gradeSections = gradeSections;
  input.value = '';
  renderGradeSectionsConfig(); // re-render to show new chip
}

function removeCustomSection(grade, section) {
  const gradeSections = mgSettings.gradeSections || {};
  if (!gradeSections[grade]) return;
  gradeSections[grade] = gradeSections[grade].filter(s => s !== section);
  mgSettings.gradeSections = gradeSections;
  renderGradeSectionsConfig();
}


async function saveAllSettings() {
  const btn = document.querySelector('#tab-settings .btn-primary');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const data = {
      registrationFormUrl: document.getElementById('reg-url').value.trim(),
      pblDriveFolderId:    document.getElementById('drive-folder-id').value.trim(),
      gradeSections:       mgSettings.gradeSections || {}
    };
    await FS.saveSettings(ACTIVE_GRADE, data);
    // onSettingsChange fires automatically — mgSettings updated by listener
    toast(`Settings saved for ${ACTIVE_GRADE === 'all' ? 'All Grades' : 'Grade ' + ACTIVE_GRADE}.`, 'success');
  } catch(err) {
    toast('Failed to save settings: ' + err.message, 'error');
  }
  btn.disabled = false; btn.textContent = 'Save All Changes';
}

/* ── Students Tab ──────────────────────────────── */
async function loadStudentsTab() {
  document.getElementById('students-container').innerHTML =
    `<div class="loading-center"><div class="spinner"></div><span>Loading students…</span></div>`;
  try {
    [mgStudents, mgSubmissions] = await Promise.all([
      FS.getAllStudents(ACTIVE_GRADE),
      FS.getAllSubmissions(ACTIVE_GRADE)
      // mgTasks already kept live by onTasksChange listener — no need to re-fetch
    ]);
    renderStudentsTable();
  } catch(err) {
    document.getElementById('students-container').innerHTML =
      `<div class="empty-state"><p style="color:var(--red)">Failed to load students: ${err.message}</p></div>`;
  }
}

function renderStudentsTable() {
  const container = document.getElementById('students-container');
  const sorted = [...mgTasks].sort((a,b) => a.order - b.order);

  if (mgStudents.length === 0) {
    container.innerHTML = `<div class="empty-state"><p>No students registered yet${ACTIVE_GRADE !== 'all' ? ` for Grade ${ACTIVE_GRADE}` : ''}.</p></div>`;
    return;
  }

  // Build submission map: uid_taskId => submission
  const subMap = {};
  mgSubmissions.forEach(s => { subMap[`${s.uid}_${s.taskId}`] = s; });

  container.innerHTML = `
    <div class="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Email</th>
            <th>Grade</th>
            <th>Section</th>
            <th>Team</th>
            ${sorted.map(t => `<th title="${escHtml(t.title)}">${escHtml(t.title.substring(0,12))}${t.title.length>12?'…':''}</th>`).join('')}
            <th>Drive</th>
          </tr>
        </thead>
        <tbody>
          ${mgStudents.map(s => {
            const submitted = sorted.filter(t => subMap[`${s.id}_${t.id}`]).length;
            return `<tr>
              <td>${escHtml(s.email || '—')}</td>
              <td>${s.grade ? `Grade ${s.grade}` : '—'}</td>
              <td>${s.section ? `Section ${s.section}` : '—'}</td>
              <td><strong>${escHtml(s.teamName || '—')}</strong></td>
              ${sorted.map(t => {
                const sub = subMap[`${s.id}_${t.id}`];
                return `<td>${sub
                  ? `<span class="badge badge-green" style="font-size:.65rem">✓</span>`
                  : s.registered
                    ? `<span class="badge badge-gray" style="font-size:.65rem">—</span>`
                    : `<span style="color:var(--text-3);font-size:.75rem">N/R</span>`}</td>`;
              }).join('')}
              <td>${s.driveFolderId
                ? `<a href="https://drive.google.com/drive/folders/${s.driveFolderId}" target="_blank" class="btn btn-ghost btn-sm" style="font-size:.72rem;padding:3px 8px">📁 Open</a>`
                : '—'}</td>
            </tr>`;
          }).join('')}
        </tbody>
      </table>
    </div>
    <p style="margin-top:12px;font-size:.78rem;color:var(--text-2)">
      ${mgStudents.length} student team${mgStudents.length!==1?'s':''} registered${ACTIVE_GRADE !== 'all' ? ` in Grade ${ACTIVE_GRADE}` : ''} · N/R = not yet registered
    </p>`;
}

/* ── Access Control Tab ──────────────────────────── */
const ROLE_META = {
  manager:     { label: 'Manager',             icon: '⚡', color: 'var(--accent)',  hint: 'Full access to all grades and settings.' },
  coordinator: { label: 'Section Coordinator', icon: '📋', color: '#a855f7',       hint: 'Manages a specific grade section.' },
  teacher:     { label: 'Teacher',             icon: '🎓', color: '#10b981',       hint: 'Views students in their assigned grade & section.' },
  student:     { label: 'Student',             icon: '👤', color: 'var(--text-2)', hint: 'Access to project timeline and submissions.' },
};

function renderAccessTab() {
  const container = document.getElementById('access-lists');
  container.innerHTML = Object.entries(ROLE_META).map(([role, meta]) => {
    const emails = mgAllowlists[role] || [];
    return `
      <div class="card">
        <div style="display:flex;align-items:center;gap:10px;margin-bottom:4px">
          <span style="font-size:1.2rem">${meta.icon}</span>
          <h3 style="margin:0;color:${meta.color}">${meta.label}</h3>
          <span style="margin-left:auto;font-size:.75rem;padding:2px 10px;background:var(--bg-4);border:1px solid var(--border);border-radius:var(--r-full);color:var(--text-2)">${emails.length} email${emails.length !== 1 ? 's' : ''}</span>
        </div>
        <p style="font-size:.8rem;color:var(--text-2);margin-bottom:16px">${meta.hint}</p>
        <div style="display:flex;gap:8px;margin-bottom:12px">
          <input class="form-input" type="email"
            id="access-input-${role}"
            placeholder="Add email address…"
            style="flex:1"
            onkeydown="if(event.key==='Enter'){event.preventDefault();addAllowlistEmail('${role}')}"/>
          <button class="btn btn-primary btn-sm" onclick="addAllowlistEmail('${role}')" id="access-add-btn-${role}">+ Add</button>
        </div>
        <div id="access-emails-${role}">
          ${emails.length === 0
            ? `<p style="font-size:.82rem;color:var(--text-3);font-style:italic">No emails yet — add one above.</p>`
            : emails.map(email => `
              <div class="file-item" style="justify-content:space-between">
                <span style="font-size:.85rem;font-family:monospace">${escHtml(email)}</span>
                <button class="btn btn-ghost btn-icon btn-sm" title="Remove"
                  onclick="removeAllowlistEmail('${role}','${escHtml(email)}')"
                  style="color:var(--red)">✕</button>
              </div>`).join('')
          }
        </div>
      </div>`;
  }).join('');
}

async function addAllowlistEmail(role) {
  const input = document.getElementById(`access-input-${role}`);
  const btn   = document.getElementById(`access-add-btn-${role}`);
  const email = (input.value || '').trim().toLowerCase();
  if (!email || !email.includes('@')) {
    toast('Please enter a valid email address.', 'error');
    return;
  }
  const allEmails = Object.values(mgAllowlists).flat();
  if (allEmails.includes(email)) {
    toast(`${email} is already in an allowlist.`, 'error');
    return;
  }
  btn.disabled = true; btn.textContent = 'Adding…';
  try {
    await FS.addToAllowlist(role, email);
    input.value = '';
    toast(`Added ${email} to ${ROLE_META[role].label} list.`, 'success');
  } catch(err) {
    toast('Failed to add: ' + err.message, 'error');
  }
  btn.disabled = false; btn.textContent = '+ Add';
}

async function removeAllowlistEmail(role, email) {
  try {
    await FS.removeFromAllowlist(role, email);
    toast(`Removed ${email}.`, 'info');
  } catch(err) {
    toast('Failed to remove: ' + err.message, 'error');
  }
}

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

function formatDeadline(ts) {
  if (!ts) return 'No deadline';
  const d = ts.seconds ? new Date(ts.seconds*1000) : new Date(ts);
  return d.toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' });
}
