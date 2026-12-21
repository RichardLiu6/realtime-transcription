import { NextRequest, NextResponse } from "next/server";
import { liveMeetings } from "@/lib/meetings/repo";
import { serverError } from "@/lib/meetings/guard";
import { apiUser, liveForbidden } from "@/lib/apiAuth";
import { liveApiAllowed } from "@/lib/accounts";

// API (personal token): the meetings being recorded right now — the user's
// own and those shared with them — newest first. Read one with
// /api/v1/meetings/<id>, then ?since=<cursor> for what was said after.
export async function GET(req: NextRequest) {
  const u = await apiUser(req);
  if ("response" in u) return u.response;
  // An admin switches it on per account (admin page → 用户 → 实时读取)
  if (!(await liveApiAllowed(u.email))) return liveForbidden();
  try {
    return NextResponse.json({ meetings: await liveMeetings(u.email) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return serverError("api live", error);
  }
}

