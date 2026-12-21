// A stand-in for Upstash Redis REST (one command, `/pipeline`), for tests:
// the commands this app uses, in memory. GET /_state shows every key.
//
//   node scripts/fake-upstash.mjs 8079
//   KV_REST_API_URL=http://localhost:8079 KV_REST_API_TOKEN=test npm run start
import { createServer } from "http";

const port = Number(process.argv[2] || 8079);
const data = new Map(); // key → string | Map (hash) | string[] (list)
const expiry = new Map(); // key → ms

function alive(key) {
  const at = expiry.get(key);
  if (at !== undefined && at <= Date.now()) {
    data.delete(key);
    expiry.delete(key);
  }
  return data.has(key);
}

function run([name, ...a]) {
  const cmd = String(name).toUpperCase();
  const key = String(a[0]);
  switch (cmd) {
    case "SET": {
      const opts = a.slice(2).map((x) => String(x).toUpperCase());
      if (opts.includes("NX") && alive(key)) return null;
      data.set(key, String(a[1]));
      const ex = opts.indexOf("EX");
      if (ex >= 0) expiry.set(key, Date.now() + Number(a[2 + ex + 1]) * 1000);
      else expiry.delete(key);
      return "OK";
    }
    case "GET":
      return alive(key) ? data.get(key) : null;
    case "GETDEL": {
      const v = alive(key) ? data.get(key) : null;
      data.delete(key);
      return v;
    }
    case "DEL": {
      let n = 0;
      for (const k of a.map(String)) if (data.delete(k)) n++;
      return n;
    }
    case "EXISTS":
      return alive(key) ? 1 : 0;
    case "INCR": {
      const v = (alive(key) ? Number(data.get(key)) : 0) + 1;
      data.set(key, String(v));
      return v;
    }
    case "EXPIRE":
      if (!alive(key)) return 0;
      expiry.set(key, Date.now() + Number(a[1]) * 1000);
      return 1;
    case "HINCRBYFLOAT": {
      if (!alive(key)) data.set(key, new Map());
      const h = data.get(key);
      const v = (Number(h.get(String(a[1]))) || 0) + Number(a[2]);
      h.set(String(a[1]), String(v));
      return String(v);
    }
    case "HSET": {
      if (!alive(key)) data.set(key, new Map());
      const h = data.get(key);
      let n = 0;
      for (let i = 1; i + 1 < a.length; i += 2) {
        if (!h.has(String(a[i]))) n++;
        h.set(String(a[i]), String(a[i + 1]));
      }
      return n;
    }
    case "HGETALL": {
      if (!alive(key)) return [];
      return [...data.get(key)].flat();
    }
    case "RENAMENX": {
      if (!alive(key)) throw new Error("ERR no such key");
      const to = String(a[1]);
      if (alive(to)) return 0;
      data.set(to, data.get(key));
      data.delete(key);
      expiry.delete(key);
      return 1;
    }
    case "RPUSH": {
      if (!alive(key)) data.set(key, []);
      data.get(key).push(...a.slice(1).map(String));
      return data.get(key).length;
    }
    case "LLEN":
      return alive(key) ? data.get(key).length : 0;
    case "LRANGE": {
      if (!alive(key)) return [];
      const l = data.get(key);
      const end = Number(a[2]) < 0 ? l.length + Number(a[2]) : Number(a[2]);
      return l.slice(Number(a[1]), end + 1);
    }
    default:
      throw new Error(`ERR unknown command ${cmd}`);
  }
}

createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    res.setHeader("Content-Type", "application/json");
    if (req.method === "GET" && req.url === "/_state") {
      const out = {};
      for (const k of [...data.keys()]) if (alive(k)) out[k] = data.get(k) instanceof Map ? Object.fromEntries(data.get(k)) : data.get(k);
      return res.end(JSON.stringify(out));
    }
    if (req.method === "POST" && req.url === "/_reset") {
      data.clear();
      expiry.clear();
      return res.end("{}");
    }
    let commands;
    try {
      commands = JSON.parse(body);
    } catch {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: "bad json" }));
    }
    // POST / with one command ["SET", …]: one reply
    if (!Array.isArray(commands[0])) {
      try {
        return res.end(JSON.stringify({ result: run(commands) }));
      } catch (e) {
        res.statusCode = 400;
        return res.end(JSON.stringify({ error: e.message }));
      }
    }
    const replies = commands.map((c) => {
      try {
        return { result: run(c) };
      } catch (e) {
        return { error: e.message };
      }
    });
    res.end(JSON.stringify(replies));
  });
}).listen(port, () => console.log(`fake upstash on ${port}`));
