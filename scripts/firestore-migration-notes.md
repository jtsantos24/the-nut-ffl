# Firestore passcode lockdown: migration notes

Status: PREPARED ONLY. Nothing here has been merged, deployed, or published.
Every step that publishes rules, deploys site code, or edits data needs Josef's own yes.

## Why
`faab_members/{ownerId}` is publicly readable and stores each team's `passcodeHash`.
The same hash is also stored on public `faab_wagers`, `proposals` and `proposals/*/votes` docs.
The rules accept a write when the submitted hash equals the stored hash, so anyone who reads a
hash can bet, post, vote or chat as that team.

Backup taken 2026-12-29 (read-only, public REST reads): `/workspace/nut-firestore-backup/backup-2026-12-29.json`
Live rules snapshot: `/workspace/nut-firestore-backup/live-firestore-2026-12-29.rules`

| Collection | Docs | Docs carrying passcodeHash |
|---|---|---|
| faab_members | 12 | 12 |
| faab_wagers | 31 | 31 |
| gotw_picks | 14 | 0 |
| proposals | 1 | 1 |
| proposals/UTdLrIgbIZPpVNhr7JDF/votes | 4 | 4 |
| chat_messages | 0 | 0 |
| faab_line_overrides | 0 | 0 |

(The Nov 11 draft counted 26 wagers; there are 31 now. Re-count right before step 6.)

## Design
- `faab_members/{ownerId}` keeps only `{team}`.
- `faab_member_secrets/{ownerId}` holds `{passcodeHash}`; `allow read: if false`.
- Each authenticated write is one atomic `writeBatch`:
  - `faab_write_proofs/{uuid}` = `{ownerId, passcodeHash}` (never readable), and
  - the public doc with `proofId` and **no** `passcodeHash`.
- Rules accept the public doc only if the proof created in the same commit names that owner and
  carries the correct secret hash (`getAfter`), and the proof id did not already exist
  (`!exists`). The `!exists` check is an addition to the Nov 11 draft: `proofId` is visible on
  public docs, so without it anyone could copy an old proofId and write as that team.
- There is no separate login in `index.html`. The passcode is only checked when a bet, proposal,
  vote or chat message is written, and Firestore does that check, not the browser. So the batch
  write is the verification: committed = right passcode, `permission-denied` = wrong passcode.
  The existing "remember passcode on this device" cache keeps working unchanged.

## Files
- `firestore.rules`: final locked-down rules.
- `firebase.json` / `.firebaserc`: rules path, project `nut-league-faab`.
- `scripts/firestore-rules-migration-step1-temp.rules`: live rules + temporary copy rule for secrets.
- `scripts/firestore-rules-migration-step3-compat.rules`: accepts BOTH the old client
  (`passcodeHash` on the doc, checked against the secret) and the new client (proof batch).
- `index.html`: new client.

## Why the order differs from the Nov 11 draft
The draft deployed the new JS (step 3) before the final rules (step 4). The new JS sends no
`passcodeHash`, and the live rules require one, so every bet, proposal, vote and chat message
would be rejected between those two steps. The order below publishes a compatibility ruleset
first, so old and new clients both work during the switch. It also keeps the old public hashes
in place until the end, so rollback stays possible.

## Safe migration order (zero downtime)
0. Confirm the backup above is current (re-export if anything changed). Have the live rules
   snapshot ready for rollback.
1. **Temporary copy rule.** Publish `scripts/firestore-rules-migration-step1-temp.rules`.
   It is the current live rules plus a create-only rule for `faab_member_secrets` that only
   accepts a hash equal to that team's current `faab_members` hash. Nothing else changes.
2. **Copy the 12 hashes.** From the browser console on the live site, for each
   `faab_members/{ownerId}`, create `faab_member_secrets/{ownerId}` = `{passcodeHash}` with the
   same hash (Console UI or a short script). Confirm 12 secret docs exist. They cannot be read
   back by clients; check the count in the Firebase Console.
3. **Compatibility rules.** Publish `scripts/firestore-rules-migration-step3-compat.rules`.
   Old clients keep working (their `passcodeHash` is now checked against the secret). New
   clients also work. This replaces the step 1 rules, so the temporary copy rule is gone.
4. **Merge and deploy the new JS.** Merge this PR (only with Josef's yes) and wait for the
   GitHub Pages build. Browsers with the old page still open keep working under the compat rules.
5. **Final rules.** Once Pages serves the new `index.html`, publish `firestore.rules`
   (`firebase deploy --only firestore:rules`, or paste into the Console). From here, writes that
   carry `passcodeHash` are rejected, so any tab still running the old page must be reloaded.
6. **Strip old hashes.** In the Firebase Console, delete the `passcodeHash` field from the
   12 `faab_members`, 31 `faab_wagers`, 1 proposal and 4 votes (counts as of 2026-12-29).
   Rules cannot hide a field inside a readable doc, so this step is what actually removes the
   public hashes.
7. **Smoke test.**
   - Right passcode: bet, proposal, vote (and vote change), chat message all succeed.
   - Wrong passcode: each is rejected with "Incorrect passcode".
   - Public reads of `faab_members`, `faab_wagers`, `proposals`, votes show no `passcodeHash`.
   - Reads of `faab_member_secrets/*` and `faab_write_proofs/*` return permission-denied.
   - A new public doc carrying a copied old `proofId` without a fresh proof is rejected.
8. **Recommended:** rotate all 12 team passcodes, because the old hashes were public and
   unsalted SHA-256 of a 6-character code is cheap to brute-force. Rotation currently means
   deleting and recreating docs in the Console (client updates are denied).

## Rollback
- Before step 6: republish `live-firestore-2026-12-29.rules` and revert `index.html` to the
  previous commit. Old hashes are still on `faab_members`, so the old client works again.
- After step 6: the old rules can no longer verify passcodes, because `faab_members` has no
  hash. Restore hashes from the backup first, or stay on the new rules.

## Known limits (unchanged by this PR)
- `faab_line_overrides` still allows unauthenticated writes.
- Wager settlement updates are still unauthenticated (any visitor's browser settles pending bets).
- `faab_member_secrets` create is open for any ownerId that has no secret yet (write-once).
  After step 2 all 12 exist, so this only matters for a future new team.
- Passcodes are still unsalted SHA-256.
