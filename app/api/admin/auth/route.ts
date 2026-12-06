import { NextRequest, NextResponse } from "next/server";
import { signToken, verifyToken } from "@/lib/auth";
import { getAccount, passwordAccount, sessionAccountId, setSession } from "@/lib/accounts";

// Admin page access: an account with the admin role (checked against the
// database, so taking the role away works within a day), or the password
// (kept as a way in when sign-in is broken; owner's call 2026-12-03). The
// password enters the owner's own account (chosen in the admin page, else
// the only admin account; owner's call 2026-12-05), or — none, or the
// database down — the old data-less "admin" session.
async function adminCookie(response: NextResponse) {
  const adminToken = await signToken({ isAdmin: true }, "24h");
  response.cookies.set("admin_token", adminToken, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    maxAge: 60 * 60 * 24,
    path: "/",
  });
}

export async function POST(request: NextRequest) {
  try {
    const { password, useAccount } = await request.json();

    if (useAccount === true) {
      const id = sessionAccountId(await verifyToken(request.cookies.get("auth_token")?.value ?? ""));
      const account = id && id !== "guest" && id !== "admin" ? await getAccount(id) : null;
      if (account?.role !== "admin") {
        return NextResponse.json({ error: "你的账号不是管理员" }, { status: 403 });
      }
      const response = NextResponse.json({ success: true });
      await adminCookie(response);
      return response;
    }
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (!adminPassword) {
      return NextResponse.json(
        { error: "管理员密码未配置" },
        { status: 500 }
      );
    }

    if (password !== adminPassword) {
      return NextResponse.json(
        { error: "密码错误" },
        { status: 401 }
      );
    }

    const response = NextResponse.json({ success: true });
    await adminCookie(response);
    const owner = await passwordAccount().catch((error) => {
      console.error("[admin] password account unreadable; signing in as admin:", error);
      return null;
    });
    if (owner) {
      await setSession(response, owner, "password");
      return response;
    }
    const authToken = await signToken({ email: "admin", name: "admin", role: "admin" }, "24h");
    response.cookies.set("auth_token", authToken, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 60 * 60 * 24, // 24 hours
      path: "/",
    });

    return response;
  } catch (err) {
    console.error("Admin auth error:", err);
    return NextResponse.json(
      { error: "服务异常" },
      { status: 500 }
    );
  }
}
