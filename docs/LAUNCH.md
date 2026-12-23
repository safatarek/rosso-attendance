# Going live

Nothing here has been done yet. Each step says what it costs or needs.

## 1. Put the server online

Needs a Cloudflare account. The free plan stops any request that uses over 10 ms of processor time.
Signing in with a password will likely take more than that on Cloudflare's machines, so either use the
paid Workers plan or ask for the password check to be made lighter first. Staff codes are not affected.

```bash
npx wrangler login
```

```bash
npx wrangler d1 create rosso
```

Copy the `database_id` it prints into `wrangler.jsonc`, in place of `local`. Then:

```bash
npx wrangler d1 migrations apply rosso --remote
```

```bash
npm run build && npx wrangler deploy
```

Choose a long random setup key and store it (it asks for the value, so it never lands in a file):

```bash
npx wrangler secret put SETUP_KEY
```

Open the address it printed and create the first owner with that key. Then remove the key, so nobody can use it again:

```bash
npx wrangler secret delete SETUP_KEY
```

Settle on the final address, with your own domain if you want one, before adding staff.

## 2. Check the bubble

Open **Bubble**. The pin starts at Rosso's place on Google Maps (29.97144, 31.48535) with a 120 m
radius. Stand at the far corners of the workshop and the parking area and see that the circle covers
them. A radius under about 100 m makes false check-outs more likely.

## 3. Add the staff

Add everyone in **People** and send each one their code. The message has the link: they open it, add it to
the home screen (iPhone: Share, then Add to Home Screen; Android: menu, then Add to Home screen), open it
from the icon and type the code.

## 4. Try it for a week before paying anyone from it

On one real iPhone and one real Android, at the workshop:

- [ ] Tap **I'm here** inside, and **I'm leaving** inside. Compare **Hours** with a watch.
- [ ] Tap **I'm here** from the street. It should refuse.
- [ ] Tap inside the building, far from the door. Location should still be clear enough.
- [ ] Note whether the phone asks for location permission again the next day.

## 5. The law

Egypt's personal data law (151 of 2020) covers this, and its grace period ended around 1 November 2026.
Location of employees is personal data. Have a lawyer confirm what Rosso must register and what staff
must sign. The app asks each person to agree and records when they did; that alone may not be enough.

## Optional: the staff apps

Only if staff should be checked in without tapping. Build them after the address is final; it is built into them.

### Put the address into the apps

```bash
npm run native -- https://YOUR-ADDRESS
```

Run this again whenever a screen changes, then build new versions of both apps.

### Android

Make a signing key once. Keep the file and its passwords safe: without them the app can never be updated.

```bash
keytool -genkey -v -keystore ~/rosso-release.keystore -alias rosso -keyalg RSA -keysize 2048 -validity 10000
```

Create `android/keystore.properties` (git ignores it) with four lines: `storeFile`, `storePassword`,
`keyAlias`, `keyPassword`. Then:

```bash
cd android && ./gradlew assembleRelease
```

The app is `android/app/build/outputs/apk/release/app-release.apk`. For a workshop team the quickest way is
to send that file to each phone. Google Play also works, but it must approve background location: it
asks for a form, a short video and a privacy policy.

Android is starting to require developers to register, country by country, with everywhere planned for
2027. Check https://developer.android.com/developer-verification before relying on direct installs.

Give every later build a higher `versionCode` in `android/app/build.gradle`.

### iPhone

Needs a paid Apple Developer account in Rosso's name (Apple lists $99 a year). There is no way around
it for staff phones.

1. Open `ios/App/App.xcodeproj` in Xcode, choose the App target, then Signing & Capabilities, and pick the team.
2. Product, Archive, Distribute App, TestFlight. Staff install through Apple's TestFlight app.
3. TestFlight builds expire, so for the long run ask Apple for an unlisted App Store listing.
