import { NextResponse } from "next/server";
import { meetingsAvailable } from "@/lib/meetings/db";
import { listFeedback } from "@/lib/feedback";
import { accountLabels } from "@/lib/accounts";

// Admin (admin_token, checked by middleware): the latest feedback
export async function GET() {
  if (!meetingsAvailable()) return NextResponse.json({ available: false, feedback: [] });
  try {
    const [rows, labels] = await Promise.all([listFeedback(200), accountLabels()]);
    // Stored per account id: show the name
    const feedback = rows.map((f) => ({ ...f, email: labels.get(f.email) ?? f.email }));
    return NextResponse.json({ available: true, feedback });
  } catch (error) {
    console.error("[feedback] admin list failed:", error);
    return NextResponse.json({ error: "Unavailable" }, { status: 503 });
  }
}
