# KickOff Manager – football league manager for Android

A football league app for organisers, admins and players. League data lives in the cloud (Firebase), so nothing is lost when the app is reinstalled, and several admins can update results from their own phones.

**New in 2.0:** logins, roles and multiple leagues. **First-time setup: see [SETUP.md](SETUP.md).**

## Features
- **Logins:** username and password accounts, created by admins with a temporary password that must be changed at first sign-in. After that, **App lock** opens the app with your fingerprint, face or PIN.
- **Roles:**
  - **Super admin:** creates leagues, makes people admins, manages all logins.
  - **League admin:** manages their league and creates member logins.
  - **Member:** view only.
- **Multiple leagues:** create, switch between and delete leagues. People see only the leagues they've been added to.
- **Teams and players:** names, colours, shirt numbers, positions and roles. Phone numbers are visible to admins only.
- **Automatic schedule:** a round-robin draw (once or home and away), balanced home and away games, rest rounds for odd team counts, spread across your kick-off times and grounds.
- **Results:** scores, goal scorers, postponements and rescheduling. Changes appear on everyone's phone instantly.
- **League table, form and top scorers,** updated automatically.
- **League chat:** a chat for each league with @mentions, result reports that admins apply with one tap, and notifications. See [CHAT.md](CHAT.md).
- **Sharing:** send schedules, results and the table to WhatsApp or SMS.
- **Backups:** password-encrypted league backups. Older offline backups can be imported as a new league.
- **Privacy and security:** server-side permission rules, admin actions checked by your own Worker, screenshot blocking, a private keyboard and no trackers. See [SECURITY.md](SECURITY.md).

**Coming next:** a news and updates page with images (Phase 3).

## Build the APK
1. Fill in `app/src/main/assets/config.json` first (see [SETUP.md](SETUP.md), step 4).
2. **GitHub:** push or upload the project. The **Build APK** workflow builds it, and you download **KickOff-Manager-<version>** from the run's Artifacts. The run's Summary page shows the version.
3. **Android Studio:** choose **File › Open**, then **Build › Build APK(s)**.

## Updates
Members update from inside the app (**Update available** › **Update**), with no uninstall and no new login. Each signed build on `release/main` publishes itself. One-time setup: [UPDATES.md](UPDATES.md).

## Upgrading from 1.x (keep your data)
1. In the old app, go to **Stats › Back up data** and save the file.
2. Uninstall the old app, then install 2.0.
3. Do the first-time setup.
4. As super admin, tap your initials › **Import a backup as a new league**.

## Project layout
```
app/src/main/assets/index.html      – app layout and styles (strict Content-Security-Policy)
app/src/main/assets/app.js          – app logic: logins, roles, leagues, scheduling, table, backups
app/src/main/assets/firebase-sdk.js – official Firebase SDK (auth + Firestore), bundled so nothing loads from the internet
app/src/main/assets/config.json     – your Firebase + Worker settings (not secret)
app/src/main/java/.../MainActivity  – Android host: network allow-list, app lock, screen privacy, files, sharing
firebase/firestore.rules            – database security rules (who can read and change what)
cloudflare/api-worker.js            – admin-only actions: logins, password resets, league access
tools/build-firebase-sdk.sh         – rebuilds firebase-sdk.js from the official npm package
.github/workflows/build-apk.yml     – cloud build that produces the APK
```

## Tournament formats
Choose one when you create a tournament, or change it later (Stats › Tournament format):
- **League only:** the top of the table wins.
- **League + final:** the top 2 play a final.
- **League + semi-finals + final:** 1st v 2nd (winner to the final); 3rd v 4th (loser out); then the loser of 1st v 2nd plays the winner of 3rd v 4th for the other place in the final.

Knockout matches are added after the last league match and never change league matches or results. They don't count for the table. The format is locked once a knockout match has been played. When the tournament is decided, the app posts the final positions and a trophy message in the chat.

**Add from earlier tournaments** (Teams, Home or Stats) reuses teams, players and their existing logins.
