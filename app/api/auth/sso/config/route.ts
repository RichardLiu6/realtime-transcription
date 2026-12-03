import { NextResponse } from "next/server";
import { ssoSecret } from "@/lib/larkSso";

// The login page shows 用 Lark 登录 only when the platform login is set up
export async function GET() {
  return NextResponse.json({ available: !!ssoSecret() }, { headers: { "Cache-Control": "no-store" } });
}
