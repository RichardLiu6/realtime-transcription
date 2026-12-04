"use client";

import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Loader2, Lock } from "lucide-react";

export default function AdminLoginPage() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  // Signed in with an admin account: straight in (the password stays for
  // when that doesn't work)
  const [trying, setTrying] = useState(true);
  useEffect(() => {
    fetch("/api/admin/auth", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ useAccount: true }),
    })
      .then((res) => {
        if (res.ok) window.location.replace("/admin");
        else setTrying(false);
      })
      .catch(() => setTrying(false));
  }, []);

  const handleLogin = async () => {
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/admin/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error || "登录失败");
        return;
      }
      window.location.href = "/admin";
    } catch {
      setError("网络错误，请重试");
    } finally {
      setLoading(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && password && !loading) handleLogin();
  };

  return (
    <div className="safe-top flex min-h-screen items-center justify-center bg-background pl-[max(1rem,var(--safe-left))] pr-[max(1rem,var(--safe-right))]">
      <div className="w-full max-w-sm space-y-6">
        <div className="text-center space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            管理后台
          </h1>
          <p className="text-sm text-muted-foreground" data-admin-login-hint>
            {trying ? "正在用你的账号进入…" : "你的账号不是管理员时，可以用管理员密码进入"}
          </p>
        </div>

        <div className="space-y-4" onKeyDown={handleKeyDown}>
          <div className="relative">
            <Lock className="absolute left-3 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
            <Input
              type="password"
              placeholder="管理员密码"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="pl-10"
              autoFocus
              disabled={loading}
            />
          </div>
          <Button
            onClick={handleLogin}
            disabled={!password || loading}
            className="w-full"
          >
            {loading ? (
              <Loader2 className="size-4 animate-spin mr-2" />
            ) : null}
            进入管理
          </Button>
        </div>

        {error && (
          <p className="text-center text-sm text-destructive">{error}</p>
        )}
      </div>
    </div>
  );
}
