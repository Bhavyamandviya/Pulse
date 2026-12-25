// Add the days that have passed since the seed ends (see src/lib/seed/advance.ts).
//   npm run db:advance
import { config as loadEnv } from "dotenv";
loadEnv({ path: [".env.local", ".env"], quiet: true });

async function main() {
  const { advanceData } = await import("../src/lib/seed/advance");
  const { db } = await import("../src/lib/db");
  const r = await advanceData();
  console.log(r.days ? `Added ${r.events} events for ${r.days} days, through ${r.upTo}.` : "Already up to date.");
  await db().$disconnect();
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
