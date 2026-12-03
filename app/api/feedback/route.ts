import { NextRequest, NextResponse } from "next/server";
import { verifyToken } from "@/lib/auth";
import { meetingsAvailable } from "@/lib/meetings/db";
import { currentUser } from "@/lib/meetings/repo";
import { withinDailyLimit } from "@/lib/rateLimit";
import { MAX_MESSAGE, addFeedback, cleanContext, isFeedbackTopic } from "@/lib/feedback";

const DAILY_LIMIT = 20;
// Guests (meeting codes) share one email; their limit is per IP
const GUEST_DAILY_LIMIT = 5;
// Anonymous check results (signed out, public route): all of them together,
// so changing IPs can't fill the table
const ANONYMOUS_DAILY_LIMIT = 200;

// Feedback from a logged-in user (guests can't: no email to follow up),
// except a connection check result (/diagnose), which anyone may send —
// often the people with network trouble, who may not be able to sign in
// at all: stored as `guest` (meeting code) or `anonymous`, 5 per IP a day.
// Public in middleware; this route is the check.
export async function POST(req: NextRequest) {
  if (!meetingsAvailable()) return NextResponse.json({ error: "Not configured", code: "unavailable" }, { status: 503 });

  let body: { topic?: unknown; message?: unknown; context?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid request", code: "invalid" }, { status: 400 });
  }
  const message = typeof body.message === "string" ? body.message.trim() : "";
  if (!isFeedbackTopic(body.topic) || !message || message.length > MAX_MESSAGE) {
    return NextResponse.json({ error: "Invalid request", code: "invalid" }, { status: 400 });
  }

  const user = await currentUser(req);
  let email: string;
  let limited: boolean;
  if (user) {
    email = user.email;
    limited = !(await withinDailyLimit("feedback", email, DAILY_LIMIT));
  } else {
    if (body.topic !== "diagnose") {
      return NextResponse.json({ error: "Logged-in users only", code: "guest" }, { status: 403 });
    }
    const token = req.cookies.get("auth_token")?.value;
    email = token && (await verifyToken(token)) ? "guest" : "anonymous";
    // Vercel sets x-real-ip (and overwrites x-forwarded-for) with the
    // client's address; a client-sent value never reaches us there
    const ip = req.headers.get("x-real-ip")?.trim() || req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
    limited = !(await withinDailyLimit("feedback-guest", ip, GUEST_DAILY_LIMIT));
    if (!limited && email === "anonymous") limited = !(await withinDailyLimit("feedback-anonymous", "all", ANONYMOUS_DAILY_LIMIT));
  }
  if (limited) return NextResponse.json({ error: "Daily limit reached", code: "limit" }, { status: 429 });

  try {
    await addFeedback(email, body.topic, message, cleanContext(body.context));
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error("[feedback] save failed:", error);
    return NextResponse.json({ error: "Unavailable", code: "unavailable" }, { status: 503 });
  }
}
