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
| Firestore reads | ~2,200 / day (+2 per `placeBets` for lockout counters, +2 per cached-lines read for overrides/lock time) | 50,000 / day | **$0.00** |
| Firestore writes | ~40 / day | 20,000 / day | **$0.00** |
| Firestore storage | < 5 MB | 1 GiB | **$0.00** |
| Artifact Registry (2nd-gen images) | < 0.2 GB (with cleanup policy) | 0.5 GB / month | **$0.00** (or ~$0.02–$0.10 if unpruned) |

Lockout counters add about 2 reads per bet attempt and up to 2 writes per wrong passcode; line generation also downloads Sleeper's player list (about 15 MB, cached 10 minutes per instance) to compute Power Scores. Both stay far inside the free tier.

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
   node scripts/test-lines-parity.mjs
   node scripts/run-emulator-tests.mjs --e2e
   ```
4. **Rotate all 12 team passcodes before cutover (needs Josef's OK).** `placeBets` now accepts only the plaintext passcode, but older passcode hashes may have been visible in public Firestore docs or browser storage before the earlier lockdown, and the old client-write path (`faab_write_proofs`) still accepts a hash as proof. Until the passcodes are rotated, a leaked hash could still be used on the legacy path during the Step A window. Give each team a new passcode through the commissioner, update `faab_member_secrets/{ownerId}.passcodeHash`, and confirm each team can sign in with the new code. Do not rotate without Josef's explicit OK.
5. **Confirm the emulator hook is localhost-only.** The site on `main` (PR #9, `0df3856`) only honors `?sbtest=1&emuHost=...` when the page is served from localhost/127.0.0.1, and this branch applies the same localhost gate to `?sbserver=1` and to `getFunctionsBaseUrl()` in `sportsbook.js`. Check the deployed `index.html` contains the `sbLocalPage` guard before cutover.
6. **Pick a locked betting window.** Run the whole cutover while betting is locked (for example Tuesday morning PT after the week settles and before the next week's lines open). Between Step A and Step B the old `ec64c60` rules still allow direct client writes to `faab_wagers`, so a stale tab could write a spread directly while the same team also bets through `placeBets`, which is a double-spend window. Doing it while locked closes that window; still run Step B immediately after Step A.
7. Generate a strong admin secret (for `settleWeek`, `backfillAccounts`, `refreshLines`) and store its SHA-256 hash in Firestore `sportsbook_config/admin` (readable/writable by Admin SDK only):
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
5. Publish the week's lines and confirm they match the site:
   ```bash
   curl -s -X POST "https://us-west1-nut-league-faab.cloudfunctions.net/refreshLines" \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer $ADMIN_SECRET" \
     -d '{"season":"2026","week":17}' | jq '.lines.matchups[] | {teamAName, teamBName, spreadA, spreadB, mlA, mlB, totalLine}'
   ```
   Compare with the spreads shown on `https://www.thenutfriends.com/#betting`. Before this fix, Week 17 server lines differed (for example Lickety Splitz Squad showed -0.5 on the site but the server booked +2.5). The server now computes the same Power Score baseline as the site; `node scripts/test-lines-parity.mjs` checks this.
6. Flip `window.SPORTSBOOK_SERVER_MODE = true;` in `index.html`, commit, and merge/deploy GitHub Pages.
7. Wait `2 minutes for GitHub Pages to publish, then reload `https://www.thenutfriends.com/#betting` and confirm:
   - Spread, Moneyline, Over/Under, and League Props are selectable (no "Coming soon" lock).
   - The confirm dialog asks for the team passcode every time (server mode no longer uses the remembered passcode hash).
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

6. **Passcode checks:** a `placeBets` call that sends only a `passcodeHash` returns 403. `requestId` is required (400 if missing). Five wrong passcodes for one team within 15 minutes locks that team for 15 minutes (HTTP 429). An IP becomes suspicious after 40 wrong passcodes within 15 minutes across 3 or more different teams; for the next 15 minutes that IP blocks only teams that had 2 or more wrong passcodes from it. Other teams on the same shared network (for example family Wi-Fi), including a team with a single typo, can still bet. `requestId` is unique per team, so two different teams can use the same `requestId`. In server mode the site clears saved passcode hashes from browser storage and does not save new ones. Each placeBets selection must include expected, the line and odds the member saw: line and odds for spreads, totals, and props, and odds for moneylines (spreads and totals use +100). If any selection differs or omits these values, the whole slip is rejected with HTTP 409 line_moved and the current lines, and nothing is booked. A locked week returns failed-precondition with reason "betting_locked".

7. **Stat corrections:** if Sleeper corrects scores after settlement, re-run settlement with `force: true`. It re-evaluates already settled wagers, applies only the balance difference, and changes nothing when run again with the same scores:
   ```bash
   curl -s -X POST "https://us-west1-nut-league-faab.cloudfunctions.net/settleWeek" \
     -H "Content-Type: application/json" \
     -H "Authorization: Bearer $ADMIN_SECRET" \
     -d '{"season":"2026","week":16,"force":true}'
   ```
8. **Lock time:** betting closes every Thursday at **4:20 PM America/Los_Angeles** (before Thursday kickoff, for example 5:15 PM PT in Week 17), both before and after the November DST change. Confirm the site shows 4:20 PM PT. If any lines were published earlier, the server re-reads the current lock time on every bet.

---

## 6. Rollback Plan

If anything goes wrong after Step A or Step B:

0. **Pause scheduled settlement first** if server-settled results must stop changing: delete or pause `settleWeekScheduled` (Firebase Console -> Functions, or `npx firebase-tools functions:delete settleWeekScheduled --region us-west1 --project nut-league-faab`). Otherwise it keeps settling on Tuesdays at 3:00 AM PT while the site is back on client settlement.
1. **Restore previous Firestore rules** (re-enables direct-write spreads immediately). Note: the `ec64c60` rules have no rules for `faab_market_wagers`, `faab_accounts`, or `sportsbook_lines`, so client reads of those collections return **403**. ML / O/U / prop wagers placed while server mode was on stay stored but are not visible on the site, and server balances are not shown; reconcile those wagers by hand before or after rollback.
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
4. All existing `faab_wagers` documents remain intact and readable. `faab_market_wagers` documents remain stored, but the `ec64c60` rules deny client reads of them (see step 1).
5. Bets placed through `placeBets` after cutover already reduced `faab_accounts`; the legacy client balance does not read `faab_accounts`, so check team balances after rollback.

---

## 7. Follow-ups (not in this PR)

- **Firebase App Check** for `placeBets`: not added. Enforcing it needs App Check registration and a provider (reCAPTCHA) set up in the Firebase Console, which is a settings change, and it would add a client SDK dependency. The per-owner and per-IP lockouts above limit passcode guessing without Console changes.
- Passcode rotation (prerequisite 4) is still Josef's decision.
