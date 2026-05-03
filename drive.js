/**
 * drive.js — Google Drive API (OAuth 2.0 via GIS + gapi)
 *
 * Students authorize Drive access once; uploads go to their team folder.
 * The manager sets the PBL root folder ID in Settings.
 */

const Drive = (() => {
  let gapiReady = false;
  let tokenClient = null;
  let accessToken = null;

  /** Call after gapi and GIS scripts have loaded */
  function init() {
    return new Promise((resolve, reject) => {
      gapi.load('client', {
        callback: async () => {
          try {
            await gapi.client.init({});
            console.log('[Drive] gapi.client initialized');
            await gapi.client.load('https://www.googleapis.com/discovery/v1/apis/drive/v3/rest');
            console.log('[Drive] Drive API discovery loaded');
            gapiReady = true;

            tokenClient = google.accounts.oauth2.initTokenClient({
              client_id: GOOGLE_CLIENT_ID,
              scope: 'https://www.googleapis.com/auth/drive',
              callback: () => {}
            });
            console.log('[Drive] Token client ready');
            resolve();
          } catch (err) {
            console.error('[Drive] init error inside gapi.load callback:', err);
            reject(err);
          }
        },
        onerror: (err) => {
          console.error('[Drive] gapi.load("client") failed:', err);
          reject(new Error('Failed to load Google API client'));
        },
        timeout: 10000,
        ontimeout: () => {
          console.error('[Drive] gapi.load("client") timed out');
          reject(new Error('Google API client load timed out'));
        }
      });
    });
  }

  /** Request OAuth token; returns a Promise that resolves when token is obtained */
  function authorize() {
    return new Promise((resolve, reject) => {
      tokenClient.callback = (resp) => {
        if (resp.error) { reject(new Error(resp.error)); return; }
        accessToken = resp.access_token;
        gapi.client.setToken({ access_token: accessToken });
        resolve(accessToken);
      };
      tokenClient.requestAccessToken({ prompt: accessToken ? '' : 'consent' });
    });
  }

  /** Ensure we have a valid token before any Drive call */
  async function ensureAuth() {
    if (!accessToken) await authorize();
  }

  /** Find existing folder or create it, returns folderId */
  async function getOrCreateFolder(name, parentId) {
    await ensureAuth();
    // Search
    const safeName = name.replace(/'/g, "\\'");
    const listRes = await gapi.client.drive.files.list({
      q: `name='${safeName}' and '${parentId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`,
      fields: 'files(id,name)',
      spaces: 'drive'
    });
    if (listRes.result.files.length > 0) {
      return listRes.result.files[0].id;
    }
    // Create
    const createRes = await gapi.client.drive.files.create({
      resource: { name, mimeType: 'application/vnd.google-apps.folder', parents: [parentId] },
      fields: 'id'
    });
    return createRes.result.id;
  }

  /**
   * Build folder chain: PBL / Grade {grade} / Section {section} / {teamName}
   * Returns { gradeFolderId, sectionFolderId, teamFolderId }
   */
  async function buildTeamFolder(grade, section, teamName, pblRootId) {
    const gradeFolderId    = await getOrCreateFolder(`Grade ${grade}`, pblRootId);
    const sectionFolderId  = await getOrCreateFolder(`Section ${section}`, gradeFolderId);
    const teamFolderId     = await getOrCreateFolder(teamName, sectionFolderId);
    return { gradeFolderId, sectionFolderId, teamFolderId };
  }

  /** Upload a plain-text file (.txt) to a Drive folder */
  async function uploadTextFile(filename, textContent, folderId) {
    await ensureAuth();
    const metadata = { name: filename, parents: [folderId], mimeType: 'text/plain' };
    const blob = new Blob([textContent], { type: 'text/plain' });
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', blob);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form
      }
    );
    if (!res.ok) throw new Error(`Drive upload failed: ${res.statusText}`);
    return await res.json(); // { id, webViewLink }
  }

  /** Upload any File object to a Drive folder, preserving original format */
  async function uploadFile(file, folderId) {
    await ensureAuth();
    const metadata = { name: file.name, parents: [folderId] };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', file);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink,name',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form
      }
    );
    if (!res.ok) throw new Error(`Drive upload failed: ${res.statusText}`);
    return await res.json(); // { id, webViewLink, name }
  }

  /** Get a shareable web view link for a file */
  function getViewUrl(fileId) {
    return `https://drive.google.com/file/d/${fileId}/view`;
  }

  /** Get a shareable folder URL */
  function getFolderUrl(folderId) {
    return `https://drive.google.com/drive/folders/${folderId}`;
  }

  /**
   * Upload a task attachment to Drive (manager use).
   * Stores in PBL root / "Task Resources" / filename.
   * Sets permission: anyone with the link can view/download.
   * Returns { id, name, webViewLink, downloadUrl }
   */
  async function uploadTaskFile(file, pblRootId) {
    await ensureAuth();

    // Get/create the shared Task Resources folder
    const resourcesFolderId = await getOrCreateFolder('Task Resources', pblRootId);

    // Upload the file
    const metadata = { name: file.name, parents: [resourcesFolderId] };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', file);

    const res = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink,name',
      {
        method: 'POST',
        headers: { Authorization: `Bearer ${accessToken}` },
        body: form
      }
    );
    if (!res.ok) throw new Error(`Drive upload failed: ${res.statusText}`);
    const fileData = await res.json();

    // Make it accessible to anyone with the link (no sign-in needed)
    await gapi.client.drive.permissions.create({
      fileId: fileData.id,
      resource: { role: 'reader', type: 'anyone' }
    });

    return {
      id: fileData.id,
      name: fileData.name,
      webViewLink: fileData.webViewLink,
      downloadUrl: `https://drive.google.com/uc?export=download&id=${fileData.id}`
    };
  }

  return { init, authorize, buildTeamFolder, uploadTextFile, uploadFile, uploadTaskFile, getViewUrl, getFolderUrl };
})();
