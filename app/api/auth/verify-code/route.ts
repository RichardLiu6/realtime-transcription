import { NextRequest, NextResponse } from "next/server";
import { verifyChallenge, verifyToken, hashOTP } from "@/lib/auth";
import { withinDailyLimit } from "@/lib/rateLimit";
import { AccountError, emailSignIn, linkLogin, pendingMerge, sessionAccountId, setSession } from "@/lib/accounts";

const MAX_TRIES_PER_CODE = 5;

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
    // code; codes sent are limited in send-code. Not per address: then
    // anyone could lock its owner out with wrong guesses
    const email = payload.email as string;
    const jti = typeof payload.jti === "string" ? payload.jti : challengeToken.slice(-32);
    if (!(await withinDailyLimit("otp-try", jti, MAX_TRIES_PER_CODE))) {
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
    // an account that signed in with it before is merged in once the user
    // confirms on the account page (mergeToken)
    if (typeof payload.linkTo === "string") {
      const session = await verifyToken(request.cookies.get("auth_token")?.value ?? "");
      if (sessionAccountId(session) !== payload.linkTo) {
        return NextResponse.json({ error: "请先登录", code: "signed_out" }, { status: 401 });
      }
      try {
        const r = await linkLogin(payload.linkTo, "email", email);
        // It belongs to another account: the account page asks first
        if (r.pendingFrom) {
          return NextResponse.json({ success: true, mergeToken: await pendingMerge(payload.linkTo, "email", email) });
        }
        return NextResponse.json({ success: true, linked: "email", merged: r.merged });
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
