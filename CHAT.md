# League chat and notifications (version 2.1)

Each league now has its own **Chat** tab:

- **Messages** go only to people in that league. Each phone shows the latest 60 messages.
- **@mentions:** type `@` or tap the **@** button. The list starts with **@everyone** (every member of the league) and **@admins** (the league admins), followed by each member. Search by name. Whoever is mentioned is notified even if they muted the chat.
- **Result reports:** a member taps **⚽**, picks the match and the score. The league admins get a notification, and so do the players of the **other team** in that match ("Lions reported your match: Lions 3–1 Tigers"), even if they muted the chat. In their chat the report is marked **Your match**. An admin taps **Apply** to put the result in the table, or **Dismiss**. Members can't change results themselves.
- **Wrong score?** Anyone except the reporter can tap **Wrong score?** on a report, give the correct score and/or say what's wrong. The dispute appears in the chat under the report ("⚠️ Disputed by …"), and the admins and the reporter are notified. An admin can **Apply** the corrected score, **Edit result** by hand, **Mark resolved** or **Dismiss**. When a report is disputed, its **Apply** confirmation warns about it.
- **Delete:** tap your own message to delete it. Admins can delete any message. Everyone then sees "Message removed".
- **Notifications:** each person chooses **All messages** or **Mentions only** per league. Message text is hidden on the lock screen. No notification is shown while you're looking at that chat. When you sign out, the phone stops getting notifications for that account.
- **Unread badge:** the Chat tab shows how many new messages there are.

Chat works without any of the steps below. The steps turn on **notifications**, for chat and for **"Update available"**. When a new version is published, every phone with an older version gets one notification, and tapping it opens the update screen.

## One-time setup (about 10 minutes)

Do these **before** you merge the pull request into `main`, so that the new app finds everything ready.

### 1. Register the Android app in Firebase
1. Open the Firebase console, go to your project, then **Project settings › General › Your apps**, and click **Add app › Android**.
2. Enter the package name `com.kickoff.manager`. You can leave the nickname and SHA-1 empty. Click **Register app**.
3. Download `google-services.json`. You don't need to add it to the project. Open it in any text editor and find these three values:
   - `mobilesdk_app_id`, which looks like `1:1234567890:android:abc123…`
   - `current_key` (under `api_key`), which looks like `AIza…`
   - `project_number`, which looks like `1234567890`
4. In GitHub, edit `app/src/main/assets/config.json` and add an `android` section. Keep everything that's already there:

```json
{
  "firebase": { "...": "keep your existing values" },
  "apiUrl": "https://kickoff-api.vishnuprasad-m.workers.dev",
  "android": {
    "appId": "<mobilesdk_app_id>",
    "apiKey": "<current_key>",
    "senderId": "<project_number>"
  }
}
```

These values aren't secret: they end up inside every copy of the app anyway. Still, don't paste the service-account key anywhere near this file.

### 2. Let the Worker send notifications
1. Open Google Cloud console, choose the **same project** as Firebase, and go to **APIs & Services › Library**. Search for **Firebase Cloud Messaging API** and make sure it shows **Enabled**.
2. Go to **IAM & Admin › IAM** and find the `kickoff-worker` service account. Click the pencil, then **Add another role**, and choose **Firebase Cloud Messaging API Admin**. Save.
   The Worker can then send notifications. It still can't read anything new.

### 3. Publish the new database rules
In the Firebase console, open **Firestore Database › Rules**. Replace everything with the contents of `firebase/firestore.rules` and click **Publish**.
The new rules only *add* chat permissions, so the current app keeps working.

### 4. Update the Worker
In the Cloudflare dashboard, open **Workers & Pages › kickoff-api › Edit code**. Replace everything with `cloudflare/api-worker.js` and click **Deploy**.

### 5. Merge and publish
Merge the pull request into `main`. The build signs the app and publishes it as usual. Everyone then sees **Update available** on their Home screen. They tap it, install it over the old version and stay signed in.

The first time someone opens **Chat**, the app offers to turn on notifications. Android 13 and newer then asks for permission. You can change it any time in the account menu (your initials, top right) under **Notifications**.

## Free-tier check
- **Firebase Cloud Messaging** is free with no limits.
- **Firestore:** each message is 1 write, plus 1 read for each person who has the app open. A league of 30 people sending 200 messages a day uses about 6,000 of the free 50,000 daily reads.
- **Cloudflare Worker:** each message is 1 request (free: 100,000 a day). One message notifies up to 40 phones; @mentions and result reports go first.

## If something goes wrong
- **No notifications at all.** Check that the `android` section is in `config.json` and that the app was rebuilt after adding it. The account menu should show a **Notifications** row; if there isn't one, the app didn't find those values.
- **The row says "On", but nothing arrives.** Check the role in step 2 and that the API is enabled. Also check that the Worker was redeployed in step 4.
- **Notifications are late on some phones.** Some phone brands (Xiaomi, Oppo, Vivo and others) stop background apps. Set the app's battery setting to **No restrictions** (Settings › Apps › KickOff Manager › Battery).
