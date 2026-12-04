import { NextRequest, NextResponse } from "next/server";
import { Resend } from "resend";
import { mayGetEmailCode, sessionAccountId } from "@/lib/accounts";
import { withinDailyLimit } from "@/lib/rateLimit";
import { generateOTP, hashOTP, signChallenge, verifyToken } from "@/lib/auth";

let _resend: Resend | null = null;
function getResend() {
  if (!_resend) _resend = new Resend(process.env.RESEND_API_KEY);
  return _resend;
}

export async function POST(request: NextRequest) {
  try {
    const { email, purpose } = await request.json();
    // "link": the signed-in user adds this email to their account (any
    // address they can receive mail at); else a sign-in, for listed emails
    const linkTo =
      purpose === "link" ? sessionAccountId(await verifyToken(request.cookies.get("auth_token")?.value ?? "")) : "";
    if (purpose === "link" && (!linkTo || linkTo === "guest" || linkTo === "admin")) {
      return NextResponse.json({ error: "请先登录", code: "signed_out" }, { status: 401 });
    }

    if (!email || typeof email !== "string") {
      return NextResponse.json(
        { error: "请输入邮箱地址", code: "email_required" },
        { status: 400 }
      );
    }

    const normalizedEmail = email.toLowerCase().trim();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
      return NextResponse.json({ error: "请输入邮箱地址", code: "email_required" }, { status: 400 });
    }

    // Check if email is authorized
    const authorized = linkTo ? true : await mayGetEmailCode(normalizedEmail);
    if (!authorized) {
      return NextResponse.json(
        { error: "该邮箱未被授权，请联系管理员", code: "email_not_allowed" },
        { status: 403 }
      );
    }

    // Codes sent are limited (each code allows 5 tries, verify-code), so a
    // 6-digit code can't be guessed: per address and network (10 a day, the
    // owner on another network isn't blocked by one sender), per network (30,
    // no spreading over many addresses) and per address whatever the network
    // (30: at most 150 guesses a day at an address, ~1.5 in 10,000, however
    // many networks; blocking its owner takes 30 emails to them, and staff
    // still sign in with Lark)
    const ip = request.headers.get("x-real-ip")?.trim() || request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    // In turn, so a request one sender is refused doesn't use up the
    // address's own allowance (Vercel sets x-real-ip: not the client's word)
    const allowed =
      (await withinDailyLimit("otp-send", `${normalizedEmail}|${ip}`, 10)) &&
      (await withinDailyLimit("otp-send-ip", ip, 30)) &&
      (await withinDailyLimit("otp-send-email", normalizedEmail, 30));
    if (!allowed) {
      return NextResponse.json({ error: "验证码请求次数过多，请明天再试", code: "too_many" }, { status: 429 });
    }

    // Generate OTP and challenge token
    const otp = generateOTP();
    const otpHash = await hashOTP(otp);
    const challengeToken = await signChallenge(
      // jti: wrong guesses are counted per code (verify-code)
      { email: normalizedEmail, otpHash, jti: crypto.randomUUID(), ...(linkTo ? { linkTo } : {}) }
    );

    // Send OTP via Resend
    const fromAddress = process.env.RESEND_FROM_EMAIL || "onboarding@resend.dev";
    const { data, error } = await getResend().emails.send({
      from: fromAddress,
      to: normalizedEmail,
      subject: "登录验证码 - 实时转录",
      html: `
        <div style="font-family: sans-serif; max-width: 400px; margin: 0 auto; padding: 24px;">
          <h2 style="margin-bottom: 16px;">登录验证码</h2>
          <p style="color: #666; margin-bottom: 24px;">您的验证码是：</p>
          <div style="font-size: 32px; font-weight: bold; letter-spacing: 8px; text-align: center; padding: 16px; background: #f5f5f5; border-radius: 8px; margin-bottom: 24px;">
            ${otp}
          </div>
          <p style="color: #999; font-size: 14px;">验证码 5 分钟内有效，请勿分享给他人。</p>
        </div>
      `,
    });

    if (error) {
      console.error("Resend error:", error);
      return NextResponse.json(
        { error: "验证码发送失败，请稍后重试", code: "send_failed" },
        { status: 500 }
      );
    }

    // Resend accepted the mail: log its id and the recipient's domain only
    // (not the address), so a missing code can be traced in Resend's logs.
    console.log(
      `[send-code] sent id=${data?.id ?? "?"} domain=${normalizedEmail.split("@")[1] ?? "?"}`
    );

    return NextResponse.json({ challengeToken });
  } catch (err) {
    console.error("Send code error:", err);
    return NextResponse.json(
      { error: "服务异常，请稍后重试", code: "server_error" },
      { status: 500 }
    );
  }
}
