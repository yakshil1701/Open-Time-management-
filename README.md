# Staff Timeclock

A free, open source time clock, work schedule and timesheet system for any team with hourly staff:
hotels, restaurants, cafés, shops, clinics, offices, schools.

Employees clock in and out with a PIN on a shared tablet and see their shifts and hours on their phone.
Managers plan shifts, fix mistakes and export hours for payroll. You run it yourself, so the data stays with you.

| Sign in | Kiosk (tablet) |
|---|---|
| ![Sign in](docs/screenshots/sign-in.png) | ![Kiosk](docs/screenshots/kiosk.png) |

| Timesheets | Schedule |
|---|---|
| ![Timesheets](docs/screenshots/timesheets.png) | ![Schedule](docs/screenshots/schedule.png) |

<p align="center"><img src="docs/screenshots/portal.png" alt="Employee portal on a phone" width="280"></p>

The pictures show the made-up demo hotel that comes with the app.

## Try it in five minutes

You need [Node.js 24](https://nodejs.org) or newer. Nothing else: the database is a file.

```bash
npm install
npm run setup        # makes .env.local with a random secret
npm run db:seed      # optional: fills in a made-up hotel to look around in
npm run dev          # open http://localhost:3030
```

- **With the demo:** the logins and the kiosk code are in [src/server/seed.ts](src/server/seed.ts) (`DEMO`). They are public, so never use the demo for real work.
- **Without it:** the first page asks for your organization's name and makes the owner's account.
- **To start over** from the demo: stop the app, delete the `data` folder, and start again.

The **Sign in with Google** button opens a stand-in test page until you add a Google key. It doesn't exist in a production build.

## Choose your database

| | **SQLite** (the default) | **Firebase** |
|---|---|---|
| Good for | One business with its own computer or server | No server to look after |
| Where the data is | A file on your computer: `data/timeclock.db` | Your own Google Firebase project |
| Cost | Free | Pay as you go, billed by Google to you (Blaze plan) |
| To install | Nothing | A Firebase project: [docs/FIREBASE.md](docs/FIREBASE.md) |
| Backups | A copy every day, the last 14 kept | Firestore's own |
| Setting | `DATABASE=sqlite` | `DATABASE=firebase` |

Everyone who downloads this has their own database. Nothing is shared with, or sent to, the authors.

The app works the same on both. There is no tool to move data from one to the other, so choose before you start for real.
Don't use SQLite on hosts that wipe their disk on a restart (Cloud Run, Vercel, App Hosting and similar).

## What it does

**Kiosk** (a tablet with the kiosk page open)
- Clock in and out with a personal PIN, with a photo each time. Wrong PINs lock it for a while.
- Works offline: punches are kept on the tablet and sent when the connection is back.
- English and Spanish. Employees can see their hours and report a mistake.
- Only tablets registered by a manager work, and a lost one can be removed at once.

**Schedule**
- Week and month views by location and person. Shifts can repeat every week or every 2 weeks, and a week can be copied.
- Overlapping shifts are refused, and going over someone's weekly limit is shown.
- Online shifts, clocked from the employee's own phone or computer.

**Timesheets and payroll**
- Hours and pay for any dates, by location, person, job and worker type, with an Excel download.
- Corrections never overwrite a punch: both stay visible, with who, when and why.
- A forgotten clock-out is closed automatically and pays nothing until a manager fixes it.

**Employee portal** (Google sign-in): next shift, schedule and hours, on any device.

**Setup**: locations, departments and jobs, worker types, pay rates, import from Excel or CSV, who can see and change what, and a log of every change.

## Make it yours

- **Name:** asked on the first page, changed in Settings.
- **Logo:** replace [public/logo.svg](public/logo.svg) and the text in [src/app/logo.tsx](src/app/logo.tsx). The tab icons are `src/app/icon.png` and `src/app/apple-icon.png`; the faint clock in the background is `public/clock.svg`.
- **Colours:** the list at the top of [src/app/globals.css](src/app/globals.css).
- **Your kinds of staff:** Settings > Worker types. Each has its own ID name, usual weekly hours, and whether it goes in the payroll file.
- **Rounding, overtime threshold, automatic clock-out, how long photos are kept:** Settings.

## Use it for real, with SQLite

On a computer that stays on:

```bash
npm install
npm run setup
npm run build
npm start -- -H 127.0.0.1 -p 3000
```

1. **HTTPS is required.** Browsers only allow the kiosk camera and the sign-in cookies on a secure address, so `http://192.168.x.x` on another device won't work. Put a web server in front. With [Caddy](https://caddyserver.com) the whole setting is:

   ```
   clock.example.com {
     reverse_proxy 127.0.0.1:3000
   }
   ```

2. **Keep it running** with your system's service manager (systemd, a Windows service, pm2). Run one copy of the app only.
3. **Google sign-in** (needed for the employee portal; staff can have a password instead): in Google Cloud, create an OAuth client of type **Web application** with the redirect address `https://clock.example.com/api/auth/google/callback`. Put `APP_URL`, `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` in `.env.local` and restart. Only emails a manager has added can get in.
4. **Backups:** once a day the app checks the records and saves a copy of the database in `BACKUP_PATH`. Put that on another disk, and also copy `PHOTOS_PATH`. Keep `PIN_PEPPER` from `.env.local` somewhere safe: without it no PIN works.
5. **Restore:** stop the app, replace `data/timeclock.db` with a copy from the backups, delete `timeclock.db-wal` and `timeclock.db-shm` next to it, and start. A "tamper" alert afterwards is expected, because the records now end earlier.
6. **Kiosk:** Kiosks > Add kiosk gives a one-time code. Open `/kiosk` on the tablet and type it.
7. **Forgotten password:** `npm run reset-password -- someone@example.com` on that computer.

The database is a normal SQLite file, one table per kind of record, so you can read it with any SQLite tool. Only read it: records are fingerprinted, and the daily check reports a change made around the app.

For Firebase, follow [docs/FIREBASE.md](docs/FIREBASE.md).

## Settings

All of them, with explanations, are in [.env.example](.env.example).

## Before you rely on it

- **Privacy:** the app stores names, contact details, pay rates and photos of your staff. Tell them, and check the rules where you are, above all about photos.
- **Pay rules:** hours over the weekly threshold are marked "check overtime". The app doesn't add the extra overtime pay. Daily overtime is a setting, off at first; other state or national rules, such as breaks, aren't covered. Check the numbers before paying anyone.
- **United States first:** the first page offers US time zones, and text messages only go to US numbers.
- **Spanish:** the kiosk text should be read by a native speaker.
- There is no warranty (see the license).

## For developers

Next.js 16, React 19, TypeScript, Tailwind CSS 4, zod, Luxon. SQLite is the one built into Node.

| Command | What it does |
|---|---|
| `npm run dev` | Development server on port 3030 |
| `npm run check` | Lint, types and unit tests |
| `npm run test:sqlite` | The unit tests on SQLite instead of in memory |
| `npx playwright install chromium`, then `npm run e2e` | Browser tests, on throwaway SQLite files |
| `npm run setup -- firebase`, then `npm run emulators` | Try Firebase on your computer with its emulator (needs Java) |

```
src/app/            Pages: kiosk, manager, portal (employees), login, setup, api
src/lib/hours.ts    All the hours maths, in one place
src/server/         The rules: access.ts (who may do what), kiosk, schedule, payroll, jobs, backup
src/server/db/      The data layer: client.ts (rules on every write), store.ts (what a database must do),
                    sqlite.ts, firestore.ts
e2e/                Browser tests
```

A few rules the code keeps to:
- The server sets every official time. Times are stored in UTC and shown in the organization's time zone.
- Punches and the audit log are only ever added to, and are linked by fingerprints.
- Every read and write goes through `src/server/access.ts`, and every server action checks its input.
- **Another database** (PostgreSQL, MySQL) needs one new file with the functions of `RawStore` in `store.ts`, and a line in `getDb()` in `client.ts`. Add it to the list in `store.test.ts`, which checks that it behaves like the others.

Pull requests are welcome. Please run `npm run check` and `npm run e2e` first, and never put real people's data in a test, a screenshot or an issue.

## License

[MIT](LICENSE): use it, change it and share it, also commercially.
