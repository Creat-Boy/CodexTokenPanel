const elements = {
  liveBadge: document.querySelector("#liveBadge"),
  liveText: document.querySelector("#liveText"),
  modelChip: document.querySelector("#modelChip"),
  refreshButton: document.querySelector("#refreshButton"),
  balanceValue: document.querySelector("#balanceValue"),
  balanceMeta: document.querySelector("#balanceMeta"),
  estimateChip: document.querySelector("#estimateChip"),
  totalTokens: document.querySelector("#totalTokens"),
  contextPercent: document.querySelector("#contextPercent"),
  contextBar: document.querySelector("#contextBar"),
  contextMeta: document.querySelector("#contextMeta"),
  cacheRate: document.querySelector("#cacheRate"),
  uncachedInput: document.querySelector("#uncachedInput"),
  outputTokens: document.querySelector("#outputTokens"),
  reasoningTokens: document.querySelector("#reasoningTokens"),
  inputSummary: document.querySelector("#inputSummary"),
  cachedBar: document.querySelector("#cachedBar"),
  uncachedBar: document.querySelector("#uncachedBar"),
  cachedInput: document.querySelector("#cachedInput"),
  uncachedLegend: document.querySelector("#uncachedLegend"),
  updatedAt: document.querySelector("#updatedAt")
};

const integerFormatter = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 0 });
const compactFormatter = new Intl.NumberFormat("zh-CN", {
  notation: "compact",
  maximumFractionDigits: 1
});

function clampRatio(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) return 0;
  return Math.max(0, Math.min(1, number));
}

function formatInteger(value) {
  const number = Number(value);
  return Number.isFinite(number) ? integerFormatter.format(number) : "—";
}

function formatCompact(value) {
  const number = Number(value);
  return Number.isFinite(number) ? compactFormatter.format(number) : "—";
}

function formatPercent(value) {
  const number = Number(value);
  return Number.isFinite(number) ? `${(number * 100).toFixed(number >= 0.1 ? 1 : 2)}%` : "—";
}

function formatMoney(value, currency = "CNY") {
  const number = Number(value);
  if (!Number.isFinite(number)) return "—";
  try {
    return new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency,
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(number);
  } catch {
    return `${currency} ${number.toFixed(2)}`;
  }
}

function formatClock(value) {
  if (!value) return "等待刷新";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "等待刷新";
  return `更新于 ${date.toLocaleTimeString("zh-CN", { hour12: false })}`;
}

function balanceErrorText(code) {
  if (code === "missing_credential") return "未找到 DeepSeek 凭据";
  if (code === "timeout") return "余额接口超时，稍后自动重试";
  if (code === "network") return "网络暂时不可用，稍后自动重试";
  if (code === "http_401" || code === "http_403") return "DeepSeek 凭据已失效";
  return "余额暂时无法刷新，稍后自动重试";
}

function setBadge(state, text) {
  elements.liveBadge.className = `badge ${state}`;
  elements.liveText.textContent = text;
}

function renderBalance(balance) {
  const ok = balance?.state === "ok" || balance?.state === "stale";
  if (ok) {
    elements.balanceValue.textContent = formatMoney(balance.total, balance.currency);
    const parts = [];
    if (balance.toppedUp != null) parts.push(`充值 ${formatMoney(balance.toppedUp, balance.currency)}`);
    if (Number(balance.granted) > 0) parts.push(`赠送 ${formatMoney(balance.granted, balance.currency)}`);
    parts.push(balance.available ? "账户可用" : "余额不足");
    if (balance.state === "stale") parts.push("显示上次结果");
    elements.balanceMeta.textContent = parts.join(" · ");
    elements.balanceMeta.classList.toggle("error", balance.state === "stale");
  } else {
    elements.balanceValue.textContent = "—";
    elements.balanceMeta.textContent = balanceErrorText(balance?.error);
    elements.balanceMeta.classList.add("error");
  }
}

function renderSession(session) {
  const model = session?.model;
  elements.modelChip.textContent = model || "";
  elements.modelChip.classList.toggle("hidden", !model);

  if (session?.state !== "ok" || !session.tokens) {
    elements.totalTokens.textContent = "—";
    elements.contextPercent.textContent = "—";
    elements.contextBar.style.width = "0%";
    elements.contextMeta.textContent = "等待当前会话写入 token 记录";
    elements.cacheRate.textContent = "—";
    elements.uncachedInput.textContent = "—";
    elements.outputTokens.textContent = "—";
    elements.reasoningTokens.textContent = "—";
    elements.inputSummary.textContent = "—";
    elements.cachedBar.style.width = "0%";
    elements.uncachedBar.style.width = "0%";
    elements.cachedInput.textContent = "—";
    elements.uncachedLegend.textContent = "—";
    elements.estimateChip.classList.add("hidden");
    return;
  }

  const tokens = session.tokens;
  const context = session.context || {};
  const input = Number(tokens.input) || 0;
  const cached = Number(tokens.cachedInput) || 0;
  const uncached = Number(tokens.uncachedInput) || 0;
  const cacheRatio = clampRatio(tokens.cacheHitRate);
  const contextRatio = clampRatio(context.ratio);

  elements.totalTokens.textContent = formatCompact(tokens.total);
  elements.totalTokens.title = `${formatInteger(tokens.total)} tokens`;
  elements.contextPercent.textContent = formatPercent(contextRatio);
  elements.contextBar.style.width = `${Math.max(1.5, contextRatio * 100)}%`;
  elements.contextMeta.textContent = `${formatCompact(context.input)} / ${formatCompact(context.window)}`;
  elements.cacheRate.textContent = formatPercent(cacheRatio);
  elements.uncachedInput.textContent = formatCompact(uncached);
  elements.uncachedInput.title = `${formatInteger(uncached)} tokens`;
  elements.outputTokens.textContent = formatCompact(tokens.output);
  elements.outputTokens.title = `${formatInteger(tokens.output)} tokens`;
  elements.reasoningTokens.textContent = formatCompact(tokens.reasoning);
  elements.reasoningTokens.title = `${formatInteger(tokens.reasoning)} tokens`;
  elements.inputSummary.textContent = `${formatCompact(input)} 输入`;
  elements.cachedBar.style.width = `${cacheRatio * 100}%`;
  elements.uncachedBar.style.width = `${Math.max(0, 100 - cacheRatio * 100)}%`;
  elements.cachedInput.textContent = formatCompact(cached);
  elements.cachedInput.title = `${formatInteger(cached)} tokens`;
  elements.uncachedLegend.textContent = formatCompact(uncached);
  elements.uncachedLegend.title = `${formatInteger(uncached)} tokens`;

  if (session.estimate && Number.isFinite(Number(session.estimate.lowOffPeak))) {
    elements.estimateChip.textContent = `≈ ${formatMoney(session.estimate.lowOffPeak, session.estimate.currency)} 非峰谷估算`;
    elements.estimateChip.title = session.estimate.basis || "";
    elements.estimateChip.classList.remove("hidden");
  } else {
    elements.estimateChip.classList.add("hidden");
  }
}

let statusInFlight = false;

async function loadStatus() {
  if (statusInFlight) return;
  statusInFlight = true;
  try {
    const response = await fetch("/api/status", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const status = await response.json();
    renderBalance(status.balance);
    renderSession(status.session);

    if (status.balance?.state === "ok") setBadge("ok", "实时");
    else if (status.balance?.state === "stale") setBadge("warn", "余额待重试");
    else if (status.balance?.state === "loading") setBadge("loading", "连接中");
    else setBadge("warn", "余额异常");

    elements.updatedAt.textContent = formatClock(status.generatedAt);
  } catch {
    setBadge("warn", "服务离线");
    elements.balanceMeta.textContent = "本地面板服务暂时不可用";
    elements.balanceMeta.classList.add("error");
    elements.updatedAt.textContent = "等待服务恢复";
  } finally {
    statusInFlight = false;
  }
}

elements.refreshButton.addEventListener("click", async () => {
  elements.refreshButton.classList.add("spinning");
  elements.refreshButton.disabled = true;
  try {
    const response = await fetch("/api/refresh-balance", { method: "POST" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const payload = await response.json();
    renderBalance(payload.balance);
  } catch {
    elements.balanceMeta.textContent = "立即刷新失败，稍后自动重试";
    elements.balanceMeta.classList.add("error");
  } finally {
    elements.refreshButton.classList.remove("spinning");
    elements.refreshButton.disabled = false;
  }
});

void loadStatus();
setInterval(loadStatus, 2_000);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) void loadStatus();
});
