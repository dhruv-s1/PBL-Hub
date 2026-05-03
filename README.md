# School PMS — Project Management System

A dark-themed, minimal school project management web app with **Manager** and **Student** modes, Firebase Authentication, Firestore database, and Google Drive integration for file storage.

---

## Features

### Student Mode
- **Firebase email/password login & signup**
- **Two-step registration**: external form (Google Form link set by manager) → internal team setup (grade, section, team name)
- **Automatic Google Drive folder creation**: `PBL / Grade X / Section Y / TeamName`
- **Sequential task timeline**: tasks unlock one-by-one after submitting the previous
- **Submit text responses** (saved as `.txt` in Drive) and **upload files** (documents, videos — uploaded in original format)

### Manager Mode
- **Pre-set manager account** (configure the email in `firebase-config.js`)
- **Task management**: create, edit, reorder, delete tasks with deadlines
- **Settings panel**: edit registration form URL, set Google Drive root folder ID, configure sections per grade
- **Student overview**: table showing all registered teams with per-task submission status and Drive folder links

---

## Prerequisites

1. **Firebase project** with Email/Password authentication and Firestore enabled
2. **Google Cloud project** with the Google Drive API enabled and an OAuth 2.0 Client ID (Web application type)
3. A **PBL root folder** in Google Drive (shared with the OAuth user or service account)

---

## Setup Instructions

### 1. Firebase

1. Go to [Firebase Console](https://console.firebase.google.com/) → Create project
2. Enable **Authentication** → Sign-in method → **Email/Password**
3. Enable **Cloud Firestore** → Start in **test mode** (secure later with rules)
4. Go to Project Settings → General → Your apps → Add a **Web app**
5. Copy the config object

### 2. Google Cloud (Drive API)

1. Go to [Google Cloud Console](https://console.cloud.google.com/) → Same project as Firebase
2. Enable the **Google Drive API**
3. Go to APIs & Services → **Credentials** → Create Credentials → **OAuth Client ID**
   - Application type: **Web application**
   - Authorized JavaScript origins: add `http://localhost:3000` (and your production URL)
4. Copy the Client ID

### 3. Configure the App

Open `firebase-config.js` and replace the placeholder values:

```js
const firebaseConfig = {
  apiKey: "YOUR_REAL_API_KEY",
  authDomain: "your-project.firebaseapp.com",
  projectId: "your-project",
  storageBucket: "your-project.appspot.com",
  messagingSenderId: "123456789",
  appId: "1:123456789:web:abcdef"
};

const MANAGER_EMAIL = "manager@yourschool.com";    // ← the preset manager email
const GOOGLE_CLIENT_ID = "123456789.apps.googleusercontent.com";
```

### 4. Create the PBL Root Folder

1. In Google Drive, create a folder called **PBL**
2. Copy its folder ID from the URL: `drive.google.com/drive/folders/[THIS_IS_THE_ID]`
3. Log in as manager → Settings → paste the folder ID

### 5. Create the Manager Account

1. Open the app → **Sign Up** with the email you set as `MANAGER_EMAIL`
2. The app automatically assigns the manager role to this email
3. You'll be redirected to the Manager Console

### 6. Run Locally

Serve the files with any static server:

```bash
# Using Node.js (npx, no install needed)
npx -y serve . -l 3000

# Or Python
python -m http.server 3000
```

Then open `http://localhost:3000`.

---

## Project Structure

```
school-pms/
├── index.html            ← Login / Signup page
├── styles.css            ← Global dark theme design system
├── firebase-config.js    ← Firebase + Google OAuth credentials
├── auth.js               ← Authentication module
├── firestore.js          ← Firestore read/write helpers
├── drive.js              ← Google Drive API integration
├── student/
│   ├── dashboard.html    ← Student timeline dashboard
│   └── student.js        ← Student-side logic
├── manager/
│   ├── dashboard.html    ← Manager control panel
│   └── manager.js        ← Manager-side logic
└── README.md
```

---

## Firestore Data Model

| Collection | Document | Fields |
|---|---|---|
| `config` | `settings` | `registrationFormUrl`, `pblDriveFolderId`, `gradeSections` |
| `tasks` | auto-ID | `title`, `description`, `deadline`, `order`, `createdAt` |
| `users` | user UID | `email`, `role`, `registered`, `grade`, `section`, `teamName`, `driveFolderId` |
| `submissions` | `{uid}_{taskId}` | `uid`, `taskId`, `submittedAt`, `textContent`, `driveFileIds`, `fileNames` |

---

## Google Drive Folder Structure

```
PBL/
├── Grade 1/
│   ├── Section A/
│   │   ├── Team Alpha/
│   │   └── Team Beta/
│   └── Section B/
├── Grade 2/
│   └── ...
└── Grade 9/
```

---

## Security Notes

- **Firestore rules**: For production, write proper security rules restricting students to their own data
- **Drive sharing**: The PBL root folder should be shared with the Google account students authorize with, or use a service account for server-side uploads
- **HTTPS**: Required for OAuth in production
