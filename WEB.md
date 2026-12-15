# Web version (iPhone users, and anyone without the Android app)

The same app runs as a website on **Cloudflare Pages**, for free. It uses the same logins and the same league data as the Android app, so everyone sees the same league, the same table and the same chat.

- **iPhone:** open the link in **Safari**, tap **Share** (the square with an arrow), then **Add to Home Screen**. Open KickOff from the new icon and sign in there. It then works like an app, with notifications (iPhone with iOS 16.4 or newer).
- **Other phones and computers:** just open the link. Chrome on a phone can also install it ("Install app" or "Add to Home screen").
- **Updates:** nothing to install. Every merge into `main` publishes the new web version, and people get it the next time they open the app.

What's the same as Android: chat, @mentions, result reports, "Wrong score?", the table, schedule and team views, and admin tools.
What's Android-only: blocking screenshots, the fingerprint or PIN app lock, and "Update available" notices (the web version updates itself).

## One-time setup (about 15 minutes)

### 1. Web notification key (Firebase)
1. In the Firebase console, open **Project settings › Cloud Messaging**.
2. Under **Web configuration › Web Push certificates**, click **Generate key pair**.
3. Copy the key that appears: a long string of about 88 characters that starts with `B`.
4. Send it to me, or add it to `app/src/main/assets/config.json` yourself:

```json
  "web": {
    "vapidKey": "<the key>"
  }
```

This key is public; it's meant to be inside the website. Chat works without it, but web notifications don't.

### 2. Create the website (Cloudflare Pages)
1. In the Cloudflare dashboard, go to **Workers & Pages › Create › Pages › Connect to Git**.
2. Allow Cloudflare to see GitHub. You only need to pick the **football-manager-app** repository.
3. Set up the build:
   - **Project name:** for example `kickoff-manager`. Your address will be `https://kickoff-manager.pages.dev`, or similar if that name is taken.
   - **Production branch:** `main`
   - **Framework preset:** None
   - **Build command:** `bash web/build.sh`
   - **Build output directory:** `web/dist`
4. Click **Save and Deploy**, and wait for it to finish. Note the address it shows.
5. So that only `main` is ever published, open the project's **Settings › Builds** (or "Builds & deployments") and set **Preview branches** to **None**.

### 3. Let the website use your Worker
1. In Cloudflare, open **kickoff-api › Settings › Variables and Secrets › Add**.
2. Add a variable:
   - **Type:** Text
   - **Name:** `ALLOWED_ORIGINS`
   - **Value:** `https://appassets.androidplatform.net,https://kickoff-manager.pages.dev`

   Use your own address from step 2, with no `/` at the end. Keep the first part, because that's the Android app.
3. Click **Deploy**.
4. Also update the Worker's code: in **Edit code**, paste `cloudflare/api-worker.js` from this release and click **Deploy**. That lets it send notifications to web users.

### 4. Firebase: allow the address
In the Firebase console, open **Authentication › Settings › Authorized domains › Add domain**, and enter `kickoff-manager.pages.dev` (your address, without `https://`).

### 5. Share it
Send your iPhone users the link, with:
> Open this in **Safari** › tap **Share** › **Add to Home Screen** › open **KickOff** from your Home Screen › sign in › **Turn on notifications**.

## Security
- **Same data protection:** the database rules and your Worker check every request, exactly as for the Android app.
- **Strict security headers:** set in `web/_headers`. The site may only talk to Firebase and your Worker. It can't be framed by other sites, and search engines are asked not to list it.
- **Sign-in on the phone:** it's kept in that phone's browser storage, separately for the Home Screen app and for Safari. Signing out also stops that phone's notifications.
- **Shared computers:** remind people to sign out on shared computers.

## If something goes wrong
- **"Could not reach the server" when signing in or creating logins.** Check `ALLOWED_ORIGINS` in step 3: the address must match exactly, with `https://` and no `/` at the end.
- **No "Turn on notifications" on iPhone.** It must be opened from the Home Screen icon, not inside Safari, and the iPhone needs iOS 16.4 or newer. Also check the key from step 1 is in `config.json`.
- **The build failed in Cloudflare.** Open the deployment's log. The build command must be exactly `bash web/build.sh`, with output `web/dist`.
