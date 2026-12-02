<div align="center">

<a href="https://office212.github.io/work-hours-tracker/">
  <img src="docs/readme/hero.svg" alt="Work Hours Tracker — every hour, accounted for" width="100%">
</a>

<br><br>

<a href="https://office212.github.io/work-hours-tracker/"><img alt="Open the app" src="https://img.shields.io/badge/Open%20the%20app-%E2%86%92-4f46e5?style=for-the-badge&labelColor=4f46e5"></a>

<br><br>

<img alt="No build step" src="https://img.shields.io/badge/build%20step-none-7c3aed?style=flat-square">
<img alt="Zero dependencies" src="https://img.shields.io/badge/dependencies-0-7c3aed?style=flat-square">
<img alt="Installable PWA" src="https://img.shields.io/badge/PWA-installable-4f46e5?style=flat-square">
<img alt="Works offline" src="https://img.shields.io/badge/offline-ready-4f46e5?style=flat-square">
<img alt="Synced to your Google Drive" src="https://img.shields.io/badge/sync-your%20Google%20Drive-059669?style=flat-square">

<br><br>

[**Features**](#-features) · [**Views**](#-six-views-one-tap-apart) · [**Privacy**](#-your-data-stays-yours) · [**How it works**](#%EF%B8%8F-how-it-works) · [**Self-hosting**](#-self-hosting)

</div>

<br>

> **Work Hours Tracker** is a stopwatch that knows what you worked on, for how long, and for whom.
> Press start, pick a project, get on with your day. Your hours follow you to every device —
> and never leave your own Google account.

<br>

## ✨ Features

<table>
<tr>
<td width="50%" valign="top">

### ⏱️ A stopwatch that keeps up

Start, pause, resume, **Stop & Save**. Hit <kbd>Space</kbd> to pause or resume without reaching for the mouse. The running time shows in the browser tab title, and the timer survives refreshes and closed tabs.

</td>
<td width="50%" valign="top">

### 📁 Projects

Unlimited projects for clients, jobs or departments. Star one as the **default** and the timer uses it automatically. Delete a project and its sessions move to the default — nothing is lost.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📝 Notes where they belong

Attach a note to any **session**, and keep a free-text note for each **day** — saved as you type. Forgot to start the timer? Add or edit hours manually.

</td>
<td width="50%" valign="top">

### 📤 Take it with you

Export **Hours (CSV)** for a spreadsheet or invoice, **Notes (CSV)** for your records, or a **Full Backup (JSON)** with everything, including projects and settings.

</td>
</tr>
<tr>
<td width="50%" valign="top">

### 📱 One app, every screen

Mobile-first with a thumb-friendly bottom tab bar; on desktop it widens into top navigation and a side-by-side timer. **Install it** to your home screen and it opens full-screen like a native app.

</td>
<td width="50%" valign="top">

### 🔌 Offline first

Everything works without a connection. Changes are kept on the device and sync automatically the moment you're back online.

</td>
</tr>
</table>

<br>

## 📊 Six views, one tap apart

<div align="center">
  <img src="docs/readme/views.svg" alt="Week bar chart, month calendar and statistics views" width="100%">
</div>

<br>

| | View | What you get |
|:-:|:--|:--|
| ◷ | **Timer** | The stopwatch, today's total and today's sessions |
| 📅 | **Day** | Daily log with a date picker, day note, and edit / delete for each session |
| 📊 | **Week** | Bar chart plus a per-day breakdown — step back and forth through weeks |
| 🗓️ | **Month** | A real calendar grid — tap any day to open its details |
| 📈 | **Stats** | Totals, averages, day streak, hours per project, and highlights like your best day and busiest weekday |
| ⚙️ | **Account** | Projects, sync status, exports and install |

Every view can be filtered by project.

<br>

## 🔐 Your data stays yours

There is no backend and no database. The app is static files, and your hours live in **your own Google Drive**.

- **One-tap Google sign-in** — redirect-based, no popups, no passwords. You stay signed in across refreshes and restarts.
- **Private storage** — data is written to Drive's hidden `appDataFolder`. It doesn't appear in your Drive, and the app can't see any of your other files.
- **Minimal permission** — the only scope requested is `drive.appdata`.
- **One account, one dataset** — each Google account sees only its own hours. Signing out clears the local copy from the device.

<br>

## 🛠️ How it works

```mermaid
flowchart LR
    A["📱 Phone"] <--> S
    B["💻 Laptop"] <--> S
    S(["work-hours.json<br/>Drive appDataFolder"])
    A -.- LA[("localStorage")]
    B -.- LB[("localStorage")]
```

1. **Sign in** — you're redirected to Google and back; the access token is kept on the device.
2. **Work** — every change is saved locally first, so the app is instant and works offline.
3. **Sync** — sessions, projects, notes and settings are pushed to a single `work-hours.json` file in your Drive.
4. **Merge** — on other devices the newest edit of each item wins, and deletions are synced too, so nothing reappears.

<br>

## 🚀 Self-hosting

No build step and no dependencies — it's plain HTML, CSS and JavaScript.

```bash
git clone https://github.com/office212/work-hours-tracker.git
cd work-hours-tracker
python3 -m http.server 8000   # any static server works
```

To publish, enable **GitHub Pages** on the `main` branch. After changing any cached file, bump the `CACHE` version in `sw.js` so installed copies pick up the update.

<details>
<summary><b>Google Cloud setup</b> — one time, needed only when hosting on your own domain</summary>

<br>

1. Create a project in the [Google Cloud Console](https://console.cloud.google.com/).
2. Enable the **Google Drive API** (APIs & Services → Library).
3. Configure the **OAuth consent screen** (External, app name, support email).
4. Create an **OAuth 2.0 Client ID** of type *Web application*:
   - Authorized JavaScript origin: `https://<you>.github.io`
   - Authorized redirect URI: `https://<you>.github.io/work-hours-tracker/`
5. Publish the app to **Production** — the `drive.appdata` scope needs no verification.
6. Keep `privacy.html` published; Google requires a privacy policy.
7. Set your Client ID as `DEFAULT_CLIENT_ID` at the top of `app.js`.

</details>

<details>
<summary><b>Project structure</b></summary>

<br>

```
work-hours-tracker/
├── index.html      App shell — login gate, tabs, modals
├── styles.css      All styling, mobile and desktop
├── app.js          Stopwatch, projects, notes, stats, auth, Drive sync
├── sw.js           Service worker — offline cache
├── manifest.json   PWA manifest
├── privacy.html    Privacy policy
└── icons/          App icons
```

</details>

<br>

<div align="center">
  <img src="icons/icon.svg" alt="" width="44">
  <br>
  <sub>Made for people who would rather do the work than log it.</sub>
</div>
