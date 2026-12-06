// Short-lived values under a random code: the mobile app's sign-in handoff
// (lib/larkSso.ts), a merge waiting for the user's yes (lib/accounts.ts).
// Upstash Redis when configured (shared by every instance), else this
// instance's memory (local dev, tests). Server only.

function redis(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

// The command as a JSON array posted to the base URL: in the path form
// (/set/<key>/EX/120) the body is appended as the last argument
async function command(r: { url: string; token: string }, args: string[]): Promise<unknown> {
  const res = await fetch(r.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${r.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(args),
    cache: "no-store",
  });
  const data = (await res.json().catch(() => null)) as { result?: unknown; error?: string } | null;
  if (!res.ok || data?.error) throw new Error(`redis ${res.status}: ${data?.error ?? ""}`);
  return data?.result ?? null;
}

const memory = new Map<string, { value: string; until: number }>();
function sweep() {
  const now = Date.now();
  for (const [k, v] of memory) if (v.until < now) memory.delete(k);
}

export async function putOnce(key: string, value: unknown, seconds: number): Promise<void> {
  const r = redis();
  if (r) {
    await command(r, ["SET", key, JSON.stringify(value), "EX", String(seconds)]);
    return;
  }
  sweep();
  memory.set(key, { value: JSON.stringify(value), until: Date.now() + seconds * 1000 });
}

// Read without using it up
export async function peekOnce<T>(key: string): Promise<T | null> {
  const r = redis();
  if (r) {
    const result = await command(r, ["GET", key]);
    return typeof result === "string" ? (JSON.parse(result) as T) : null;
  }
  sweep();
  const hit = memory.get(key);
  return hit ? (JSON.parse(hit.value) as T) : null;
}

// Read and delete in one step: a code works once
export async function takeOnce<T>(key: string): Promise<T | null> {
  const r = redis();
  if (r) {
    const result = await command(r, ["GETDEL", key]);
    return typeof result === "string" ? (JSON.parse(result) as T) : null;
  }
  sweep();
  const hit = memory.get(key);
  memory.delete(key);
  return hit ? (JSON.parse(hit.value) as T) : null;
}
