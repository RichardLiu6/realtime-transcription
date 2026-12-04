import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import { AccountError, getAccount, sessionAccountId, unlinkLogin } from "@/lib/accounts";
import { meetingsAvailable } from "@/lib/meetings/db";
import { ssoSecret } from "@/lib/larkSso";

// The signed-in account's ways to sign in (/settings/account). Adding one:
// an email through /api/auth/send-code + verify-code (purpose "link"), Lark
// through /api/auth/sso/start?link=1.
async function accountId(req: NextRequest): Promise<string | null> {
  const id = sessionAccountId(await verifyToken(req.cookies.get("auth_token")?.value ?? ""));
  return id && id !== "guest" && id !== "admin" ? id : null;
}

export async function GET(req: NextRequest) {
  const id = await accountId(req);
  if (!id) return NextResponse.json({ account: null }, { status: 401 });
  if (!meetingsAvailable()) return NextResponse.json({ account: null, available: false });
  try {
    const a = await getAccount(id);
    if (!a) return NextResponse.json({ account: null }, { status: 404 });
    return NextResponse.json({
      available: true,
      larkAvailable: !!ssoSecret(),
      account: { name: a.name, role: a.role, logins: a.logins.map((l) => ({ kind: l.kind, value: l.kind === "lark" ? "" : l.value })) },
    });
  } catch (error) {
    console.error("[account] read failed:", error);
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }
}

// DELETE {kind, value}: remove a way to sign in (not the last). Lark is
// removed by kind alone (its id isn't shown).
export async function DELETE(req: NextRequest) {
  const id = await accountId(req);
  if (!id) return NextResponse.json({ error: "signed_out", code: "signed_out" }, { status: 401 });
  const { kind, value } = await req.json().catch(() => ({}));
  if (kind !== "email" && kind !== "lark") return NextResponse.json({ error: "bad request" }, { status: 400 });
  try {
    const a = await getAccount(id);
    const target = kind === "lark" ? a?.logins.find((l) => l.kind === "lark")?.value : typeof value === "string" ? value.trim().toLowerCase() : "";
    if (!a || !target) return NextResponse.json({ error: "not_found", code: "not_found" }, { status: 404 });
    await unlinkLogin(id, kind, target);
    return NextResponse.json({ success: true });
  } catch (error) {
    if (error instanceof AccountError) return NextResponse.json({ error: error.code, code: error.code }, { status: 409 });
    console.error("[account] unlink failed:", error);
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }
}
