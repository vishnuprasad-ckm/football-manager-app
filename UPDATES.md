# Updates: from the app, no uninstall, stay signed in

Once this is set up, every time you push a change to the **release/main** branch:
1. GitHub builds the APK, signed with **your** permanent key, with the next version number (e.g. `2.0.15`).
2. The build **publishes** it to your Cloudflare Worker.
3. Members see **"Update available"** in the app, or use **tap your initials › Check for updates**.
4. They tap **Update**. The app downloads it, checks its fingerprint, and Android asks them to confirm. They stay signed in.

Android only accepts an update signed with the same key as the installed app, so nobody can push a fake "update". Only signed-in, active members can download it.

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
2. The first time someone taps **Update** later, Android asks them to **allow KickOff to install apps**. They turn it on once.

From then on, updates arrive through the app.

---

## If something goes wrong
| What you see | Fix |
|---|---|
| Build log: "RELEASE_UPLOAD_KEY is not set" | Add the GitHub secret (step 3.3). |
| Build log: "Publishing failed (HTTP 401)" | The GitHub and Cloudflare `RELEASE_UPLOAD_KEY` values differ. |
| Build log: "Publishing failed (HTTP 503)" | `RELEASE_UPLOAD_KEY` (Cloudflare) or the `APP_RELEASES` binding is missing (steps 1 and 3.4). |
| Build log: "…is not the release branch" | Only `release/main` publishes. Other branches just build. To change it, add a repository **variable** `RELEASE_BRANCH`. |
| App: "signed with an older key" | That phone still has a pre-key copy. Uninstall once, install the latest APK and sign in. |
| App: "You have the latest version" right after a build | Check the build's Publish step, then try **Check for updates** again. |
