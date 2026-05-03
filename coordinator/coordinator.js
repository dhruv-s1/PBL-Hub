/**
 * coordinator.js — Section Coordinator dashboard logic
 * Full manager-like capabilities, scoped to grades within the coordinator's section.
 */

// Section → grades mapping
const SECTION_GRADES = {
  primary:       ['1', '2', '3'],
  upper_primary: ['4', '5'],
  middle_school: ['7', '8'],
  senior_school: ['9']
};

const SECTION_LABELS = {
  primary:       '🌱 Primary (Grades 1–3)',
  upper_primary: '📗 Upper Primary (Grades 4–5)',
  middle_school: '📘 Middle School (Grades 7–8)',
  senior_school: '📙 Senior School (Grade 9)'
};

const ALL_SECTIONS = ['A','B','C','D','E','F','G','H','I','J'];

let cdTasks       = [];
let cdSettings    = {};
let cdStudents    = [];
let cdSubmissions = [];
let deleteTaskId  = null;
let activeTab     = 'tasks';
let _unsubTasks    = null;   // Firestore real-time unsubscribe fn
let _unsubSettings = null;

// The section chosen at login (key like 'primary', 'upper_primary', etc.)
let ACTIVE_SECTION = 'primary';
// The specific grade being viewed ('all' = all grades in section, or '1'–'9')
let ACTIVE_GRADE   = 'all';

/* ── Init ─────────────────────────────────────────── */
Auth.requireAuth('coordinator', async (user) => {
  ACTIVE_SECTION = Auth.getCoordinatorSection();
  if (!SECTION_GRADES[ACTIVE_SECTION]) ACTIVE_SECTION = 'primary';
  ACTIVE_GRADE = 'all'; // default: all grades in section

  document.getElementById('user-avatar').textContent = (user.email || 'C')[0].toUpperCase();
  document.getElementById('user-email-label').textContent = user.email;

  renderSectionBadge();
  renderGradeSwitcher();
  subscribeToGrade();
});

/* ── Helpers: section metadata ─────────────────────── */
function getSectionGrades() {
  return SECTION_GRADES[ACTIVE_SECTION] || ['1'];
}

function getGradeLabel(grade) {
  return grade === 'all'
    ? SECTION_LABELS[ACTIVE_SECTION] + ' (All)'
    : `Grade ${grade}`;
}

/* ── Navbar badge ────────────────────────────────── */
function renderSectionBadge() {
  const el = document.getElementById('section-scope-badge');
  if (!el) return;
  el.textContent = ACTIVE_GRADE === 'all'
    ? SECTION_LABELS[ACTIVE_SECTION]
    : `📚 Grade ${ACTIVE_GRADE}`;
}

/* ── Grade switcher pills ────────────────────────── */
function renderGradeSwitcher() {
  const grades = getSectionGrades();
  const wrap = document.getElementById('grade-switcher');
  const pills = ['all', ...grades].map(g => {
    const label = g === 'all' ? `All ${SECTION_LABELS[ACTIVE_SECTION].split(' ')[1]} Grades` : `Grade ${g}`;
    return `<button class="grade-pill ${ACTIVE_GRADE === g ? 'active' : ''}"
      onclick="switchGrade('${g}')">${label}</button>`;
  });
  wrap.innerHTML = pills.join('');
}

async function switchGrade(grade) {
  ACTIVE_GRADE = grade;
  renderSectionBadge();
  renderGradeSwitcher();
  subscribeToGrade();
  if (activeTab === 'students') loadStudentsTab();
}

/* ── Real-time Firestore subscriptions ────────────── */
function subscribeToGrade() {
  // Tear down previous listeners before re-subscribing
  if (_unsubTasks)    { _unsubTasks();    _unsubTasks    = null; }
  if (_unsubSettings) { _unsubSettings(); _unsubSettings = null; }

  const gradeToWatch = ACTIVE_GRADE === 'all' ? getSectionGrades()[0] : ACTIVE_GRADE;

  _unsubTasks = FS.onTasksChange(gradeToWatch, (tasks) => {
    cdTasks = tasks;
    renderTasksList();
    // If students tab is open, refresh it too (task columns may change)
    if (activeTab === 'students') loadStudentsTab();
  });

  _unsubSettings = FS.onSettingsChange(gradeToWatch, (settings) => {
    cdSettings = settings;
    renderSettingsForm();
  });
}

/* ── Tab Switching ───────────────────────────────── */
function switchTab(tab) {
  activeTab = tab;
  ['tasks', 'settings', 'students'].forEach(t => {
    document.getElementById(`tab-${t}`).classList.toggle('active', t === tab);
    document.getElementById(`tab-${t}-btn`).classList.toggle('active', t === tab);
  });
  if (tab === 'students') loadStudentsTab();
}

/* ── Tasks Tab ───────────────────────────────────── */
function renderTasksList() {
  const container = document.getElementById('tasks-list');
  const sorted = [...cdTasks].sort((a, b) => a.order - b.order);

  if (sorted.length === 0) {
    container.innerHTML = `<div class="empty-state">
      <p>No tasks yet for <strong>${getGradeLabel(ACTIVE_GRADE)}</strong>. Click <strong>+ Add Task</strong> to create the first one.</p>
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
    const t = cdTasks.find(t => t.id === taskId);
    if (!t) return;
    document.getElementById('task-title').value           = t.title || '';
    document.getElementById('task-desc').value            = t.description || '';
    document.getElementById('task-order').value           = t.order ?? '';
    document.getElementById('task-attachment-url').value  = t.attachmentUrl  || '';
    document.getElementById('task-attachment-name').value = t.attachmentName || '';
    if (t.deadline) {
      const d = t.deadline.seconds ? new Date(t.deadline.seconds*1000) : new Date(t.deadline);
      document.getElementById('task-deadline').value = d.toISOString().split('T')[0];
    } else {
      document.getElementById('task-deadline').value = '';
    }
  } else {
    document.getElementById('task-title').value           = '';
    document.getElementById('task-desc').value            = '';
    document.getElementById('task-deadline').value        = '';
    document.getElementById('task-order').value           = cdTasks.length;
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

  const gradeToSave = ACTIVE_GRADE === 'all' ? getSectionGrades()[0] : ACTIVE_GRADE;
  setSaveLoading(true);
  try {
    const data = {
      title, description: desc, order,
      deadline: dl ? firebase.firestore.Timestamp.fromDate(new Date(dl)) : null,
      attachmentUrl:  attachmentUrl  || null,
      attachmentName: attachmentName || null
    };
    if (id) data.id = id;

    const savedId = await FS.saveTask(gradeToSave, data);
    const existIdx = cdTasks.findIndex(t => t.id === (id || savedId));
    const fullTask = { ...data, id: id || savedId };
    if (existIdx >= 0) cdTasks[existIdx] = fullTask;
    else cdTasks.push(fullTask);

    closeTaskModal();
    renderTasksList();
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
  const gradeToDelete = ACTIVE_GRADE === 'all' ? getSectionGrades()[0] : ACTIVE_GRADE;
  try {
    await FS.deleteTask(gradeToDelete, deleteTaskId);
    cdTasks = cdTasks.filter(t => t.id !== deleteTaskId);
    closeDeleteModal();
    renderTasksList();
    toast('Task deleted.', 'info');
  } catch(err) {
    toast('Failed to delete task.', 'error');
  }
  btn.disabled = false; btn.textContent = 'Delete';
}

/* ── Settings Tab ────────────────────────────────── */
function renderSettingsForm() {
  document.getElementById('reg-url').value         = cdSettings.registrationFormUrl || '';
  document.getElementById('drive-folder-id').value = cdSettings.pblDriveFolderId   || '';

  const scopeEl = document.getElementById('settings-scope-label');
  if (scopeEl) {
    scopeEl.textContent = ACTIVE_GRADE === 'all'
      ? `Editing settings for all grades in ${SECTION_LABELS[ACTIVE_SECTION]}.`
      : `Editing settings for Grade ${ACTIVE_GRADE} only.`;
  }
  renderGradeSectionsConfig();
}

function renderGradeSectionsConfig() {
  const gradeSections = cdSettings.gradeSections || {};
  const container = document.getElementById('grade-sections-config');
  const gradesToShow = ACTIVE_GRADE === 'all' ? getSectionGrades() : [ACTIVE_GRADE];

  container.innerHTML = gradesToShow.map(g => {
    const enabled = gradeSections[g] ? [...gradeSections[g]] : [...ALL_SECTIONS];
    const customSections = enabled.filter(s => !ALL_SECTIONS.includes(s));

    return `
      <div class="grade-section-row">
        <div style="font-size:.82rem;font-weight:600;color:var(--text-1);margin-bottom:8px">Grade ${g}</div>
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:6px" id="chips-${g}">
          ${ALL_SECTIONS.map(s => `
            <span class="section-chip ${enabled.includes(s) ? 'selected' : ''}"
              onclick="toggleSection('${g}','${s}',this)">${s}</span>`).join('')}
        </div>
        ${customSections.length > 0 ? `
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin-bottom:8px">
          ${customSections.map(s => `
            <span class="section-chip selected" style="display:inline-flex;align-items:center;gap:4px">
              ${escHtml(s)}
              <button onclick="removeCustomSection('${g}','${escHtml(s)}')"
                style="background:none;border:none;cursor:pointer;color:inherit;font-size:.8rem;line-height:1;padding:0 2px">✕</button>
            </span>`).join('')}
        </div>` : ''}
        <div style="display:flex;gap:6px;align-items:center;margin-top:4px">
          <input class="form-input" type="text" id="custom-input-${g}"
            placeholder="Add section (e.g. K, L, SP1…)" maxlength="10"
            style="max-width:240px;font-size:.82rem;padding:7px 10px"
            onkeydown="if(event.key==='Enter'){event.preventDefault();addCustomSection('${g}')}"/>
          <button class="btn btn-secondary btn-sm" onclick="addCustomSection('${g}')">+ Add</button>
        </div>
      </div>`;
  }).join('');
}

function toggleSection(grade, section, el) {
  el.classList.toggle('selected');
  const gradeSections = cdSettings.gradeSections || {};
  if (!gradeSections[grade]) gradeSections[grade] = [...ALL_SECTIONS];
  if (el.classList.contains('selected')) {
    if (!gradeSections[grade].includes(section)) gradeSections[grade].push(section);
  } else {
    gradeSections[grade] = gradeSections[grade].filter(s => s !== section);
  }
  cdSettings.gradeSections = gradeSections;
}

function addCustomSection(grade) {
  const input = document.getElementById(`custom-input-${grade}`);
  if (!input) return;
  const val = input.value.trim().toUpperCase();
  if (!val) { input.focus(); return; }
  const gradeSections = cdSettings.gradeSections || {};
  if (!gradeSections[grade]) gradeSections[grade] = [...ALL_SECTIONS];
  if (gradeSections[grade].includes(val)) { input.value = ''; toast(`Section ${val} already added.`, 'info'); return; }
  gradeSections[grade].push(val);
  cdSettings.gradeSections = gradeSections;
  input.value = '';
  renderGradeSectionsConfig();
}

function removeCustomSection(grade, section) {
  const gradeSections = cdSettings.gradeSections || {};
  if (!gradeSections[grade]) return;
  gradeSections[grade] = gradeSections[grade].filter(s => s !== section);
  cdSettings.gradeSections = gradeSections;
  renderGradeSectionsConfig();
}

async function saveAllSettings() {
  const btn = document.querySelector('#tab-settings .btn-primary');
  btn.disabled = true; btn.textContent = 'Saving…';
  const gradeToSave = ACTIVE_GRADE === 'all' ? getSectionGrades()[0] : ACTIVE_GRADE;
  try {
    const data = {
      registrationFormUrl: document.getElementById('reg-url').value.trim(),
      pblDriveFolderId:    document.getElementById('drive-folder-id').value.trim(),
      gradeSections:       cdSettings.gradeSections || {}
    };
    await FS.saveSettings(gradeToSave, data);
    cdSettings = { ...cdSettings, ...data };
    toast(`Settings saved for ${getGradeLabel(ACTIVE_GRADE)}.`, 'success');
  } catch(err) {
    toast('Failed to save settings: ' + err.message, 'error');
  }
  btn.disabled = false; btn.textContent = 'Save All Changes';
}

/* ── Students Tab ────────────────────────────────── */
async function loadStudentsTab() {
  document.getElementById('students-container').innerHTML =
    `<div class="loading-center"><div class="spinner"></div><span>Loading students…</span></div>`;

  const grades = ACTIVE_GRADE === 'all' ? getSectionGrades() : [ACTIVE_GRADE];

  try {
    // Fetch students for all applicable grades in parallel
    const studentArrays = await Promise.all(grades.map(g => FS.getAllStudents(g)));
    cdStudents = studentArrays.flat();

    // Fetch tasks and submissions for all applicable grades
    const taskArrays = await Promise.all(grades.map(g => FS.getTasks(g)));
    cdTasks = taskArrays.flat();

    const subArrays = await Promise.all(grades.map(g => FS.getAllSubmissions(g)));
    cdSubmissions = subArrays.flat();

    renderStudentsTable();
  } catch(err) {
    document.getElementById('students-container').innerHTML =
      `<div class="empty-state"><p style="color:var(--red)">Failed to load students: ${err.message}</p></div>`;
  }
}

function renderStudentsTable() {
  const container = document.getElementById('students-container');
  const sorted = [...cdTasks].sort((a, b) => a.order - b.order);

  if (cdStudents.length === 0) {
    const label = ACTIVE_GRADE === 'all' ? SECTION_LABELS[ACTIVE_SECTION] : `Grade ${ACTIVE_GRADE}`;
    container.innerHTML = `<div class="empty-state"><p>No students registered yet in ${label}.</p></div>`;
    return;
  }

  const subMap = {};
  cdSubmissions.forEach(s => { subMap[`${s.uid}_${s.taskId}`] = s; });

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
          ${cdStudents.map(s => {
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
      ${cdStudents.length} student team${cdStudents.length!==1?'s':''} · N/R = not yet registered
    </p>`;
}

/* ── Utilities ─────────────────────────────────── */
function toast(msg, type = 'info') {
  const wrap = document.getElementById('toast-wrap');
  const el = document.createElement('div');
  el.className = `toast toast-${type}`;
  el.textContent = msg;
  wrap.appendChild(el);
  setTimeout(() => el.remove(), 4000);
}

function escHtml(str) {
  return String(str || '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

function formatDeadline(ts) {
  if (!ts) return 'No deadline';
  const d = ts.seconds ? new Date(ts.seconds*1000) : new Date(ts);
  return d.toLocaleDateString('en-GB', { day:'numeric', month:'short', year:'numeric' });
}
