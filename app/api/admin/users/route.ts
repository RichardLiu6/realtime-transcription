import { NextRequest, NextResponse } from "next/server";
import { SUPPORTED_MODELS } from "@/lib/edge-config";
import {
  AccountError,
  addListedEmail,
  adminLeftovers,
  claimAdminData,
  emailsOf,
  getAccount,
  larkIdOf,
  listAccounts,
  passwordAccount,
  setPasswordAccount,
  updateAccount,
  type Account,
} from "@/lib/accounts";

// Accounts (lib/accounts.ts): everyone who can sign in — people on this
// site's list (email code) and staff who signed in through Lark

function view(a: Account) {
  return {
    id: a.id,
    name: a.name,
    emails: emailsOf(a),
    lark: !!larkIdOf(a),
    listed: a.listed,
    role: a.role,
    model: a.model ?? undefined,
    aiTerms: a.aiTerms,
    liveApi: a.liveApi,
    createdAt: a.createdAt,
    lastLoginAt: a.lastLoginAt,
  };
}

export async function GET() {
  try {
    const accounts = await listAccounts();
    // On the list or signed in with Lark; a removed email-only account is gone
    const users = accounts.filter((a) => a.listed || larkIdOf(a) || a.role === "admin").map(view);
    // The account the admin password signs in to (lib/accounts.ts)
    const pw = await passwordAccount().catch(() => null);
    // What the old data-less "admin" session left (can be moved to an account)
    const leftovers = await adminLeftovers().catch(() => null);
    return NextResponse.json({ users, passwordAccount: pw?.id ?? null, adminLeftovers: leftovers });
  } catch (err) {
    console.error("List users error:", err);
    return NextResponse.json({ error: "获取用户列表失败" }, { status: 500 });
  }
}

// POST {email, name}: put an email on the list (may sign in with an email code)
export async function POST(request: NextRequest) {
  try {
    const { email, name } = await request.json();
    if (!email || typeof email !== "string") return NextResponse.json({ error: "请输入邮箱地址" }, { status: 400 });
    const normalized = email.toLowerCase().trim();
    const account = await addListedEmail(normalized, typeof name === "string" && name.trim() ? name.trim() : normalized.split("@")[0]);
    return NextResponse.json({ success: true, user: view(account) });
  } catch (err) {
    if (err instanceof AccountError) {
      const msg = err.code === "exists" ? "该邮箱已在名单里" : "邮箱格式不对";
      return NextResponse.json({ error: msg }, { status: err.code === "exists" ? 409 : 400 });
    }
    console.error("Add user error:", err);
    return NextResponse.json({ error: "添加用户失败" }, { status: 500 });
  }
}

// PATCH {id, model?, aiTerms?, liveApi?, role?, name?}: only the fields sent.
// PATCH {passwordAccount: id}: the admin password signs in to that account
// (an admin account)
export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    // PATCH {claimAdminData: id}: what the old "admin" session recorded goes
    // to that (admin) account
    if (typeof body.claimAdminData === "string") {
      try {
        const moved = await claimAdminData(body.claimAdminData);
        return NextResponse.json({ success: true, moved });
      } catch (err) {
        if (err instanceof AccountError) return NextResponse.json({ error: "只能归到管理员账号" }, { status: 400 });
        throw err;
      }
    }
    if (typeof body.passwordAccount === "string") {
      const a = await getAccount(body.passwordAccount);
      if (a?.role !== "admin") return NextResponse.json({ error: "只能选管理员账号" }, { status: 400 });
      await setPasswordAccount(a.id);
      return NextResponse.json({ success: true, passwordAccount: a.id });
    }
    const { id, model } = body;
    if (!id || typeof id !== "string") return NextResponse.json({ error: "请指定用户" }, { status: 400 });
    if (model && !(SUPPORTED_MODELS as readonly string[]).includes(model)) {
      return NextResponse.json({ error: "不支持的模型" }, { status: 400 });
    }
    const patch: Parameters<typeof updateAccount>[1] = {};
    if ("model" in body) patch.model = model || null;
    if ("aiTerms" in body) patch.aiTerms = body.aiTerms === true;
    if ("liveApi" in body) patch.liveApi = body.liveApi === true;
    if ("role" in body) patch.role = body.role === "admin" ? "admin" : "user";
    if ("name" in body && typeof body.name === "string") patch.name = body.name.trim().slice(0, 100);
    const account = await updateAccount(id, patch);
    if (!account) return NextResponse.json({ error: "用户不存在" }, { status: 404 });
    return NextResponse.json({ success: true, user: view(account) });
  } catch (err) {
    console.error("Update user error:", err);
    return NextResponse.json({ error: "更新失败" }, { status: 500 });
  }
}

// DELETE {id}: off the list — no more email-code sign-in. The account and its
// meetings stay (adding the email again brings them back); Lark sign-in is the
// platform's to allow (translate.use).
export async function DELETE(request: NextRequest) {
  try {
    const { id } = await request.json();
    if (!id || typeof id !== "string") return NextResponse.json({ error: "请指定用户" }, { status: 400 });
    const account = await updateAccount(id, { listed: false, role: "user" });
    if (!account) return NextResponse.json({ error: "用户不存在" }, { status: 404 });
    return NextResponse.json({ success: true });
  } catch (err) {
    console.error("Delete user error:", err);
    return NextResponse.json({ error: "删除用户失败" }, { status: 500 });
  }
}
