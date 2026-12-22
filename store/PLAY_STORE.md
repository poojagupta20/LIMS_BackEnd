# Google Play release: DC Refractory LIMS

## Before the first upload

- [ ] Written permission from Danieli Corus to publish under their name, or their own Play Console account
- [ ] Backend and web running on a public **https://** address, using `DJANGO_SETTINGS_MODULE=config.settings.production`
- [ ] Server `.env`: private `SECRET_KEY`, `ALLOWED_HOSTS`, `CORS_ALLOWED_ORIGINS`, `CSRF_TRUSTED_ORIGINS`, `FRONTEND_URL`, `PRIVACY_CONTACT_EMAIL`, and `BEHIND_HTTPS_PROXY=True` if a proxy ends HTTPS
- [ ] Web server serves `/media/` (sample photos) and `/static/`; Django does not do this in production
- [ ] Strong password on the admin account (the easy passwords do not work on the live server)
- [ ] Privacy policy read and approved by Danieli Corus: `https://<server>/api/v1/privacy-policy/`
- [ ] `google-services.json` in `LIMS_Mobile`, `googleServicesFile` in `app.json`, FCM V1 key uploaded with `eas credentials`
- [ ] Live address entered in `eas.json` under `build.production.env.EXPO_PUBLIC_API_URL`

## Build and upload

```bash
npx eas-cli login
npx eas-cli init
npx eas-cli build --platform android --profile preview      # APK: test on a phone first
npx eas-cli build --platform android --profile production   # AAB: for Google Play
```

Upload the first `.aab` by hand in Play Console under **Testing > Internal testing**. Expo keeps the signing key; do not lose access to the Expo account.
For each later release, raise `version` in `app.json`. The build number goes up by itself.

## Store listing

**App name:** DC Refractory LIMS

**Short description (max 80 characters):**
Scan refractory samples, confirm receipt and get laboratory alerts.

**Full description:**

DC Refractory LIMS is the shop-floor companion to the Refractory Laboratory Information Management System. It is for authorised laboratory staff.

- Scan a sample's QR code or barcode to open its record
- Enter a sample code by hand when a label is damaged
- Confirm receipt and record packaging, moisture barrier and heat number checks
- Attach photos of the sample's condition
- Get alerts for work that needs attention
- Keep working without a connection: scans, receipts and photos are saved and sent when the server is reachable again

A LIMS account is required. Accounts are created by your laboratory administrator.

**Category:** Business. **Ads:** No. **Price:** Free. **Target age:** 18 and over.

**Graphics:** `play-icon-512.png`, `feature-graphic-1024x500.png`. Take at least 2 phone screenshots from the installed APK (QR Scan, sample details, Alerts). Use test data, with no client names.

## App access (for Google's reviewers)

The app needs a login, so give Google a working account on the live server. Create a separate user with a low role (for example Sample Clerk) and test data only. Never give them the admin account. Include a sample code they can type into **Lookup**.

## Data safety form

| Data | Collected | Shared | Purpose | Required |
|---|---|---|---|---|
| Name, email address, user ID | Yes | No | App functionality, account management | Yes |
| Photos | Yes | No | App functionality | Optional |
| Other user content (receipt remarks) | Yes | No | App functionality | Optional |
| Device or other IDs (notification token) | Yes | No | App functionality (alerts) | Optional |

- Encrypted in transit: **Yes** (the production build refuses a non-https server address)
- Location, contacts, microphone, advertising, analytics: **not collected**
- Account creation in the app: **No**, accounts are created by an administrator
- Expo and Firebase deliver alerts as service providers. Check Google's definition of "shared" when you fill in the form.

Icons are drawn by `make_icons.py`. Replace them only with artwork that Danieli Corus has approved.
