import { NextResponse } from "next/server";

// Round-trip probe for the connection check (/diagnose): no database, no
// upstream call — only the network between the browser and Vercel
export const dynamic = "force-dynamic";

export function GET() {
  return NextResponse.json(
    { ok: true, region: process.env.VERCEL_REGION || "", t: Date.now() },
    { headers: { "Cache-Control": "no-store" } }
  );
}
