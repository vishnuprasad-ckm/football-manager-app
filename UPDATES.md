# Updates: from the app, no uninstall, stay signed in

Builds run only for pushes to **main** and as a check on pull requests into main. Pull-request builds are never published, so members never hear about an update that isn't finished.

Once this is set up, every time you push or merge a change into **main** (the `RELEASE_BRANCH` repository variable):
1. **Stage 1, build:** GitHub builds the APK, signed with **your** permanent key, with the next version number (e.g. `2.1.21`). It then checks the finished app: the package name, the version, the required files, and that it doesn't ask to install other apps.
2. **Stage 2, publish:** only after stage 1 has fully succeeded, the app is published to your Cloudflare Worker. If anything fails, nothing is published and members see no update.
3. Members get an **"Update available" notification** on their phone, even when the app is closed, provided notifications are set up (CHAT.md, steps 1–2) and allowed on their phone. Tapping it opens the update screen. In the app they also see **Update available** on the Home screen, or can use **tap your initials › Check for updates**. Phones that already have that version get no notification.
4. They tap **Update › Download update**. The app gets a private download link that works for 10 minutes and opens it in the browser. When the download finishes, they tap **Open › Update**. They stay signed in.

KickOff itself has no permission to install apps, so Play Protect has nothing to flag. Android only accepts an update signed with the same key as the installed app, so nobody can push a fake "update". Only signed-in, active members can get a download link.

## Where to see the version on GitHub
- **Actions** tab: open a **Build APK** run. The **Summary** page shows a table with the version (e.g. **2.1.21**, build 121), the branch, the commit, the file's SHA-256 and the signing certificate. On `main` it also says whether that version was published.
- The download under **Artifacts** is named after the version, e.g. `KickOff-Manager-2.1.21`.
- The version is set in `app/build.gradle`: `versionName "2.1." + buildNumber`, where the build number is the run number. To start 2.2, change `2.1.` to `2.2.` there.
- In the app: tap your initials (top right). The account menu shows **App version**.

---

## One-time setup (about 20 minutes)

### 1. Cloudflare: storage for the app file
1. **Storage & databases › Workers KV › Create**, and name it `kickoff-app-releases`.
2. Open the Worker **kickoff-api › Settings › Bindings › Add › KV namespace**. Set **Variable name** to `APP_RELEASES` and choose `kickoff-app-releases`.
3. **kickoff-api › Edit code**: paste in the new `cloudflare/api-worker.js` and click **Deploy**.

### 2. GitHub: upload the new files
1. Upload the project files as before. Remember to fill `config.json` if you upload the whole project; it's easier to upload only the changed files.
2. The web upload skips the `.github` folder, so set up the two workflow files by hand:
   - **Add file › Create new file**, name it `.github/workflows/create-signing-key.yml`, paste the file's contents and commit.
   - Open `.github/workflows/build-apk.yml`, click ✏️, replace everything with the new contents and commit.

### 3. Create your permanent signing key
1. Go to **Actions › Create signing key (run once) › Run workflow**, choosing branch **release/main**.
2. When it finishes, open the run and download the **signing-key** artifact, then unzip it.
3. Open `SECRETS-README.txt`. Under GitHub **Settings › Secrets and variables › Actions › New repository secret**, add these **5 secrets**:
   - `KICKOFF_KEY_ALIAS`
   - `KICKOFF_KEYSTORE_PASSWORD`
   - `KICKOFF_KEY_PASSWORD`
   - `KICKOFF_KEYSTORE_BASE64`: paste the whole one-line contents of `KICKOFF_KEYSTORE_BASE64.txt`
   - `RELEASE_UPLOAD_KEY`
4. In Cloudflare **kickoff-api › Settings › Variables and Secrets**, add `RELEASE_UPLOAD_KEY` again as type **Secret**, with the **same value**, then click **Deploy**.
5. Back in GitHub, open that run, then **⋯ › Delete workflow run**. This removes the downloadable copy.
6. **Keep the unzipped folder private and safe**, for example a private Google Drive folder. If it's lost, future versions can't install as updates.

### 4. First signed build
Go to **Actions › Build APK › Run workflow** on **release/main**. In the finished run:
- there's **no** "No release key configured" warning
- the step **Publish this version for in-app updates** says `Published 2.0.N`

### 5. One last reinstall for everyone
The copies on phones today were signed with temporary keys, so this one time:
1. Everyone uninstalls KickOff, installs this new APK, and signs in. Nothing is lost, because all data is in the cloud.
2. Updates are downloaded by the browser (usually Chrome). If Android asks to **allow Chrome to install apps**, they turn it on once. Most people already did this when they first installed KickOff.

From then on, updates arrive through the app.

---

## If something goes wrong
| What you see | Fix |
|---|---|
| Build log: "RELEASE_UPLOAD_KEY is not set" | Add the GitHub secret (step 3.3). |
| Build log: "Publishing failed (HTTP 401)" | The GitHub and Cloudflare `RELEASE_UPLOAD_KEY` values differ. |
| Build log: "Publishing failed (HTTP 503)" | `RELEASE_UPLOAD_KEY` (Cloudflare) or the `APP_RELEASES` binding is missing (steps 1 and 3.4). |
| Build log: "…is not the release branch" | Only `release/main` publishes. Other branches just build. To change it, add a repository **variable** `RELEASE_BRANCH`. |
| Android: "App not installed" or "package conflicts" | That phone still has a copy signed with an older key. Uninstall once, install the latest APK and sign in. |
| App: "You have the latest version" right after a build | Check the build's Publish step, then try **Check for updates** again. |
| Browser: "This download link has expired" | Links last 10 minutes. Tap **Download update** in the app again. |
| Browser warns "File might be harmful" | That's the browser's standard warning for any APK. Tap **Download anyway**. |
