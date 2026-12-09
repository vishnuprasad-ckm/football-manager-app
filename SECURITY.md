# KickOff Manager – Security & Privacy

KickOff Manager stores names, shirt numbers and phone numbers of real people. This page explains how that data is protected, what you need to do yourself, and what no app can protect against.

## Summary

| Risk | Protection |
|---|---|
| Data sent to a server, ads or trackers | The app requests **no permissions at all**, not even internet. It has no accounts, analytics, ads or third-party libraries. |
| Another app reading the data | Data sits in the app's private storage and is **encrypted with AES-256-GCM**. The key is created inside the **Android Keystore** and cannot be exported. |
| Copies leaking through Google backup or phone-to-phone transfer | Android backup is **off** (`allowBackup="false"`), and `data_extraction_rules.xml` excludes everything from cloud backup and device transfer. |
| Someone picking up your unlocked phone | **App lock** (Stats › Privacy & security) asks for the phone's own fingerprint, face or PIN on opening, and again after 30 seconds in the background. |
| Screenshots, screen recording, recent-apps preview | **Screen privacy** (on by default) blocks screenshots and hides the app's content in recent apps. |
| Keyboard learning names and numbers | The keyboard is told not to learn from what you type (`IME_FLAG_NO_PERSONALIZED_LEARNING`). Autofill is turned off for the app. |
| Backup files shared on WhatsApp or Drive | Backups are **encrypted with your password** (AES-256-GCM, key derived with PBKDF2-SHA256 at 310,000 iterations). A wrong password or a tampered file is rejected. |
| Malicious or corrupted backup file | Every imported value is checked: its type, length, format, allowed values and links between records. Anything invalid is dropped or corrected before use. Files over 10 MB are refused. |
| Code injection (XSS) through names or files | Everything shown on screen is escaped. A strict **Content-Security-Policy** also blocks any script that is not the app's own, plus inline code, frames, plugins and network requests. |
| WebView abuse | The UI loads from a private virtual address (`https://appassets.androidplatform.net`). Every other address is refused, and file, content, geolocation, pop-up and debugging access are all off. The JavaScript bridge only offers a few narrow, size-limited functions. |
| Task hijacking (fake screen placed over the app) | `taskAffinity=""` on the activity. |
| Phone numbers leaking when sharing | Shared schedules, tables and match details **never include phone numbers**. Tapping a number opens the dialer, and nothing is called automatically. |
| Fake or tampered APK | Sign the APK with **your own key** (see below). Android then refuses any update that isn't signed by you. The build also prints the APK's SHA-256 fingerprint. |

## What you should do

1. **Sign releases with your own key.** Do this once, before sharing the app with others.
   - On a computer with Java or Android Studio installed, create a key (keep the file and passwords somewhere safe; you need them for every future update):
     ```
     keytool -genkeypair -v -keystore kickoff-release.jks -alias kickoff -keyalg RSA -keysize 4096 -validity 10000
     ```
   - Convert the key file to text:
     - macOS/Linux: `base64 -i kickoff-release.jks | tr -d '\n' > key.txt`
     - Windows PowerShell: `[Convert]::ToBase64String([IO.File]::ReadAllBytes("kickoff-release.jks")) > key.txt`
   - In your GitHub repository, go to **Settings › Secrets and variables › Actions** and add 4 secrets:
     `KICKOFF_KEYSTORE_BASE64` (the contents of key.txt), `KICKOFF_KEYSTORE_PASSWORD`, `KICKOFF_KEY_ALIAS` (`kickoff`), `KICKOFF_KEY_PASSWORD`.
   - Delete `key.txt` afterwards. **Never commit the .jks file to the repository.**

   Without these secrets the workflow still builds, but it signs with a temporary key and shows a warning. That APK is fine for testing, but each new build would need the old app uninstalled first, which deletes its data.
2. **Keep the GitHub repository private** if you change the code. This is good practice, although the project contains no secrets.
3. **Only install APKs you built yourself**, and share them only with people you trust. Check the SHA-256 fingerprint shown in the build log if you pass the file around.
4. **Turn on App lock** if other people use your phone, and keep a screen lock on the phone.
5. **Use a strong backup password** (a short sentence works well). It cannot be recovered if you forget it.

## Limits no app can fix

- A phone that is **rooted, infected with malware, or unlocked and in someone else's hands** can expose anything shown on its screen.
- Text you **share** (to WhatsApp, SMS and so on) is then controlled by that app and the people you send it to.
- If you uninstall the app or clear its data, the encryption key is deleted with it. Restore from an encrypted backup to recover.
- If you turn Screen privacy off, screenshots work again and can be shared anywhere.

## Reporting a problem

If you find a security issue in your copy of the app, fix it in `app/src/main/assets/app.js` (the UI and data logic) or `MainActivity.java` (the Android host), then rebuild.
