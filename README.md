# KickOff Manager – football league manager for Android

An offline Android app for running a local football league or tournament.

## Features
- **League setup**: name, season, format (play each team once, or home & away), first matchday, days between rounds, kick-off times, grounds/venues, and points for a win or draw.
- **Teams**: add, edit or delete teams with a short name and team colour.
- **Members**: add players and staff to each team with shirt number (duplicates are blocked), position, role (Captain, Coach…) and phone (tap to call).
- **Automatic schedule generator**: a round-robin "circle method" draw where every team plays every other team, nobody plays twice in a round, and home/away games are balanced. With an odd number of teams, one team rests (bye) each round. Matches are spread across your kick-off times and venues, and a round moves onto extra days if there aren't enough slots.
- **Schedule per team and per member**: each team page and member page lists its own upcoming matches, and each can be shared to WhatsApp or SMS.
- **Results**: enter scores with +/- buttons, record goal scorers, mark a match postponed, or reschedule its date, time or venue.
- **League table**: points, goal difference, goals scored and last-5 form, all updated automatically.
- **Stats**: top scorers, total goals, goals per match, and member search.
- **Backup & restore**: password-encrypted backup files you can restore on another phone.
- **Privacy & security**: no permissions and no internet access, encrypted storage (Android Keystore), Android backup off, optional app lock with your phone's fingerprint or PIN, screenshot blocking, and a private keyboard. **Read [SECURITY.md](SECURITY.md)**, especially the step about signing with your own key.

## Build the APK

### Option A – GitHub (no software needed)
1. Create a new GitHub repository and upload the contents of this folder, including the hidden `.github` folder.
2. Open the **Actions** tab. The **Build APK** workflow runs automatically, or you can start it with **Run workflow**.
3. After about 3–4 minutes, open the finished run and download **KickOff-Manager-APK** from Artifacts. Unzip it to get `KickOff-Manager.apk` and its SHA-256 fingerprint.

Before sharing the app with your team, add your own signing key as described in [SECURITY.md](SECURITY.md). Otherwise each build is signed with a temporary key.

### Option B – Android Studio
1. In Android Studio, choose **File › Open** and select this folder.
2. Let Gradle sync, then choose **Build › Build App Bundle(s) / APK(s) › Build APK(s)**.
3. The APK appears in `app/build/outputs/apk/`.

### Option C – Command line (Android SDK installed, JDK 17)
```
./gradlew assembleRelease
# -> app/build/outputs/apk/release/app-release.apk
```

## Install on a phone
Copy the APK to the phone and open it. If asked, allow **Install unknown apps** for your file manager or browser. Requires Android 8.0 or newer.

Builds are signed with your own release key once you've set it up (see SECURITY.md). Until then they use a temporary key, which is fine for testing.

## Project layout
```
app/src/main/assets/index.html      – app layout and styles (with a strict Content-Security-Policy)
app/src/main/assets/app.js          – app logic: scheduling, table, validation, encrypted backups
app/src/main/java/.../MainActivity  – Android host: locked-down WebView, encrypted storage, app lock, share, files
app/src/main/res/xml/               – rules that keep data out of Android backups
app/src/main/res/                   – app icon, theme, name
.github/workflows/build-apk.yml     – cloud build that produces the APK
```
To try changes before rebuilding, serve the assets folder locally (for example `python3 -m http.server` inside `app/src/main/assets`) and open it in a browser.
