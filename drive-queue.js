/**
 * drive-queue.js — Google Drive Upload Queue
 *
 * Wraps Drive.uploadFile, Drive.uploadTextFile, and Drive.uploadTaskFile
 * behind a serial queue with:
 *   • Automatic retry on 429 / rate-limit errors (exponential back-off)
 *   • Per-job ETA toast when a job is queued behind active work
 *   • A live queue-status banner that disappears when the queue drains
 *
 * Usage: include AFTER drive.js. The module patches Drive in-place so all
 * existing callers get queueing for free — no call-site changes needed.
 *
 * The patched methods return the same value as the originals so existing
 * destructuring (e.g. `const { id } = await Drive.uploadFile(...)`) keeps
 * working.
 */

const DriveQueue = (() => {
  /* ── Config ───────────────────────────────────── */
  const MAX_RETRIES        = 6;           // per-job retry limit
  const BASE_BACKOFF_MS    = 2_000;       // initial wait after a 429
  const BACKOFF_MULTIPLIER = 1.8;         // each retry multiplies the wait
  const JITTER_MS          = 500;         // random jitter added to back-off
  const AVG_UPLOAD_MS      = 4_000;       // rough estimate per job for ETA

  /* ── Internal state ───────────────────────────── */
  let queue      = [];          // { fn, resolve, reject, label }[]
  let running    = false;       // true while a job is being processed
  let jobCounter = 0;           // unique job IDs

  /* ── Toast helper (reuses existing toast() if available) ────── */
  function showToast(msg, type = 'info', duration = 5000) {
    // Support both the student and manager toast implementations
    if (typeof toast === 'function') {
      // Build a longer-lived toast by injecting directly
      const wrap =
        document.getElementById('toast-wrap') ||
        (() => {
          const d = document.createElement('div');
          d.id = 'toast-wrap';
          Object.assign(d.style, {
            position: 'fixed', bottom: '24px', right: '24px',
            display: 'flex', flexDirection: 'column', gap: '8px',
            zIndex: '9999', maxWidth: '360px'
          });
          document.body.appendChild(d);
          return d;
        })();

      const el = document.createElement('div');
      el.className = `toast toast-${type}`;
      el.textContent = msg;
      wrap.appendChild(el);
      setTimeout(() => el.remove(), duration);
    } else {
      console.warn('[DriveQueue]', msg);
    }
  }

  /* ── Queue Status Banner ───────────────────────── */
  function getOrCreateBanner() {
    let banner = document.getElementById('dq-banner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'dq-banner';
      Object.assign(banner.style, {
        position: 'fixed',
        bottom: '24px',
        left: '50%',
        transform: 'translateX(-50%)',
        background: 'rgba(20,20,30,0.96)',
        border: '1px solid rgba(99,102,241,0.5)',
        backdropFilter: 'blur(12px)',
        borderRadius: '12px',
        padding: '12px 20px',
        display: 'flex',
        alignItems: 'center',
        gap: '12px',
        zIndex: '9998',
        color: '#e2e8f0',
        fontSize: '.85rem',
        fontFamily: 'inherit',
        boxShadow: '0 8px 32px rgba(0,0,0,0.4)',
        transition: 'opacity 0.3s',
        opacity: '0',
        pointerEvents: 'none',
        minWidth: '280px',
        maxWidth: '420px'
      });

      // Spinner
      const spinner = document.createElement('div');
      spinner.id = 'dq-spinner';
      Object.assign(spinner.style, {
        width: '16px',
        height: '16px',
        border: '2px solid rgba(99,102,241,0.3)',
        borderTopColor: '#818cf8',
        borderRadius: '50%',
        flexShrink: '0',
        animation: 'dq-spin 0.8s linear infinite'
      });

      // Inject keyframes once
      if (!document.getElementById('dq-styles')) {
        const style = document.createElement('style');
        style.id = 'dq-styles';
        style.textContent = `
          @keyframes dq-spin { to { transform: rotate(360deg); } }
          #dq-banner.dq-visible { opacity: 1 !important; pointer-events: auto !important; }
        `;
        document.head.appendChild(style);
      }

      const text = document.createElement('span');
      text.id = 'dq-text';

      banner.appendChild(spinner);
      banner.appendChild(text);
      document.body.appendChild(banner);
    }
    return banner;
  }

  function updateBanner() {
    const banner = getOrCreateBanner();
    const textEl = document.getElementById('dq-text');

    if (queue.length === 0 && !running) {
      banner.classList.remove('dq-visible');
      return;
    }

    banner.classList.add('dq-visible');

    const pending = queue.length;
    const totalJobs = (running ? 1 : 0) + pending;

    if (running && pending === 0) {
      textEl.textContent = '📤 Uploading to Drive…';
    } else if (running && pending > 0) {
      const etaSec = Math.ceil((pending * AVG_UPLOAD_MS) / 1000);
      const etaStr = etaSec < 60
        ? `~${etaSec}s`
        : `~${Math.ceil(etaSec / 60)}m`;
      textEl.textContent = `📤 Uploading… ${pending} job${pending !== 1 ? 's' : ''} queued · ETA ${etaStr}`;
    } else if (!running && pending > 0) {
      // Shouldn't normally be visible, but cover the edge case
      textEl.textContent = `⏳ ${pending} upload${pending !== 1 ? 's' : ''} waiting…`;
    }
  }

  /* ── Core queue processor ─────────────────────── */
  async function processQueue() {
    if (running || queue.length === 0) return;
    running = true;
    updateBanner();

    while (queue.length > 0) {
      const job = queue[0]; // peek — only shift after success/final-fail
      let attempt = 0;
      let backoff  = BASE_BACKOFF_MS;
      let succeeded = false;

      while (attempt <= MAX_RETRIES) {
        try {
          const result = await job.fn();
          job.resolve(result);
          succeeded = true;
          break;
        } catch (err) {
          const isRateLimit = isRateLimitError(err);

          if (isRateLimit && attempt < MAX_RETRIES) {
            attempt++;
            const wait = backoff + Math.random() * JITTER_MS;
            backoff = Math.round(backoff * BACKOFF_MULTIPLIER);

            const waitSec = Math.ceil(wait / 1000);
            showToast(
              `⚠️ Drive rate limit hit — retrying "${job.label}" in ${waitSec}s (attempt ${attempt}/${MAX_RETRIES})`,
              'error',
              (wait + 1000)
            );
            console.warn(`[DriveQueue] Rate limit on "${job.label}" — waiting ${wait}ms before retry ${attempt}`);

            await sleep(wait);
            // Update banner while waiting so ETA is visible
            updateBanner();
          } else {
            // Non-retryable error OR exhausted retries
            const msg = attempt >= MAX_RETRIES
              ? `Upload failed after ${MAX_RETRIES} retries: ${err.message || err}`
              : (err.message || String(err));
            job.reject(new Error(msg));
            break;
          }
        }
      }

      queue.shift(); // remove processed job
      updateBanner();
    }

    running = false;
    updateBanner();
  }

  /* ── Rate-limit detection ─────────────────────── */
  function isRateLimitError(err) {
    if (!err) return false;
    // fetch() response errors
    if (err.status === 429) return true;
    // gapi errors
    if (err.result?.error?.code === 429) return true;
    if (err.result?.error?.status === 'RESOURCE_EXHAUSTED') return true;
    // message-based
    const msg = (err.message || '').toLowerCase();
    if (msg.includes('rate limit') || msg.includes('quota') || msg.includes('too many requests')) return true;
    return false;
  }

  /* ── Enqueue helper ───────────────────────────── */
  function enqueue(fn, label) {
    return new Promise((resolve, reject) => {
      const id = ++jobCounter;
      const position = queue.length + (running ? 1 : 0); // 0 = next up

      queue.push({ fn, resolve, reject, label, id });
      updateBanner();

      // Show a "queued" toast only when there's something already in flight
      if (position > 0) {
        const etaSec = Math.ceil((position * AVG_UPLOAD_MS) / 1000);
        const etaStr = etaSec < 60 ? `~${etaSec}s` : `~${Math.ceil(etaSec / 60)}m`;
        showToast(
          `⏳ "${label}" is queued (position ${position}) — estimated wait ${etaStr}`,
          'info',
          6000
        );
        console.info(`[DriveQueue] Queued "${label}" at position ${position}, ETA ${etaStr}`);
      }

      // Kick off processing (no-op if already running)
      processQueue();
    });
  }

  /* ── Utilities ────────────────────────────────── */
  function sleep(ms) {
    return new Promise(r => setTimeout(r, ms));
  }

  /* ── Patch Drive methods ──────────────────────── */
  function patchDrive() {
    if (!window.Drive) {
      // Drive not yet available — retry shortly
      setTimeout(patchDrive, 100);
      return;
    }

    const _uploadFile     = Drive.uploadFile.bind(Drive);
    const _uploadTextFile = Drive.uploadTextFile.bind(Drive);
    const _uploadTaskFile = Drive.uploadTaskFile.bind(Drive);

    Drive.uploadFile = function(file, folderId) {
      return enqueue(
        () => _uploadFile(file, folderId),
        file?.name || 'file'
      );
    };

    Drive.uploadTextFile = function(filename, textContent, folderId) {
      return enqueue(
        () => _uploadTextFile(filename, textContent, folderId),
        filename || 'text file'
      );
    };

    Drive.uploadTaskFile = function(file, pblRootId) {
      return enqueue(
        () => _uploadTaskFile(file, pblRootId),
        file?.name || 'task file'
      );
    };

    console.log('[DriveQueue] Drive upload methods patched ✓');
  }

  /* ── Public API ───────────────────────────────── */
  return {
    /** Call this after Drive.init() to activate queueing. */
    init: patchDrive,

    /** Current queue length (jobs waiting, not counting the active one). */
    get pendingCount() { return queue.length; },

    /** True while a job is actively being uploaded. */
    get isProcessing() { return running; }
  };
})();
