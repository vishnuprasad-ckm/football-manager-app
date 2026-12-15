# KickOff Manager 2.0 – Security & Privacy

League data now lives in your own Firebase project and is shared between people. This page explains who can see and change what, how that is enforced, and what you are responsible for.

## The main rule: permissions are enforced on the server
The app hides buttons people may not use, but that's only for convenience. Real enforcement happens in two places the app can't bypass:

1. **Firestore security rules** (`firebase/firestore.rules`). Firebase checks every read and write against them.
2. **The account Worker** (`cloudflare/api-worker.js`). It's the only thing that can create logins, reset passwords, disable accounts, or change who belongs to or administers a league. It verifies each caller's Firebase login token and checks their role first.

So even a modified copy of the app couldn't let a member change results, see phone numbers or make themselves an admin.

| Who | Can read | Can change |
|---|---|---|
| Super admin | Everything | Everything, including creating and deleting leagues, making admins, disabling logins |
| League admin | Their leagues, including phone numbers | Their league's teams, players, fixtures, results and settings; member logins and member password resets for their league |
| Member | Their leagues (no phone numbers) | Only their own password |
| Anyone else | Nothing | Nothing |

Admins **can't** make anyone an admin, change or remove other admins, reset an admin's password, or touch leagues they don't manage. These rules are covered by automated tests.

## Protections in detail
| Risk | Protection |
|---|---|
| Someone guessing passwords | Firebase limits repeated failed sign-ins. Temporary passwords are random (about 59 bits) and must be replaced at first sign-in. Your own passwords need 8+ characters with letters and numbers; the super admin's need 10+. |
| Stolen or lost phone | Turn on **App lock** (fingerprint, face or PIN). An admin can **reset the password**, which signs the person out everywhere, or the super admin can **disable** the login. |
| Self-registration through the Firebase API | Accounts without a profile, which only the Worker creates, can't read or write anything. Optionally switch off sign-up in Firebase (see SETUP.md). |
| Phone numbers leaking | Stored in a separate admin-only document (`leagues/{id}/private/contacts`) and never in the league data members download. Never included in shared text. |
| Data sent elsewhere | The app's screens may only contact Firebase (login + database) and your Worker. Every other address is blocked both by the Android code and by the page's Content-Security-Policy. No ads, analytics or trackers. The Firebase SDK is bundled inside the app, not loaded from the internet. |
| Data in transit | HTTPS only. Certificate errors are refused, and cleartext traffic is disabled. |
| Data cached on the phone | Firebase keeps an offline copy in the app's private storage, which other apps can't read. **Signing out deletes this copy.** Android cloud backup and phone-to-phone transfer are disabled for the app. |
| Code injection (XSS) through names or imported files | All text is escaped before display. Imported backups are fully validated, and the page blocks inline or foreign scripts. |
| The service-account key | Kept only as an encrypted Cloudflare secret, with just two roles: *Firebase Authentication Admin* and *Cloud Datastore User*. It's never in the app or on GitHub. |
| First-time setup being abused | Needs your `SETUP_KEY` (24+ characters, compared in constant time) and only works while no super admin exists. Remove the key afterwards. |
| Mistakes or misuse by admins | Every login, password reset, role change and league deletion is recorded in an `audit` log only the super admin can read (Firebase console › Firestore › `audit`). |
| Fake or tampered updates | Only your GitHub build can publish (it needs `RELEASE_UPLOAD_KEY`), and older versions can't be pushed. Only signed-in, active members get a download link, which is signed, tied to one version and expires after 10 minutes. KickOff has **no permission to install apps**: the browser downloads the file, and Android's installer asks the member to confirm. Android refuses any update not signed with your key. |
| Screenshots and recent-apps previews | **Screen privacy** (on by default) blocks them. |
| Keyboard learning names and numbers | The keyboard is asked not to learn what you type. Autofill is off. |

## Chat and notifications
- **Who can read chat:** only people in that league (and the super admin) can read its messages. This is enforced by the database rules.
- **What a message can contain:** the rules check every new message. It must carry the sender's own account, the server's clock time and short text, and it can't be pre-approved.
- **Editing and deleting:** messages can't be edited or truly deleted. Authors can blank their own message. Admins can blank any message and mark result reports as applied or dismissed. Nobody can rewrite what someone else said.
- **Result reports:** a member's report changes nothing by itself. Only an admin's **Apply** writes the score, through the normal permission checks.
- **Disputes:** the database rules accept a dispute only as a reply to a real result report in the same league, about the same match, and never on your own report. A dispute changes nothing by itself: only an admin applies a score.
- **Who triggers notifications:** only the Worker sends them, and only for the sender's own message, once, and within 15 minutes. It notifies only people in that league, skips disabled accounts and sends to at most 40 phones per message.
- **Lock screen:** notification text is hidden on the lock screen, and notifications carry only the league and message IDs, a title and a short preview.
- **Phone registrations:** each phone's notification address is kept in your own account record (5 phones at most). It's removed when you sign out, and also when an admin resets your password or disables your account.

## Web version
The web version (WEB.md) is protected by the same database rules and Worker checks. Its security headers (`web/_headers`) restrict it to Firebase and your Worker, block framing, and keep it out of search engines. It can't block screenshots or offer the fingerprint lock, and sign-in is stored in that phone's browser. Notification registrations are removed on sign-out, as on Android.

## What you need to do
1. **Keep the service-account JSON and `SETUP_KEY` secret.** Never commit them to GitHub, and delete the JSON file after pasting it into Cloudflare.
2. **Delete `SETUP_KEY`** from Cloudflare after creating the super admin.
3. **Send temporary passwords privately**, directly to the person. They stop working once changed.
4. **Turn on App lock** and keep a screen lock on your phone. Ask your admins to do the same.
5. **Remove people** who leave the league, and **disable** logins that are no longer needed.
6. **Make a backup** now and then (Stats & access › Back up this league).
7. **Sign releases with your own key** (see [UPDATES.md](UPDATES.md)). Android then refuses any "update" signed by someone else, so nobody can pass off a fake version as yours. Keep the key file and its passwords private and backed up. Never commit the `.jks` file; `.gitignore` already blocks it.

## Limits no app can fix
- Anyone you add to a league can see that league's data and could screenshot it if you switch Screen privacy off. Only add people you trust with it.
- A phone that is rooted, infected with malware, or unlocked in someone else's hands can expose what's on its screen.
- Text you **share** to WhatsApp or SMS is then controlled by that app and its recipients.
- Whoever controls your Google (Firebase) and Cloudflare accounts controls the data. Protect both with strong passwords and 2-step verification.
