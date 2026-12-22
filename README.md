# Rosso attendance

Knows who is at the Rosso workshop, from the phone in their pocket. Nobody presses anything: a phone
that enters the bubble around the workshop checks its owner in, and one that leaves checks them out.

- **Staff** install the app, type a code once, allow location once. They see "You're at Rosso" or "You're not at Rosso".
- **Owners and admins** use the website: who is in now, hours, people, the bubble, the rules, the history.
- **Hours** go to owners, and to admins an owner has allowed. Staff can never be given them.

## Why it is an app and not only a website

A website, even one added to the home screen, gets no location once it is closed. That is true on both
iPhone and Android. So staff phones need the installed app. The website still works on any phone for
owners and admins, and as a stopgap for staff while it is open on screen.

## How it decides

| Situation | What happens |
|---|---|
| Phone is inside the bubble | Checked in. It reports every 5 minutes while there. |
| Phone is outside for 30 seconds | Checked out, at the moment it crossed the edge. |
| Back within 10 minutes | Same shift, the short trip counts as work. |
| Visit under 3 minutes | Ignored as passing by. |
| No internet | The phone keeps its record and sends it later, with the real times. Up to 7 days. |
| Phone goes quiet for over 60 minutes | Hours stop at its last report and the shift is marked for review. |
| Location turned off, or only approximate | Shown as "Location off". Nothing more is counted. |
| A wrong record | An owner or admin corrects it with a reason. The original stays, and it can be undone. |

The minutes above are the starting values. Change them in **Rules**. Move or resize the bubble in **Bubble**.

## What is stored

Whether a phone was inside, when, how far from the middle and how accurate. Never a map position, and
nothing about where anyone is outside the workshop. Raw reports are deleted after 90 days (editable);
shifts and corrections stay.

## Limits worth knowing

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
