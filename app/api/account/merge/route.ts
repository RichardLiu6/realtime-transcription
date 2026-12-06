import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import { AccountError, confirmMerge, mergeSummary, sessionAccountId } from "@/lib/accounts";
import { publicOrigin } from "@/lib/larkSso";

// A sign-in the user proved belongs to another account (lib/accounts.ts
// pendingMerge): GET ?token= shows what that account holds, POST {token}
// merges it into the signed-in account. Only for the account that asked.
async function signedIn(req: NextRequest): Promise<string | null> {
  const session = await verifyToken(req.cookies.get("auth_token")?.value ?? "");
  const id = sessionAccountId(session);
  return !id || session?.role === "guest" || id === "guest" || id === "admin" ? null : id;
}

export async function GET(req: NextRequest) {
  const id = await signedIn(req);
  if (!id) return NextResponse.json({ code: "signed_out" }, { status: 401 });
  const summary = await mergeSummary(req.nextUrl.searchParams.get("token") ?? "", id).catch(() => null);
  if (!summary) return NextResponse.json({ code: "merge_expired" }, { status: 404 });
  return NextResponse.json({ summary }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(req: NextRequest) {
  // Only this site's own page: it moves another account's data into this one
  const origin = req.headers.get("origin");
  const fetchSite = req.headers.get("sec-fetch-site");
  if (
    !req.headers.get("content-type")?.toLowerCase().startsWith("application/json") ||
    (origin && origin !== publicOrigin(req)) ||
    (fetchSite && fetchSite !== "same-origin")
  ) {
    return NextResponse.json({ code: "forbidden" }, { status: 403 });
  }
  const id = await signedIn(req);
  if (!id) return NextResponse.json({ code: "signed_out" }, { status: 401 });
  const body = (await req.json().catch(() => null)) as { token?: unknown } | null;
  const token = typeof body?.token === "string" ? body.token : "";
  try {
    const r = await confirmMerge(token, id);
    if (!r) return NextResponse.json({ code: "merge_expired" }, { status: 404 });
    return NextResponse.json({ success: true, merged: r.merged });
  } catch (error) {
    if (error instanceof AccountError) return NextResponse.json({ code: error.code }, { status: 409 });
    console.error("[accounts] merge failed:", error);
    return NextResponse.json({ code: "generic" }, { status: 503 });
  }
}
