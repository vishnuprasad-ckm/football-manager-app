# KickOff Manager 2.0: setup

Version 2.0 keeps league data in the cloud, so nothing is lost when the app is reinstalled. People sign in with a username and password, and each person sees only the leagues they've been added to.

| Part | What it does | Cost |
|---|---|---|
| **Firebase** (Google) | Logins and the league database, with live updates | Free (Spark plan) |
| **Cloudflare Worker** | The few admin-only actions: creating logins, resetting passwords, changing who is admin | Free plan |
| **The app** | Connects to both, using the settings in `config.json` | — |

Allow about 45 minutes, done once. Console menus can differ slightly from the names below.

---

## Before you start: keep your current data
If the app on your phone is version 1.1 or 1.2, open it and go to **Stats › Back up data**. Choose a password, then save the file somewhere you can reach later, such as Google Drive or Downloads. You'll import it in step 6.

---

## 1. Firebase project
1. Go to https://console.firebase.google.com › **Create a project**. Analytics isn't needed.
2. **Build › Authentication › Get started › Sign-in method**: enable **Email/Password** only.
   - The app turns usernames into email-style logins behind the scenes, for example `rahul.nair@<project-id>.firebaseapp.com`. No emails are ever sent.
   - If you see **Authentication › Settings › User actions**, untick **Enable create (sign-up)**. Without it, self-made accounts still can't see anything, because they have no profile, but switching it off is tidier.
3. **Build › Firestore Database › Create database**: choose **Production mode** and location **asia-south1 (Mumbai)**.
4. In Firestore, open the **Rules** tab. Replace everything with the contents of `firebase/firestore.rules` and click **Publish**.
5. **Project settings (⚙️) › General › Your apps › Web (`</>`)**: register an app, for example "KickOff". Keep the `firebaseConfig` values handy: `apiKey`, `authDomain`, `projectId`, `appId`. These values aren't secret.

## 2. Service account for the Worker (least privilege)
The Worker needs a key that can manage logins and write to the database, and nothing more.

1. Open https://console.cloud.google.com/iam-admin/serviceaccounts and select your Firebase project at the top.
2. Click **Create service account**, name it `kickoff-worker`, then **Create and continue**.
3. Add two roles:
   - **Firebase Authentication Admin**
   - **Cloud Datastore User**

   Click **Done**.
4. Open the new account, go to **Keys › Add key › Create new key › JSON**. A `.json` file downloads.

**Treat this file like a master key.** Don't upload it to GitHub, email it or send it in chats. You'll paste it into Cloudflare in step 3, then delete it from your computer.

## 3. Cloudflare Worker
1. At https://dash.cloudflare.com, go to **Workers & Pages › Create › Create Worker**. Name it `kickoff-api` and click **Deploy**.
2. Click **Edit code**, replace everything with `cloudflare/api-worker.js` from this project, and click **Deploy**.
3. Open the Worker's **Settings › Variables and Secrets** and add three entries:

   | Name | Type | Value |
   |---|---|---|
   | `FIREBASE_PROJECT_ID` | Text | your project id, e.g. `kickoff-league-1a2b3` |
   | `SERVICE_ACCOUNT` | **Secret** | the **entire contents** of the JSON key file from step 2 |
   | `SETUP_KEY` | **Secret** | a long random phrase, 24+ characters, e.g. `blue-mango-river-7429-quiet-lamp` |

   Click **Deploy**.
4. Note the Worker's address, for example `https://kickoff-api.yourname.workers.dev`.
5. Check it works: open `https://kickoff-api.yourname.workers.dev/health` in a browser. It should show `{"ok":true}`.
6. Delete the service-account JSON file from your computer.

## 4. Connect the app
1. In your GitHub repository, open `app/src/main/assets/config.json` and click the ✏️ pencil to edit it.
2. Fill in your values:
   ```json
   {
     "firebase": {
       "apiKey": "AIza...",
       "authDomain": "kickoff-league-1a2b3.firebaseapp.com",
       "projectId": "kickoff-league-1a2b3",
       "appId": "1:1234567890:web:abcdef"
     },
     "apiUrl": "https://kickoff-api.yourname.workers.dev"
   }
   ```
3. **Commit changes.** The **Build APK** workflow runs automatically. Download the APK from **Actions** when it finishes.

## 5. Install and create the super admin
1. On your phone, **uninstall the old version**, after making the backup above. Then install the new APK.
2. On the sign-in screen, tap **First-time setup (super admin)**.
3. Enter the `SETUP_KEY`, your name, a username such as `vishnu`, and a strong password of at least 10 characters.
4. Sign in with that username and password.
5. **In Cloudflare, delete the `SETUP_KEY` variable.** Setup refuses to run again anyway once a super admin exists, but this removes it completely.
6. Turn on **App lock** (tap your initials › Privacy & security) so the app opens with your fingerprint or PIN.

## 6. Bring in your existing league
Tap your initials › **Import a backup as a new league**. Choose the backup file from before, enter its password and tap **Restore**. Teams, players, fixtures, results and scorers are all copied in.

## 7. Give people access
Open a league, go to **Stats & access › People with access**, and use either option:
- **Create a login:** enter the name and a username. You choose **Member** (view only) or **Admin** (can manage the league). You get a temporary password: tap **Send privately…** and send it directly to that person. They must choose their own password at first sign-in.
- **Add an existing user:** for someone who already has a login, for example from another league.

You can also open a player and tap **Create a login for…**. This links the login to that player.

| Role | Can do |
|---|---|
| **Super admin** (you) | Everything: create and delete leagues, create any login, make or remove admins, disable accounts |
| **League admin** | Manage teams, players, fixtures and results of their league; create member logins; reset members' passwords. Can't make anyone an admin. |
| **Member** | See their leagues: teams, players, fixtures, results, the table and stats. Can't see phone numbers. |

---

## Everyday questions
- **Someone forgot their password:** a league admin (for members) or the super admin (for anyone) opens the person and taps **Reset password**.
- **Someone left:** remove them from the league (**People with access › person › Remove**). The super admin can also **disable** the login under **Manage users**.
- **Lost phone:** sign in on the new phone. All data is in the cloud. To be safe, the super admin can reset that person's password, which signs them out everywhere.
- **New season:** create a new league, or use League settings and Regenerate schedule.

## If something goes wrong
| What you see | Fix |
|---|---|
| "Almost there" on the app's first screen | `config.json` still has placeholder values. Fill it in (step 4) and rebuild. |
| "Account not set up" after signing in | The Firestore rules aren't published (step 1.4), or the login was made outside the app. |
| "Could not reach the server" when creating logins | Check the Worker address in `config.json`, and that `/health` works (step 3.5). |
| Worker returns `not_configured` | `FIREBASE_PROJECT_ID` or `SERVICE_ACCOUNT` is missing or mistyped (step 3.3). |
| Worker returns `google_auth_failed` | The `SERVICE_ACCOUNT` JSON was pasted incompletely. Paste the whole file contents again. |
| Worker returns `db_error` or `auth_error` | The service account is missing one of its two roles (step 2.3). |
| "Wrong setup key" | `SETUP_KEY` in Cloudflare doesn't match what you typed, or it was already removed. |
