import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HOST = "127.0.0.1";
const PORT = Number(process.env.CODEX_TOKEN_PANEL_PORT || 43127);
const PROJECT_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = path.join(PROJECT_ROOT, "public");
const CODEX_CONFIG = path.join(os.homedir(), ".codex", "config.toml");
const SESSIONS_ROOT = path.join(os.homedir(), ".codex", "sessions");
const BALANCE_ENDPOINT = "https://api.deepseek.com/user/balance";

// DeepSeek 官方 deepseek-flash 非峰谷美元价格，单位：USD / 1M tokens。
// 这里只用于当前会话的辅助估算，账户实际扣款以官方余额为准。
const PRICES_OFF_PEAK_USD_PER_MILLION = {
  cacheRead: 0.003,
  cacheMiss: 0.15,
  output: 0.6
};
const USD_TO_CNY = 6.68;
const BALANCE_POLL_MS = 30_000;
const TAIL_BYTES = 3 * 1024 * 1024;

let balanceSnapshot = {
  state: "loading",
  currency: "CNY",
  total: null,
  granted: null,
  toppedUp: null,
  available: null,
  updatedAt: null,
  error: null
};
let balanceInFlight = null;

let sessionCache = {
  file: null,
  mtimeMs: 0,
  size: 0,
  contextWindow: null,
  snapshot: {
    state: "waiting",
    updatedAt: null,
    model: null,
    tokens: null,
    estimate: null
  }
};

function localDateParts(date = new Date()) {
  return {
    year: String(date.getFullYear()),
    month: String(date.getMonth() + 1).padStart(2, "0"),
    day: String(date.getDate()).padStart(2, "0")
  };
}

async function readCodexConfig() {
  const raw = await fs.readFile(CODEX_CONFIG, "utf8");
  let section = "";
  let model = null;
  let customToken = null;
  let customBaseUrl = null;

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const sectionMatch = trimmed.match(/^\[([^\]]+)\]$/);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      continue;
    }
    const valueMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/);
    if (!valueMatch) continue;
    const [, key, rawValue] = valueMatch;
    const value = rawValue.trim().replace(/^"|"$/g, "");

    if (!section && key === "model") model = value;
    if (section === "model_providers.custom" && key === "experimental_bearer_token") {
      customToken = value;
    }
    if (section === "model_providers.custom" && key === "base_url") {
      customBaseUrl = value;
    }
  }

  return { model, customToken, customBaseUrl };
}

function balanceErrorCode(error) {
  if (error?.name === "TimeoutError" || error?.name === "AbortError") return "timeout";
  if (error?.code === "ENOTFOUND" || error?.code === "ECONNRESET" || error?.code === "ECONNREFUSED") {
    return "network";
  }
  if (String(error?.message || "").startsWith("HTTP ")) {
    return `http_${String(error.message).slice(5)}`;
  }
  return "unavailable";
}

async function refreshBalance() {
  if (balanceInFlight) return balanceInFlight;
  balanceInFlight = (async () => {
    try {
      const config = await readCodexConfig();
      if (!config.customToken) {
        throw Object.assign(new Error("missing credential"), { code: "MISSING_CREDENTIAL" });
      }

      const response = await fetch(BALANCE_ENDPOINT, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${config.customToken}`,
          Accept: "application/json"
        },
        signal: AbortSignal.timeout(15_000)
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);

      const payload = await response.json();
      const infos = Array.isArray(payload.balance_infos) ? payload.balance_infos : [];
      const info = infos.find((item) => item.currency === "CNY") || infos[0];
      if (!info) throw new Error("missing balance entry");

      balanceSnapshot = {
        state: "ok",
        currency: info.currency || "CNY",
        total: info.total_balance ?? null,
        granted: info.granted_balance ?? null,
        toppedUp: info.topped_up_balance ?? null,
        available: Boolean(payload.is_available),
        updatedAt: new Date().toISOString(),
        error: null
      };
    } catch (error) {
      balanceSnapshot = {
        ...balanceSnapshot,
        state: balanceSnapshot.total == null ? "error" : "stale",
        error: error?.code === "MISSING_CREDENTIAL" ? "missing_credential" : balanceErrorCode(error)
      };
    } finally {
      balanceInFlight = null;
    }
    return balanceSnapshot;
  })();
  return balanceInFlight;
}

async function newestSessionFile() {
  const { year, month, day } = localDateParts();
  const directory = path.join(SESSIONS_ROOT, year, month, day);
  let names;
  try {
    names = await fs.readdir(directory);
  } catch {
    return null;
  }

  const candidates = [];
  for (const name of names) {
    if (!/^rollout-.*\.jsonl$/.test(name)) continue;
    const fullPath = path.join(directory, name);
    try {
      const stat = await fs.stat(fullPath);
      if (stat.isFile()) candidates.push({ fullPath, mtimeMs: stat.mtimeMs, size: stat.size });
    } catch {
      // 会话文件可能正好处于切换过程，下一轮再读。
    }
  }
  candidates.sort((left, right) => right.mtimeMs - left.mtimeMs);
  return candidates[0] || null;
}

function finiteNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

function buildSessionSnapshot(usage, contextWindow, timestamp, requestInput) {
  const input = finiteNumber(usage.input_tokens);
  const cachedInput = finiteNumber(usage.cached_input_tokens);
  const cacheWrite = finiteNumber(usage.cache_write_input_tokens);
  const output = finiteNumber(usage.output_tokens);
  const reasoning = finiteNumber(usage.reasoning_output_tokens);
  const total = finiteNumber(usage.total_tokens || input + output);
  const uncachedInput = Math.max(0, input - cachedInput);
  const cacheHitRate = input > 0 ? cachedInput / input : 0;
  const estimateUsd =
    (cachedInput * PRICES_OFF_PEAK_USD_PER_MILLION.cacheRead +
      uncachedInput * PRICES_OFF_PEAK_USD_PER_MILLION.cacheMiss +
      output * PRICES_OFF_PEAK_USD_PER_MILLION.output) /
    1_000_000;

  return {
    state: "ok",
    updatedAt: timestamp || new Date().toISOString(),
    tokens: {
      input,
      cachedInput,
      uncachedInput,
      cacheWrite,
      output,
      reasoning,
      total,
      cacheHitRate
    },
    context: {
      input: finiteNumber(requestInput),
      window: contextWindow,
      ratio: contextWindow > 0 ? finiteNumber(requestInput) / contextWindow : null
    },
    estimate: {
      currency: "CNY",
      lowOffPeak: estimateUsd * USD_TO_CNY,
      basis: "DeepSeek 官方非峰谷价格"
    }
  };
}

async function readActiveSession() {
  const newest = await newestSessionFile();
  if (!newest) return sessionCache.snapshot;
  const config = await readCodexConfig().catch(() => ({ model: null }));

  if (
    sessionCache.file === newest.fullPath &&
    sessionCache.mtimeMs === newest.mtimeMs &&
    sessionCache.size === newest.size
  ) {
    return { ...sessionCache.snapshot, model: sessionCache.snapshot.model || config.model };
  }

  const length = Math.min(newest.size, TAIL_BYTES);
  if (length <= 0) return sessionCache.snapshot;
  const buffer = Buffer.alloc(length);
  const handle = await fs.open(newest.fullPath, "r");
  try {
    await handle.read(buffer, 0, length, newest.size - length);
  } finally {
    await handle.close();
  }

  const lines = buffer.toString("utf8").split(/\r?\n/);
  if (newest.size > length) lines.shift();

  let latestUsage = null;
  let latestUsageAt = null;
  let latestRequestInput = null;
  let contextWindow = sessionCache.contextWindow;

  for (const line of lines) {
    if (line.includes('"type":"token_usage_record"')) {
      try {
        const event = JSON.parse(line);
        const usage = event?.payload?.thread_token_usage;
        if (usage && typeof usage === "object") {
          latestUsage = usage;
          latestUsageAt = event.timestamp || null;
          latestRequestInput = event?.payload?.usage?.input_tokens ?? null;
        }
      } catch {
        // 忽略日志边缘的未完整行。
      }
    } else if (line.includes('"type":"event_msg"') && line.includes('"token_count"')) {
      try {
        const event = JSON.parse(line);
        const window = finiteNumber(event?.payload?.info?.model_context_window);
        if (window > 0) contextWindow = window;
      } catch {
        // 同上。
      }
    }
  }

  sessionCache.file = newest.fullPath;
  sessionCache.mtimeMs = newest.mtimeMs;
  sessionCache.size = newest.size;
  if (contextWindow) sessionCache.contextWindow = contextWindow;

  if (latestUsage) {
    sessionCache.snapshot = {
      ...buildSessionSnapshot(latestUsage, contextWindow || 996_147, latestUsageAt, latestRequestInput),
      model: config.model
    };
  } else if (sessionCache.snapshot.state !== "ok") {
    sessionCache.snapshot = {
      state: "waiting",
      updatedAt: null,
      model: config.model,
      tokens: null,
      estimate: null
    };
  } else {
    sessionCache.snapshot.model = sessionCache.snapshot.model || config.model;
  }

  return sessionCache.snapshot;
}

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8"
};

function applySecurityHeaders(response) {
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'"
  );
}

function sendJson(response, status, value) {
  applySecurityHeaders(response);
  response.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  response.end(JSON.stringify(value));
}

async function sendStatic(response, pathname) {
  const fileName = pathname === "/" ? "index.html" : pathname.slice(1);
  if (!/^[a-z0-9.-]+$/i.test(fileName)) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }
  const filePath = path.join(PUBLIC_ROOT, fileName);
  try {
    const body = await fs.readFile(filePath);
    applySecurityHeaders(response);
    response.writeHead(200, {
      "Content-Type": MIME_TYPES[path.extname(fileName)] || "application/octet-stream"
    });
    response.end(body);
  } catch {
    response.writeHead(404);
    response.end("Not found");
  }
}

const server = http.createServer(async (request, response) => {
  const expectedHost = `${HOST}:${PORT}`;
  if (request.headers.host !== expectedHost) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }

  const url = new URL(request.url || "/", `http://${expectedHost}`);
  try {
    if (request.method === "GET" && url.pathname === "/api/status") {
      const session = await readActiveSession();
      sendJson(response, 200, {
        generatedAt: new Date().toISOString(),
        balance: balanceSnapshot,
        session,
        refresh: {
          balanceSeconds: BALANCE_POLL_MS / 1000,
          sessionSeconds: 2
        }
      });
      return;
    }

    if (request.method === "POST" && url.pathname === "/api/refresh-balance") {
      const balance = await refreshBalance();
      sendJson(response, 200, { balance });
      return;
    }

    if (request.method === "GET" && url.pathname === "/healthz") {
      sendJson(response, 200, { ok: true });
      return;
    }

    if (request.method === "GET") {
      await sendStatic(response, url.pathname);
      return;
    }

    response.writeHead(405);
    response.end("Method not allowed");
  } catch (error) {
    console.error(`[request-failed] ${request.method} ${url.pathname}: ${error?.name || "error"}`);
    sendJson(response, 500, { error: "internal_error" });
  }
});

server.on("error", (error) => {
  if (error?.code === "EADDRINUSE") {
    console.error(`[port-in-use] ${HOST}:${PORT}`);
  } else {
    console.error(`[server-error] ${error?.code || error?.name || "error"}`);
  }
  process.exitCode = 1;
});

server.listen(PORT, HOST, () => {
  console.log(`[ready] http://${HOST}:${PORT}`);
  void refreshBalance();
});

const balanceTimer = setInterval(() => {
  void refreshBalance();
}, BALANCE_POLL_MS);
balanceTimer.unref();

function shutdown() {
  clearInterval(balanceTimer);
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1_000).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
