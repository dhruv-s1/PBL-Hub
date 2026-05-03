/**
 * teacher.js — Teacher dashboard logic
 * Read-only view scoped to teacher's grade + section.
 */

let tcProfile     = null;   // teacher's Firestore profile
let tcStudents    = [];     // teams in this section
let tcTasks       = [];     // tasks for this grade
let tcSubmissions = {};     // map: uid_taskId => submission

/* ── Init ────────────────────────────────────────── */
Auth.requireAuth('teacher', async (user, role, profile) => {
  tcProfile = profile;

  document.getElementById('user-avatar').textContent = (user.email || 'T')[0].toUpperCase();
  document.getElementById('user-email-label').textContent = user.email;

  if (!tcProfile.grade || !tcProfile.section) {
    document.getElementById('loading-screen').innerHTML =
      `<div class="empty-state" style="color:var(--red)">
         ⚠️ Your teacher profile is missing grade or section. Please contact the administrator.
       </div>`;
    return;
  }

  // Show scope banner
  const banner = document.getElementById('scope-banner');
  banner.style.display = 'flex';
  document.getElementById('scope-title').textContent =
    `Grade ${tcProfile.grade} · Section ${tcProfile.section}`;
  document.getElementById('scope-sub').textContent =
    `Showing all teams registered in Grade ${tcProfile.grade}, Section ${tcProfile.section}.`;

  await loadDashboard();
});

/* ── Load all dashboard data ──────────────────────── */
async function loadDashboard() {
  document.getElementById('loading-screen').classList.remove('hidden');
  document.getElementById('loading-screen').innerHTML =
    `<div class="spinner"></div><span>Loading section data…</span>`;
  document.getElementById('stats-row').classList.add('hidden');
  document.getElementById('teams-header').classList.add('hidden');
  document.getElementById('teams-grid').innerHTML = '';

  try {
    const grade   = tcProfile.grade;
    const section = tcProfile.section;

    [tcStudents, tcTasks] = await Promise.all([
      FS.getStudentsBySection(grade, section),
      FS.getTasks(grade)
    ]);

    // Load submissions for all teams in this section
    const allSubs = await FS.getAllSubmissions(grade);
    tcSubmissions = {};
    allSubs.forEach(s => {
      // Only include submissions from teams in this section
      tcSubmissions[`${s.uid}_${s.taskId}`] = s;
    });

    renderStats();
    renderTeams();
  } catch (err) {
    console.error('Teacher dashboard load error:', err);
    document.getElementById('loading-screen').innerHTML =
      `<div class="empty-state" style="color:var(--red)">
         Failed to load section data: ${escHtml(err.message)}
       </div>`;
    return;
  }

  document.getElementById('loading-screen').classList.add('hidden');
}

/* ── Stats ────────────────────────────────────────── */
function renderStats() {
  const totalSlots    = tcStudents.length * tcTasks.length;
  const totalSubmitted = tcStudents.reduce((acc, s) => {
    return acc + tcTasks.filter(t => tcSubmissions[`${s.id}_${t.id}`]).length;
  }, 0);
  const pending = totalSlots - totalSubmitted;

  document.getElementById('stat-teams').textContent       = tcStudents.length;
  document.getElementById('stat-submissions').textContent = totalSubmitted;
  document.getElementById('stat-pending').textContent     = Math.max(0, pending);
  document.getElementById('stats-row').classList.remove('hidden');

  const headerEl = document.getElementById('teams-header');
  document.getElementById('teams-section-title').textContent =
    `Teams in Grade ${tcProfile.grade} · Section ${tcProfile.section}`;
  headerEl.classList.remove('hidden');
}

/* ── Teams Grid ───────────────────────────────────── */
function renderTeams() {
  const grid = document.getElementById('teams-grid');
  const sortedTasks = [...tcTasks].sort((a, b) => a.order - b.order);

  if (tcStudents.length === 0) {
    grid.innerHTML = `
      <div class="empty-state" style="grid-column:1/-1">
        <p>No teams have registered in Grade ${escHtml(tcProfile.grade)}, Section ${escHtml(tcProfile.section)} yet.</p>
      </div>`;
    return;
  }

  grid.innerHTML = tcStudents.map(student => {
    const submittedCount = sortedTasks.filter(t => tcSubmissions[`${student.id}_${t.id}`]).length;
    const total          = sortedTasks.length;
    const pct            = total > 0 ? Math.round((submittedCount / total) * 100) : 0;
    const initials       = (student.teamName || student.email || '?')[0].toUpperCase();

    return `
      <div class="team-card" id="team-card-${student.id}" onclick="toggleTeam('${student.id}')">
        <div class="team-card-header">
          <div class="team-avatar">${escHtml(initials)}</div>
          <div class="team-info">
            <div class="team-name">${escHtml(student.teamName || '(Unnamed Team)')}</div>
            <div class="team-email">${escHtml(student.email || '')}</div>
          </div>
          <div class="team-progress-wrap">
            <span class="progress-ring-text">${submittedCount}/${total}</span>
          </div>
          <div class="team-card-chevron">▼</div>
        </div>

        <div class="progress-bar-wrap">
          <div class="progress-label">
            <span>Progress</span>
            <span>${pct}%</span>
          </div>
          <div class="progress-bar-track">
            <div class="progress-bar-fill" style="width:${pct}%"></div>
          </div>
        </div>

        <div class="team-detail" id="team-detail-${student.id}">
          ${renderTeamDetail(student, sortedTasks)}
        </div>
      </div>`;
  }).join('');
}

function renderTeamDetail(student, sortedTasks) {
  if (sortedTasks.length === 0) {
    return `<p style="color:var(--text-2);font-size:.83rem">No tasks have been set for this grade yet.</p>`;
  }

  return sortedTasks.map(task => {
    const sub = tcSubmissions[`${student.id}_${task.id}`];
    const icon = sub ? '✅' : '⬜';
    const statusText = sub ? 'Submitted' : 'Pending';
    const dateText = sub && sub.submittedAt
      ? formatDate(sub.submittedAt)
      : '';

    return `
      <div class="task-progress-row">
        <span class="task-status-icon">${icon}</span>
        <span class="task-progress-name">${escHtml(task.title)}</span>
        ${sub
          ? `<span class="task-progress-date badge badge-green" style="font-size:.65rem">${statusText}${dateText ? ' · ' + dateText : ''}</span>`
          : `<span class="task-progress-date badge badge-gray" style="font-size:.65rem">${statusText}</span>`}
      </div>`;
  }).join('');
}

/* ── Toggle expand/collapse ───────────────────────── */
function toggleTeam(uid) {
  const card = document.getElementById(`team-card-${uid}`);
  if (!card) return;
  card.classList.toggle('expanded');
}

/* ── Utilities ────────────────────────────────────── */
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

function formatDate(ts) {
  if (!ts) return '';
  const d = ts.seconds ? new Date(ts.seconds * 1000) : new Date(ts);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}
