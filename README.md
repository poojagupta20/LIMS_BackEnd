# Danieli Corus Refractory LIMS — Mobile Scan App

Shop-floor companion app for QR/Barcode sample lookup, intake receipt confirmation, photo capture, and lab notifications.

## Run on Android (Expo Go)

```bash
cd LIMS_Mobile
npm install
nvm use 22
EXPO_PUBLIC_API_URL=http://<COMPUTER-LAN-IP>:8000 npx expo start
```

1. Ensure `LIMS_BackEnd` is running and listening on the network (`python manage.py runserver 0.0.0.0:8000`).
2. Replace `<COMPUTER-LAN-IP>` with the computer's LAN IP, such as `192.168.0.148`. The phone and computer must be on a network that allows devices to reach each other.
3. Open **Expo Go** on your Android phone and scan the terminal QR code.
4. Sign in with the same LIMS email and password used on the web app. Mobile API authentication is separate from the web browser session; signing out on mobile does not sign the web user out.

For an Android emulator, use `EXPO_PUBLIC_API_URL=http://10.0.2.2:8000`. For a hosted deployment, set this variable to the public HTTPS API base URL before building the app. The login screen does not have a backend URL field.

### Offline queue

- When the phone cannot reach the LIMS server, scans, receipts and photos are saved on the phone.
- While anything is waiting, the app checks the server's `/api/v1/health/` every 30 seconds and whenever the app returns to the foreground. As soon as it answers, the saved items are sent automatically and the result is shown.
- Server errors (e.g. 400/404) are shown as errors, never reported as "offline". An item the server rejected stays on the phone and is not re-sent automatically; use **Sync Now** to retry it or **Discard pending actions** to remove it.
- Items queued by older app versions are only sent with **Sync Now**.
- Queued photos reference the camera's cache file; sync them soon, because Android may clear that cache.
- If the session expires (8 hours), the app returns to the sign-in screen; queued items are kept.

### Pop-up notifications

| App | App open | App closed |
|---|---|---|
| Expo Go (testing) | Yes, checked every 20 seconds | No: Android Expo Go cannot receive server push |
| Installed APK, after the setup below | Yes | Yes |

Setup for pop-ups while the app is closed (once):

1. Create an account at expo.dev, then run `npx eas-cli login` and `npx eas-cli init` (adds `extra.eas.projectId` to `app.json`).
2. In the Firebase console create a project, add an Android app with package `com.danielicorus.limsmobile`, and save
   `google-services.json` in this folder. Add `"googleServicesFile": "./google-services.json"` under `android` in `app.json`.
3. In Firebase: Project settings > Service accounts > Generate new private key. Upload that file with `npx eas-cli credentials`
   (Android > Google Service Account > FCM V1). It is a secret: keep it outside this folder and never commit it.
4. Build the APK: `npx eas-cli build --platform android --profile preview`. `eas.json` holds the LIMS server address for this build.
5. Install the APK, sign in and allow notifications. The LIMS server needs internet access to send pushes.

The channel `default` ("LIMS Alerts") is created by the app. Tapping a pop-up opens the Alerts tab. Signing out stops pushes to that phone.

### Google Play release

Steps, store text and form answers: [store/PLAY_STORE.md](store/PLAY_STORE.md). The `production` build stops unless `EXPO_PUBLIC_API_URL` in `eas.json` is the live `https://` address.
