# Rosso attendance

Knows who is at the Rosso workshop and for how long. It is a website: everyone uses the same address,
and can add it to their home screen so it opens like an app.

- **Staff** open the link, type a code once, and tap **I'm here** when they arrive and **I'm leaving** when they go.
- **Owners and admins** see who is in now, hours, people, the bubble, the rules, the history.
- **Hours** go to owners, and to admins an owner has allowed. Staff can never be given them.

## How the website decides

| Situation | What happens |
|---|---|
| "I'm here" tapped inside the bubble | Checked in. |
| "I'm here" tapped anywhere else | Refused. |
| "I'm leaving" tapped at the workshop | Checked out, and the hours count. |
| "I'm leaving" tapped away, or with no location | Nothing counted until an owner or admin confirms the time. |
| Never tapped "I'm leaving" | Nothing counted. Marked for review when the work day ends. |
| A wrong record | An owner or admin corrects it with a reason. The original stays, and it can be undone. |

A website gets no location once it is closed, on iPhone or Android, so it cannot check people in by itself.
Some phones (iPhones especially) may ask to allow location again from time to time.

## The optional staff apps

`ios/` and `android/` hold installable apps that check staff in and out on their own, with location
allowed once. They are not needed for the website. While someone is at work they report every 5
minutes; if one goes quiet for over 60 minutes the hours stop at its last report.

The minutes are starting values; change them in **Rules**. Move or resize the bubble in **Bubble**.

## What is stored

Whether a phone was inside, when, how far from the middle and how accurate. Never a map position, and
nothing about where anyone is outside the workshop. Raw reports are deleted after 90 days (editable);
shifts and corrections stay.

## Limits worth knowing

- A tap checks where the phone says it is. Someone who fakes their phone's location can fake a tap.
- It measures the **phone**. A phone left at the workshop counts as its owner being there.
- **iPhone:** if someone swipes the app closed, iOS may or may not start it again at the bubble. Leave it alone in the background.
- **Android:** some makes (Xiaomi, Oppo, Huawei and others) close apps to save battery. The app asks to be left running; say yes. Where Google's own location service is missing or off, the app stays on all day and uses more battery.
- On Android, if nothing wakes the app at the edge, a backup check runs every 10 to 20 minutes, so a check-in can be that late.

## Where things are

| | |
|---|---|
| `src/shared` | The rules: distance, shifts, permissions, settings |
| `src/server` | The server (Cloudflare Worker with a D1 database) |
| `src/web` | Every screen, for the website and inside the apps |
| `ios/App/App/RossoTracker.swift` | iPhone location |
| `android/app/src/main/java/com/rossoautoservice/attendance` | Android location |
| `test` | Tests: `npm test` |

The inside-or-outside rule is written three times: `src/shared/geo.ts`, `RossoTracker.swift` and
`TrackerCore.java`. Change them together.

## Try it on this computer

```bash
npm install && npm run build && npm run db:local
```

Put `SETUP_KEY=local-setup` in a file called `.dev.vars`, then start the server:

```bash
npm run dev:api
```

In another terminal, fill it with an invented team, then open http://localhost:8787:

```bash
npm run demo
```

Going live is in [docs/LAUNCH.md](docs/LAUNCH.md).
