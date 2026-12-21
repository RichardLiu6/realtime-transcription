import { NextRequest, NextResponse } from "next/server";
import { liveMeetings } from "@/lib/meetings/repo";
import { serverError } from "@/lib/meetings/guard";
import { apiUser } from "@/lib/apiAuth";

// API (personal token): the meetings being recorded right now — the user's
// own and those shared with them — newest first. Read one with
// /api/v1/meetings/<id>, then ?since=<cursor> for what was said after.
export async function GET(req: NextRequest) {
  const u = await apiUser(req);
  if ("response" in u) return u.response;
  try {
    return NextResponse.json({ meetings: await liveMeetings(u.email) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serverError("api live", error);
  }
}
