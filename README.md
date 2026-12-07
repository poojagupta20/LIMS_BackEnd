# Danieli Corus Refractory LIMS — Mobile Scan App

Shop-floor companion app for QR/Barcode sample lookup, intake receipt confirmation, photo capture, and lab notifications.

## Run on Android (Expo Go)

```bash
cd LIMS_Mobile
npm install
npx expo start
```

1. Ensure `LIMS_BackEnd` is running (`python manage.py runserver 0.0.0.0:8000`).
2. Open **Expo Go** on your Android phone and scan the terminal QR code.
3. On the login screen, set **LIMS Backend URL** to your machine's LAN IP (e.g. `http://192.168.x.x:8000`) or `http://10.0.2.2:8000` for an Android emulator.
