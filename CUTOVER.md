# Nut League Sportsbook — Server Mode Cutover Runbook

This runbook covers upgrading Firebase project `nut-league-faab` to the pay-as-you-go (Blaze) plan and cutting over the Sportsbook to server-enforced Cloud Functions (`placeBets`, `settleWeek`, `settleWeekScheduled`, `backfillAccounts`, `refreshLines`) with locked Firestore rules.

> **Do not run these commands until Josef has upgraded `nut-league-faab` to Blaze and explicitly approved the cutover.** Ideally perform cutover **after the current NFL week settles** (Tuesday morning PT) so no mid-week bets are in flight.

---

## 1. Prerequisites (Josef in Firebase Console)

1. Open the Firebase Console usage/billing page:
   https://console.firebase.google.com/project/nut-league-faab/usage/details
2. Click **Modify plan** -> select **Blaze (pay as you go)** -> attach a billing account / card.
3. **Set a Budget Alert** immediately in Google Cloud Billing:
   - Open **Billing -> Budgets & alerts** for the linked billing account.
   - Create a monthly budget of **$5.00** with email alerts at **50% ($2.50)**, **90% ($4.50)**, and **100% ($5.00)**.
4. Note on 2nd-gen Cloud Functions deployment requirements:
   - Firebase CLI automatically enables **Cloud Functions API**, **Cloud Run API**, **Cloud Build API**, **Artifact Registry API**, and **Eventarc / Cloud Scheduler APIs** on first deploy.
   - All functions in `functions/index.js` are configured with `minInstances: 0`, `maxInstances: 10`, `memory: "256MiB"`, `region: "us-west1"`, so idle cost is **$0**.
   - **Artifact Registry tip:** 2nd-gen deploys store container images in Artifact Registry (0.5 GB/month free tier). Set a 7-day cleanup policy on the `gcf-artifacts` repository in Cloud Console (or periodically prune old images) so storage stays within the free tier.

---

## 2. Cost Estimate (12-Team League)

Assumptions for a typical active NFL week (12 teams):
- **Bet placements:** ~40 slips/week (~3–4 slips per team) = **40 `placeBets` invocations/week** (~175/month).
  - Per `placeBets` invocation: ~3 Firestore reads (`faab_member_secrets`, `sportsbook_lines`, `faab_accounts`) + ~3–4 writes (`faab_accounts`, `sportsbook_requests`, 1–2 wager docs).
  - Weekly: ~120 reads, ~160 writes.
- **Line publishing:** 1 `sportsbook_lines/{season}_{week}` generation/week (on first bet or `refreshLines`) = ~15 reads + 1 write.
- **Weekly settlement (`settleWeekScheduled`):** 1 scheduled invocation/week (Tuesdays 3:00 AM PT) = ~4–5 invocations/month.
  - Per settlement: ~60 reads + ~100 writes (settling ~50 wagers + updating 12 `faab_accounts`).
- **Client page loads:** ~300 visits/week reading `faab_wagers`, `faab_market_wagers`, `faab_accounts`, `sportsbook_lines` (~30–60 docs each) = ~15,000 reads/week (~2,150 reads/day).

| Resource | Est. Usage (12 teams) | Blaze Free Tier | Expected Monthly Cost |
|---|---|---|---|
| Cloud Functions invocations | ~200 / month | 2,000,000 / month | **$0.00** |
| Cloud Functions GB-seconds | ~50 GB-s / month | 400,000 GB-s / month | **$0.00** |
| Cloud Scheduler jobs | 1 job (`settleWeekScheduled`) | 3 jobs / month | **$0.00** |
| Firestore reads | ~2,200 / day | 50,000 / day | **$0.00** |
| Firestore writes | ~40 / day | 20,000 / day | **$0.00** |
| Firestore storage | < 5 MB | 1 GiB | **$0.00** |
| Artifact Registry (2nd-gen images) | < 0.2 GB (with cleanup policy) | 0.5 GB / month | **$0.00** (or ~$0.02–$0.10 if unpruned) |

**Expected total monthly cost:** **$0.00/month** (well under 0.1% of every free-tier quota; worst-case pennies if old Cloud Build container images accumulate without a cleanup policy).

---

## 3. Pre-Checks (Before Any Deploy)

1. Authenticate Firebase CLI and select `nut-league-faab`:
   ```bash
   npx firebase-tools login
   npx firebase-tools use nut-league-faab
   ```
2. **Back up the currently deployed Firestore rules** and confirm they match `ec64c60`:
   ```bash
   mkdir -p backups
   # Fetch active ruleset from Firebase Console or REST API / CLI:
   # Option A (Firebase Console): Firestore -> Rules -> copy into backups/live-firestore-pre-cutover.rules
   # Option B (gcloud + curl):
   TOKEN=$(gcloud auth print-access-token)
   RULESET=$(curl -s -H "Authorization: Bearer $TOKEN" \
     "https://firebaserules.googleapis.com/v1/projects/nut-league-faab/releases/cloud.firestore" \
     | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.rulesetName);")
   curl -s -H "Authorization: Bearer $TOKEN" \
     "https://firebaserules.googleapis.com/v1/$RULESET" \
     | node -e "const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.source.files[0].content);" \
     > backups/live-firestore-pre-cutover.rules

   git show ec64c60:firestore.rules > backups/ec64c60.firestore.rules
   diff -u backups/ec64c60.firestore.rules backups/live-firestore-pre-cutover.rules
   ```
   - **Stop if `diff` shows unexpected differences.** Reconcile before proceeding.
3. Run the local emulator test suite one final time:
   ```bash
   node scripts/test-sportsbook-engine.mjs
   node scripts/run-emulator-tests.mjs
   ```
4. Generate a strong admin secret (for `settleWeek`, `backfillAccounts`, `refreshLines`) and store its SHA-256 hash in Firestore `sportsbook_config/admin` (readable/writable by Admin SDK only):
   ```bash
   ADMIN_SECRET=$(openssl rand -hex 32)
   # Save $ADMIN_SECRET in your password manager (never commit it to git).
   # Store its SHA-256 hash in sportsbook_config/admin:
   node -e '
     const crypto = require("crypto");
     const admin = require("./functions/node_modules/firebase-admin");
     admin.initializeApp({ projectId: "nut-league-faab" });
     const hash = crypto.createHash("sha256").update(process.env.ADMIN_SECRET).digest("hex");
     admin.firestore().collection("sportsbook_config").doc("admin").set({ secretHash: hash }).then(() => console.log("Saved admin secretHash"));
   '
   ```

---

## 4. Two-Step Zero-Downtime Cutover

The cutover is intentionally split into **Step A** and **Step B** so the existing direct-write spread path never breaks mid-rollout.

### Step A: Deploy Cloud Functions, Backfill Accounts, and Enable Server Mode in Client

1. Deploy **functions ONLY** (do NOT deploy `firestore.rules` yet — live rules stay at `ec64c60`):
   ```bash
   npm --prefix functions ci --omit=dev
   npx firebase-tools deploy --only functions --project nut-league-faab
   ```
2. Verify all 5 functions deployed to `us-west1`:
   - `placeBets`
   - `settleWeek`
   - `settleWeekScheduled` (Cloud Scheduler: `0 3 * * 2`, `America/Los_Angeles`)
   - `backfillAccounts`
   - `refreshLines`
3. Run `backfillAccounts` in **dry-run** mode first and compare every team's `available` balance to what the live site currently shows:
   ```bash
   curl -s -X POST "https://us-west1-nut-league-faab.cloudfunctions.net/backfillAccounts" \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer $ADMIN_SECRET" \
     -d '{"season":"2026","dryRun":true}' | jq '.accounts[] | {team, sleeperRemaining, openStake, settledNet, available}'
   ```
4. Once every team's numbers match, run `backfillAccounts` for real:
   ```bash
   curl -s -X POST "https://us-west1-nut-league-faab.cloudfunctions.net/backfillAccounts" \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer $ADMIN_SECRET" \
     -d '{"season":"2026","dryRun":false}'
   ```
5. Flip `window.SPORTSBOOK_SERVER_MODE = true;` in `index.html`, commit, and merge/deploy GitHub Pages.
6. Wait ~2 minutes for GitHub Pages to publish, then reload `https://www.thenutfriends.com/#betting` and confirm:
   - Spread, Moneyline, Over/Under, and League Props are selectable (no "Coming soon" lock).
   - Placing a small test bet with a valid passcode succeeds via `placeBets` and updates `faab_accounts`.

### Step B: Re-sync Accounts and Lock Firestore Rules

1. Re-run `backfillAccounts` once more (idempotent) to pick up any legacy spread bets placed during the brief Step A window:
   ```bash
   curl -s -X POST "https://us-west1-nut-league-faab.cloudfunctions.net/backfillAccounts" \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer $ADMIN_SECRET" \
     -d '{"season":"2026","dryRun":false}'
   ```
2. Deploy the locked `firestore.rules`:
   ```bash
   npx firebase-tools deploy --only firestore:rules --project nut-league-faab
   ```

---

## 5. Post-Cutover Smoke Tests

1. **Client reads succeed:** Open `https://www.thenutfriends.com/#betting` and `#props` on desktop and phone — verify Game Lines, League Props, balances, and Open/Settled history load cleanly with zero console errors.
2. **Direct client writes/settles are denied:** In browser DevTools or via Firestore REST without auth, verify:
   - `PATCH .../faab_wagers/<anyPendingId>` returns **403 Permission Denied**.
   - `PATCH .../faab_market_wagers/<anyPendingId>` returns **403 Permission Denied**.
   - `POST .../faab_accounts` returns **403 Permission Denied**.
3. **CORS enforcement:** Verify `POST https://us-west1-nut-league-faab.cloudfunctions.net/placeBets` with `Origin: https://evil.example` returns **403** and no `Access-Control-Allow-Origin` header.
4. **Non-sportsbook features unchanged:** Verify Proposals, Votes, Chat, and GOTW picks still work.
5. **Scheduled settlement registered:** Check Firebase Console -> Functions -> `settleWeekScheduled` shows schedule `0 3 * * 2` (`America/Los_Angeles`).

---

## 6. Rollback Plan

If anything goes wrong after Step A or Step B:

1. **Restore previous Firestore rules** (re-enables direct-write spreads immediately):
   ```bash
   cp backups/live-firestore-pre-cutover.rules firestore.rules
   npx firebase-tools deploy --only firestore:rules --project nut-league-faab
   ```
2. **Disable server mode on the site:** Set `window.SPORTSBOOK_SERVER_MODE = false;` in `index.html` and push to `main` (or revert the merge commit).
3. *(Optional)* Remove Cloud Functions if retiring server mode:
   ```bash
   npx firebase-tools functions:delete placeBets settleWeek settleWeekScheduled backfillAccounts refreshLines \
     --region us-west1 --project nut-league-faab --force
   ```
4. All existing `faab_wagers` and `faab_market_wagers` documents remain intact and readable in Firestore.
