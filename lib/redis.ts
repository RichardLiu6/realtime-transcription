// Upstash Redis over REST (the Vercel integration's KV_REST_API_* or
// UPSTASH_REDIS_REST_*). Server only. Null when not configured (local dev).

export function redisConfig(): { url: string; token: string } | null {
  const url = process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

export type RedisReply = { result?: unknown; error?: string };

// Several commands in one request (not a transaction). Throws when the
// request itself fails; a failed command has `error` in its reply.
export async function redisPipeline(commands: (string | number)[][]): Promise<RedisReply[]> {
  const redis = redisConfig();
  if (!redis) throw new Error("Redis not configured");
  const res = await fetch(`${redis.url}/pipeline`, {
    method: "POST",
    headers: { Authorization: `Bearer ${redis.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(commands),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Redis ${res.status}`);
  return (await res.json()) as RedisReply[];
}
