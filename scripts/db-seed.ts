// Loads the LifeCheck demo data into Supabase (wipes the tables first).
//
//   npm run db:seed
//
// Needs SUPABASE_URL and SUPABASE_SECRET_KEY in .env, and the tables from
// supabase/schema.sql (run it once in the Supabase SQL editor).
import "../server/env.ts";
import { dbConfig, dbEnabled, getState, seedDemo } from "../server/db.ts";

if (!dbEnabled()) {
  console.error("Set SUPABASE_URL and SUPABASE_SECRET_KEY in .env first (Supabase dashboard > Project Settings > API Keys).");
  process.exit(1);
}
if (/^sb_publishable_/.test(dbConfig.key) || /"role":"anon"/.test(Buffer.from(dbConfig.key.split(".")[1] ?? "", "base64url").toString())) {
  console.error("SUPABASE_SECRET_KEY is the public (publishable/anon) key. Use a *secret* key (sb_secret_...) from Project Settings > API Keys.");
  process.exit(1);
}
try {
  await seedDemo();
  const s = await getState();
  if (s.db !== "supabase") throw new Error("unexpected state");
  console.log(`Seeded ${dbConfig.url}:`);
  console.log(`  ${s.pensioners.length} pensioners, ${s.agents.length} agents, ${s.verifications.length} verifications`);
  console.log(`  ${s.ussd.bookings.length} USSD bookings, ${s.ussd.reports.length} reports, ${s.sms.length + s.ussd.sms.length} SMS`);
} catch (e) {
  console.error(`Seeding failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
}
