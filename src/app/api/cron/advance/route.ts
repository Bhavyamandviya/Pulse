import { connection } from "next/server";
import { advanceData } from "@/lib/seed/advance";

export const maxDuration = 60;

// Called once a day by Vercel Cron (vercel.json). It needs no secret: it takes no input, can only add
// the fixed batch for days that have already passed, and does nothing once those are stored.
export async function GET() {
  await connection();
  try {
    return Response.json(await advanceData({ budgetMs: 40_000 }));
  } catch (err) {
    console.error("[advance]", err);
    return Response.json({ error: "Could not add the latest days." }, { status: 500 });
  }
}
