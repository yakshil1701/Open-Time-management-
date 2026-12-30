# Running Staff Timeclock on Firebase

How to set up, deploy and look after the app on **your own** Firebase project. Google bills you for what you use; the authors of this app never see your data.

The setup: the app runs on **Firebase App Hosting** (Next.js on Cloud Run), data is in **Cloud Firestore**, kiosk photos and the daily tamper-check record are in two private **Cloud Storage** buckets, and **Cloud Scheduler** runs the background jobs. The kiosk is a tablet with the kiosk page open; managers and employees use a browser.

Contents:
1. [What you need](#1-what-you-need)
2. [Create the project](#2-create-the-project)
3. [Firestore, backups and buckets](#3-firestore-backups-and-buckets)
4. [Secrets and settings](#4-secrets-and-settings)
5. [Deploy](#5-deploy)
6. [Background jobs (Cloud Scheduler)](#6-background-jobs-cloud-scheduler)
7. [First start](#7-first-start)
8. [Set up the kiosk (iPad)](#8-set-up-the-kiosk-ipad)
9. [Everyday care](#9-everyday-care)
10. [When something goes wrong](#10-when-something-goes-wrong)
11. [Restoring data](#11-restoring-data)
12. [Reference](#12-reference)

In the commands below, replace `PROJECT` with the Firebase project id and `APP` with the app's address (for example `clock.example.com`). The region is `us-east4` throughout; pick one near you and use it everywhere.

---

## 1. What you need

- A Google account with **Owner** on a new Firebase project.
- The **Blaze** (pay as you go) plan on that project. App Hosting, Cloud Scheduler and backups need it. A budget alert is set up in step 2.
- On your computer: Node.js 24, the Firebase CLI (`npm install -g firebase-tools`) and the Google Cloud CLI (`gcloud`). Sign in to both: `firebase login` and `gcloud auth login`.
- Your own copy of this repository on GitHub. A fork of a public repository is public, so for a private copy make a new private repository and push the code there.
- A tablet with a front camera (made for an iPad with iPadOS 16 or newer), on a stand with a charger.

## 2. Create the project

1. In the Firebase console, **Add project**, name it (for example `my-timeclock`). Analytics isn't needed.
2. **Upgrade** to Blaze.
3. Google Cloud console > Billing > **Budgets & alerts**: a monthly budget (for example $20) with email alerts at 50%, 90% and 100%.
4. In the repository folder: `cp .firebaserc.example .firebaserc` and put the project id in it.
5. Turn on the services the app uses:

   ```bash
   gcloud config set project PROJECT
   gcloud services enable firestore.googleapis.com storage.googleapis.com cloudscheduler.googleapis.com secretmanager.googleapis.com firebaseapphosting.googleapis.com
   ```

## 3. Firestore, backups and buckets

1. **Firestore database** (Native mode):

   ```bash
   gcloud firestore databases create --location=us-east4 --type=firestore-native
   ```

2. **Point-in-time recovery** (any moment of the last 7 days can be read back) and **daily backups** kept 14 weeks:

   ```bash
   gcloud firestore databases update --database="(default)" --enable-pitr
   gcloud firestore backups schedules create --database="(default)" --recurrence=daily --retention=14w
   ```

3. **Rules and indexes.** The rules refuse every browser; only the app's server reads and writes:

   ```bash
   firebase deploy --only firestore:rules,firestore:indexes
   ```

   Indexes take a few minutes to build. Firebase console > Firestore > Indexes shows when they're ready.

4. **Two private buckets**: one for kiosk photos, one for the daily tamper-check record (the "anchor"). The anchor bucket keeps every version, so an old record can't be quietly replaced:

   ```bash
   gcloud storage buckets create gs://PROJECT-timeclock-photos --location=us-east4 --uniform-bucket-level-access --public-access-prevention
   gcloud storage buckets create gs://PROJECT-timeclock-anchors --location=us-east4 --uniform-bucket-level-access --public-access-prevention
   gcloud storage buckets update gs://PROJECT-timeclock-anchors --versioning
   ```

   Optional, stronger: a retention policy on the anchor bucket (`--retention-period=400d`), so nobody can delete an anchor for 400 days, not even an owner.

## 4. Secrets and settings

1. **Secrets** (stored in Secret Manager; App Hosting reads them at run time). The CLI asks for each value and offers to give App Hosting access: say yes.

   ```bash
   openssl rand -hex 32    # make a value for the PIN secret
   firebase apphosting:secrets:set timeclock-pin-pepper
   openssl rand -hex 32    # another, for the jobs secret
   firebase apphosting:secrets:set timeclock-jobs-secret
   firebase apphosting:secrets:set timeclock-google-client-secret
   ```

   **Keep a copy of the PIN secret** somewhere safe (a password manager). Without it, no PIN works, even after a restore.

2. **Google sign-in.** Google Cloud console > APIs & Services > Credentials > **Create credentials > OAuth client ID**, type **Web application**:
   - Authorized JavaScript origin: `https://APP`
   - Authorized redirect URI: `https://APP/api/auth/google/callback`

   Put the client secret in `timeclock-google-client-secret` (above) and the client id in `apphosting.yaml`.

3. **apphosting.yaml**: fill in every value marked `CHANGE ME`: `APP_URL`, both bucket names and `GOOGLE_CLIENT_ID`. Commit and push.

4. **Permissions for the app.** App Hosting runs the app as a service account. Give it Firestore and the two buckets:

   ```bash
   SA=firebase-app-hosting-compute@PROJECT.iam.gserviceaccount.com
   gcloud projects add-iam-policy-binding PROJECT --member=serviceAccount:$SA --role=roles/datastore.user
   gcloud storage buckets add-iam-policy-binding gs://PROJECT-timeclock-photos --member=serviceAccount:$SA --role=roles/storage.objectAdmin
   gcloud storage buckets add-iam-policy-binding gs://PROJECT-timeclock-anchors --member=serviceAccount:$SA --role=roles/storage.objectCreator
   gcloud storage buckets add-iam-policy-binding gs://PROJECT-timeclock-anchors --member=serviceAccount:$SA --role=roles/storage.objectViewer
   ```

   The anchor bucket only gets "create" and "view": the app can add an anchor but never change or delete one.

## 5. Deploy

```bash
firebase apphosting:backends:create --project PROJECT
```

Choose the region, connect GitHub and pick your repository, root directory `/`, live branch `main`. Say **yes** to automatic rollouts: every push to `main` then goes live. Work on a branch and merge when the tests pass (GitHub > **Actions**).

If a rollout breaks something: App Hosting > Rollouts > roll back to the previous one.

**Your own domain:** App Hosting > the backend > Settings > **Add custom domain**, enter `APP`, and add the DNS records it shows at your DNS provider. HTTPS is set up automatically once the records are found.

## 6. Background jobs (Cloud Scheduler)

The app's jobs (automatic clock-out after 16 hours, long-shift alerts, and once a day the tamper check and photo clean-up) run when Cloud Scheduler calls `/api/jobs`. Every 15 minutes is enough: an automatic clock-out is stamped at the exact limit whenever the job runs, and alerts arrive within 15 minutes.

```bash
gcloud scheduler jobs create http timeclock-jobs --location=us-east4 \
  --schedule="*/15 * * * *" --time-zone="America/New_York" \
  --uri="https://APP/api/jobs" --http-method=POST \
  --headers="Authorization=Bearer THE-JOBS-SECRET" --attempt-deadline=300s
```

Use the same value as `timeclock-jobs-secret`. Check it: Cloud Scheduler > `timeclock-jobs` > **Force run**; the result should be "Success".

## 7. First start

1. Open `https://APP`. The first visit shows **Set up**: the organization's name, time zone, and the owner's name, email and password (10+ characters). There is one worker type to start, **Employee**. Do this right after the first deploy, before anyone else opens the address.
2. Sign in as the owner. In **Settings**:
   - Check the week start, overtime, automatic clock-out and photo retention rules.
   - Add your locations.
   - **Worker types**: add any others (Security guard, Contractor...) with their ID name ("Employee ID"), usual weekly hour limit, whether they can use the portal, and whether they go in the payroll Excel file.

   In **Staff access**, add managers (Google only, or with a password).
3. Add departments and jobs, then people (one by one, or **Import from Excel or CSV**; location, job and pay can be picked on the page for everyone in the file, and an optional `type` column picks the worker type).

## 8. Set up the kiosk (iPad)

1. On the manager screens, **Kiosks > Add kiosk**. Note the 8-character setup code (valid 30 minutes, single use).
2. On the iPad, open `https://APP/kiosk` in Safari, type the code. The kiosk is registered.
3. Safari share button > **Add to Home Screen**, then open it from the home screen.
4. Settings > Accessibility > **Guided Access** on, so the iPad stays on the kiosk.
5. A lost or stolen iPad: **Kiosks > Remove**. It stops working at once.

## 9. Everyday care

- **Alerts** on the manager screens: automatic clock-outs, long shifts, and problems with the daily check ("tamper", "backup failed", "backup missing").
- **Daily check status**: the manager screens show when the last daily check ran. More than 2 days old means Cloud Scheduler isn't reaching the app (step 6).
- **Backups**: Firestore makes them by itself (step 3). Once a month, look in Firebase console > Firestore > Disaster recovery that the newest backup is from today or yesterday.
- **Costs**: Firebase console > Usage and billing. A small team usually stays within or near the free allowances; the budget alert (step 2) says if it doesn't.
- **Updates**: merge to `main`, and App Hosting rolls it out.

## 10. When something goes wrong

| What you see | What to do |
|---|---|
| Nobody can open the app | Firebase console > App Hosting: is the latest rollout failed? Roll back. Check the custom domain still shows "Connected". |
| Kiosk says "not registered" | Safari's data was cleared. **Kiosks > New setup code** and type it on the iPad. |
| Kiosk says "saved on this iPad" | The iPad is offline. Punches are kept and sent when it's back online. Check the Wi-Fi. |
| Google sign-in fails | The redirect URI must be exactly `https://APP/api/auth/google/callback`, and `APP_URL` in apphosting.yaml must match. |
| Someone forgot their password (even the owner) | From a computer signed in to `gcloud` with access to the project: `gcloud auth application-default login`, then `DATABASE=firebase GCLOUD_PROJECT=PROJECT npm run reset-password -- their@email`. It prints a temporary password and signs them out everywhere. |
| "Daily check isn't set up" alert | `ANCHOR_BUCKET` is missing in apphosting.yaml, or the app can't write to the bucket (step 4.4). |
| A "tamper" alert | Time records changed outside the app since yesterday (someone edited Firestore directly). Don't fix anything by hand. Keep all backups, note the time, and look at Cloud Logging > Data Access logs for Firestore to see who changed what. |

## 11. Restoring data

Firestore restores into a **new** database, so the live data is never overwritten by accident.

- **A mistake in the last 7 days** (point-in-time recovery): read the data as it was at a moment and export it, then restore that into a new database:

  ```bash
  gcloud firestore export gs://PROJECT-timeclock-anchors/restore-YYYYMMDD --snapshot-time=2026-11-12T07:30:00Z
  ```

- **From a daily backup**:

  ```bash
  gcloud firestore backups list --location=us-east4
  gcloud firestore databases restore --source-backup=projects/PROJECT/locations/us-east4/backups/BACKUP_ID --destination-database=restored
  ```

  To switch the app to the restored database, set `FIRESTORE_DATABASE_ID=restored` in apphosting.yaml and roll out. The PIN secret must be the same as before, or no PIN works.

After a restore the daily check compares against the last anchor and may raise a "tamper" alert, because the restored data ends earlier. That's expected; it says the data isn't what it was yesterday.

## 12. Reference

| Setting | Where | Purpose |
|---|---|---|
| `DATABASE` | apphosting.yaml | `firebase` |
| `APP_URL` | apphosting.yaml | The public address, for Google sign-in |
| `PHOTOS_BUCKET` | apphosting.yaml | Private bucket for kiosk photos |
| `ANCHOR_BUCKET` | apphosting.yaml | Private bucket for the daily tamper-check record |
| `PIN_PEPPER` | Secret `timeclock-pin-pepper` | Secret mixed into PIN hashes. Keep a copy |
| `JOBS_SECRET` | Secret `timeclock-jobs-secret` | What Cloud Scheduler sends to `/api/jobs` |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | apphosting.yaml / secret | Google sign-in |
| `FIRESTORE_DATABASE_ID` | apphosting.yaml (optional) | A database other than `(default)`, e.g. after a restore |
| `TWILIO_*` | apphosting.yaml (optional) | Text messages for long-shift alerts |

What's where in Firestore: one collection per kind of record (`employees`, `punches`, `auditLog`, `scheduledShifts`...), plus `_unique` (keeps PINs, emails and IDs unique) and `_chains` (the newest fingerprint of each tamper-evident chain). Never edit any of them in the console: punches and the audit log are fingerprinted, and the daily check will report the change.
