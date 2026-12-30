#!/usr/bin/env node
import { createRequire } from "module";

const require = createRequire(import.meta.url);
const admin = require("firebase-admin");
const { backfillFaabAccounts } = require("../lib/accounts.js");
const sleeper = require("../lib/sleeper.js");

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const seasonIdx = args.indexOf("--season");
const season = seasonIdx !== -1 && args[seasonIdx + 1] ? args[seasonIdx + 1] : sleeper.DEFAULT_SEASON;
const projectIdx = args.indexOf("--project");
const projectId = projectIdx !== -1 && args[projectIdx + 1] ? args[projectIdx + 1] : (process.env.GCLOUD_PROJECT || "nut-league-faab");

if (!admin.apps.length) {
  admin.initializeApp({ projectId });
}

const db = admin.firestore();
const result = await backfillFaabAccounts(db, { season, dryRun });
console.log(JSON.stringify(result, null, 2));
