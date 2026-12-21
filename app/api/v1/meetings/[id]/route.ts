import { NextRequest, NextResponse } from "next/server";
import { accessOf, getMeeting } from "@/lib/meetings/repo";
import { serverError } from "@/lib/meetings/guard";
import { meetingMarkdown, meetingText } from "@/lib/meetings/exportMeeting";
import { MEETING_ID_PATTERN } from "@/lib/meetings/types";
import { apiUser, liveForbidden, sinceTooSoon, sinceTooSoonResponse } from "@/lib/apiAuth";
import { isAdminAccount, liveApiAllowed } from "@/lib/accounts";

// API (personal token): one meeting (owner or shared with), as JSON (with
// every sentence) or ?format=md / txt. While it is being recorded (`live`),
// ?since=<cursor> (JSON) returns only the sentences added or changed after
// an earlier read, with the new cursor: read when needed (at most once every
// 30 s per token except for admins; the recording page saves every 30 s).
// `since` needs the admin's 实时读取 switch.
export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const u = await apiUser(req);
  if ("response" in u) return u.response;
  const { id } = await params;
  const notFound = NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!MEETING_ID_PATTERN.test(id)) return notFound;
  try {
    const access = await accessOf(id, u.email);
    if (!access) return notFound;
    const sinceParam = req.nextUrl.searchParams.get("since");
    const since = sinceParam === null ? undefined : Number(sinceParam);
    if (since !== undefined && !(Number.isSafeInteger(since) && since >= 0)) {
      return NextResponse.json({ error: "since must be a cursor from an earlier read (a whole number ≥ 0)" }, { status: 400 });
    }
    const format = req.nextUrl.searchParams.get("format");
    if (since !== undefined && format) {
      return NextResponse.json({ error: "since works with JSON only (leave out format)" }, { status: 400 });
    }
    if (since !== undefined && !(await liveApiAllowed(u.email))) return liveForbidden();
    // On demand: once every 30 s per token, except for admins
    if (since !== undefined && !(await isAdminAccount(u.email)) && (await sinceTooSoon(u.tokenId))) {
      return sinceTooSoonResponse();
    }
    const meeting = await getMeeting(id, u.email, access, since);
    if (!meeting) return notFound;
    const headers = { "Cache-Control": "no-store" };
    if (format === "md" || format === "txt") {
      return new NextResponse(format === "md" ? meetingMarkdown(meeting) : meetingText(meeting), {
        headers: { ...headers, "Content-Type": `text/${format === "md" ? "markdown" : "plain"}; charset=utf-8` },
      });
    }
    return NextResponse.json({ meeting }, { headers });
  } catch (error) {
    return serverError("api get", error);
  }
}
