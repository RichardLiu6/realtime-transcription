import { NextRequest, NextResponse } from "next/server";
import { verifyChallenge, verifyToken, hashOTP } from "@/lib/auth";
import { withinDailyLimit } from "@/lib/rateLimit";
import { AccountError, emailSignIn, linkLogin, sessionAccountId, setSession } from "@/lib/accounts";

const MAX_TRIES_PER_CODE = 5;
const MAX_TRIES_PER_EMAIL = 30;

export async function POST(request: NextRequest) {
  try {
    const { code, challengeToken } = await request.json();

    if (!code || !challengeToken) {
      return NextResponse.json(
        { error: "请输入验证码", code: "code_required" },
        { status: 400 }
      );
    }

    // Verify challenge token
    const payload = await verifyChallenge(challengeToken);
    if (!payload || !payload.email || !payload.otpHash) {
      return NextResponse.json(
        { error: "验证码已过期，请重新发送", code: "code_expired" },
        { status: 401 }
      );
    }

    // Tries are limited, or a 6-digit code could be guessed online: 5 per
    // code (a new code takes a new email) and 30 per address a day
    const email = payload.email as string;
    const tries = await Promise.all([
      withinDailyLimit("otp-try", typeof payload.jti === "string" ? payload.jti : challengeToken.slice(-32), MAX_TRIES_PER_CODE),
      withinDailyLimit("otp-try-email", email, MAX_TRIES_PER_EMAIL),
    ]);
    if (!tries.every(Boolean)) {
      return NextResponse.json({ error: "尝试次数过多，请重新发送验证码", code: "code_expired" }, { status: 429 });
    }

    // Verify OTP
    const submittedHash = await hashOTP(code.trim());
    if (submittedHash !== payload.otpHash) {
      return NextResponse.json(
        { error: "验证码错误", code: "code_wrong" },
        { status: 401 }
      );
    }

    // Adding the email to the signed-in account (the code proved it's theirs):
    // an account that signed in with it before is merged in
    if (typeof payload.linkTo === "string") {
      const session = await verifyToken(request.cookies.get("auth_token")?.value ?? "");
      if (sessionAccountId(session) !== payload.linkTo) {
        return NextResponse.json({ error: "请先登录", code: "signed_out" }, { status: 401 });
      }
      try {
        const { merged } = await linkLogin(payload.linkTo, "email", email);
        return NextResponse.json({ success: true, linked: "email", merged });
      } catch (error) {
        if (error instanceof AccountError) return NextResponse.json({ error: error.code, code: error.code }, { status: 409 });
        throw error;
      }
    }

    // Sign in: the account with this email, if it is on the list
    const account = await emailSignIn(email);
    if (!account) {
      return NextResponse.json({ error: "该邮箱未被授权，请联系管理员", code: "email_not_allowed" }, { status: 403 });
    }
    const response = NextResponse.json({ success: true, name: account.name || email });
    await setSession(response, account, "email");
    return response;
  } catch (err) {
    console.error("Verify code error:", err);
    return NextResponse.json(
      { error: "服务异常，请稍后重试", code: "server_error" },
      { status: 500 }
    );
  }
}
