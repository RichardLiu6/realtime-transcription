import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import { canUseAiTerms, canUseLiveApi, emailsOf, getAccount, larkIdOf, sessionAccountId } from "@/lib/accounts";

export async function GET(request: NextRequest) {
  const token = request.cookies.get("auth_token")?.value;
  if (!token) {
    return NextResponse.json({ user: null }, { status: 401 });
  }

  const payload = await verifyToken(token);
  if (!payload) {
    return NextResponse.json({ user: null }, { status: 401 });
  }

  // The account's emails (the cookie's `email` is the account id)
  const id = sessionAccountId(payload);
  const account = id && id !== "guest" && id !== "admin" ? await getAccount(id).catch(() => null) : null;
  return NextResponse.json({
    user: {
      email: account ? (emailsOf(account)[0] ?? "") : payload.email,
      name: account?.name || payload.name,
      role: account ? (account.role === "admin" ? "admin" : undefined) : payload.role,
      lark: account ? !!larkIdOf(account) : false,
    },
    // Admin-granted features
    aiTerms: await canUseAiTerms(payload),
    // Reading meetings while recorded: the recording page sends its heartbeat
    liveApi: await canUseLiveApi(payload),
  });
}
