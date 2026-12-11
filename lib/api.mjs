import crypto from "node:crypto";
import {
  DEFAULT_BASE_URL,
  DEFAULT_CURRENCY_TYPE,
  DEFAULT_QUOTA_PER_UNIT,
  DEFAULT_USER_AGENT,
  FALLBACK_MODELS,
  normalizeBaseUrl,
} from "./constants.mjs";

const statusCache = new Map();

export function computeUserBalanceQuota(user) {
  const rechargeQuota = Number(user?.quota) || 0;
  const giftQuota = Number(user?.gift_quota) || 0;
  const totalQuota =
    user?.total_quota !== undefined && user?.total_quota !== null
      ? Number(user.total_quota) || 0
      : rechargeQuota + giftQuota;
  return { rechargeQuota, giftQuota, totalQuota };
}

export function quotaToAmount(quota, quotaPerUnit = DEFAULT_QUOTA_PER_UNIT) {
  const num = Number(quota);
  const unit = Number(quotaPerUnit) || DEFAULT_QUOTA_PER_UNIT;
  if (!Number.isFinite(num)) return 0;
  return Number((num / unit).toFixed(4));
}

export function formatCurrency(amount, currencyType = DEFAULT_CURRENCY_TYPE) {
  const num = Number(amount);
  const safe = Number.isFinite(num) ? num : 0;
  const symbol = String(currencyType || "").toUpperCase() === "USD" ? "$" : "¥";
  return `${symbol}${safe.toFixed(2)}`;
}

export function formatQuota(
  quota,
  quotaPerUnit = DEFAULT_QUOTA_PER_UNIT,
  currencyType = DEFAULT_CURRENCY_TYPE
) {
  return formatCurrency(quotaToAmount(quota, quotaPerUnit), currencyType);
}

export function normalizeApiKey(rawKey) {
  const trimmed = String(rawKey || "").trim();
  if (!trimmed) return "";
  if (trimmed.includes("*")) return "";
  if (trimmed.includes("=") && trimmed.includes(";")) return "";
  return trimmed.startsWith("sk-") ? trimmed : `sk-${trimmed}`;
}

export function normalizeCookieHeader(rawCookie) {
  const trimmed = String(rawCookie || "").trim();
  if (!trimmed) return "";
  if (trimmed.includes("=")) return trimmed;
  return `session=${trimmed}`;
}

export function extractCredentials(auth, pluginOptions = {}) {
  const meta = auth?.metadata && typeof auth.metadata === "object" ? auth.metadata : {};
  const baseUrl = normalizeBaseUrl(
    meta.baseUrl || auth?.baseUrl || pluginOptions.baseUrl || process.env.GEMAI_BASE_URL || DEFAULT_BASE_URL
  );
  const cookie = normalizeCookieHeader(
    meta.cookie || auth?.cookie || (auth?.type === "oauth" && String(auth?.refresh || "").includes("=") ? auth.refresh : "")
  );
  const accessToken = String(meta.accessToken || auth?.accessToken || "").trim();
  const userId = String(meta.userId || auth?.userId || auth?.uid || "").trim();
  const rawKey =
    meta.apiKey ||
    (auth?.type === "api" ? auth?.key : "") ||
    (auth?.type === "oauth" && String(auth?.access || "").startsWith("sk-") ? auth.access : "");
  const apiKey = normalizeApiKey(rawKey);
  return {
    baseUrl,
    cookie,
    accessToken,
    userId,
    apiKey,
    username: String(meta.username || auth?.accountId || "").trim(),
    displayName: String(meta.displayName || "").trim(),
    email: String(meta.email || "").trim(),
    group: String(meta.group || "").trim(),
  };
}

export function buildSessionHeaders(creds, { refererPath = "/console/personal", includeJson = false } = {}) {
  const baseUrl = normalizeBaseUrl(creds?.baseUrl);
  const headers = {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
    "User-Agent": DEFAULT_USER_AGENT,
    Origin: baseUrl,
    Referer: `${baseUrl}${refererPath}`,
    "Cache-Control": "no-store",
  };
  if (includeJson) {
    headers["Content-Type"] = "application/json";
  }
  if (creds?.userId) {
    headers["New-Api-User"] = String(creds.userId);
  }
  if (creds?.cookie) {
    headers.Cookie = normalizeCookieHeader(creds.cookie);
  } else if (creds?.accessToken) {
    headers.Authorization = creds.accessToken.startsWith("Bearer ")
      ? creds.accessToken
      : `Bearer ${creds.accessToken}`;
  }
  return headers;
}

async function readJsonSafe(res) {
  const text = await res.text();
  if (!text) return { text: "", json: null };
  try {
    return { text, json: JSON.parse(text) };
  } catch {
    return { text, json: null };
  }
}

export async function fetchSiteStatus(baseUrl, fetchImpl = fetch, { signal } = {}) {
  const origin = normalizeBaseUrl(baseUrl);
  const cached = statusCache.get(origin);
  if (cached && Date.now() - cached.fetchedAt < 10 * 60 * 1000) {
    return cached.value;
  }
  try {
    const res = await fetchImpl(`${origin}/api/status`, {
      method: "GET",
      headers: {
        Accept: "application/json",
        "User-Agent": DEFAULT_USER_AGENT,
      },
      signal,
    });
    const { json } = await readJsonSafe(res);
    const data = json?.data || {};
    const value = {
      systemName: data.system_name || "哈基米API站",
      checkinEnabled: data.checkin_enabled !== false,
      quotaPerUnit: Number(data.quota_per_unit) || DEFAULT_QUOTA_PER_UNIT,
      currencyType: data.quota_display_type || DEFAULT_CURRENCY_TYPE,
      displayInCurrency: data.display_in_currency !== false,
      version: data.version || "",
    };
    statusCache.set(origin, { fetchedAt: Date.now(), value });
    return value;
  } catch {
    return {
      systemName: "哈基米API站",
      checkinEnabled: true,
      quotaPerUnit: DEFAULT_QUOTA_PER_UNIT,
      currencyType: DEFAULT_CURRENCY_TYPE,
      displayInCurrency: true,
      version: "",
    };
  }
}

export async function fetchUserSelf(creds, fetchImpl = fetch, { signal } = {}) {
  const origin = normalizeBaseUrl(creds?.baseUrl);
  const res = await fetchImpl(`${origin}/api/user/self`, {
    method: "GET",
    headers: buildSessionHeaders(creds, { refererPath: "/console/personal" }),
    signal,
  });
  const { json, text } = await readJsonSafe(res);
  if (res.status === 401 || res.status === 403) {
    const err = new Error(json?.message || "登录态已失效，请重新登录");
    err.status = res.status;
    err.signIn = "expired";
    throw err;
  }
  if (!res.ok || !json?.success || !json?.data) {
    const msg = json?.message || text?.slice(0, 180) || `HTTP ${res.status}`;
    const err = new Error(`获取用户信息失败：${msg}`);
    err.status = res.status;
    throw err;
  }
  return json.data;
}

export function isSecurityVerificationError(message) {
  const text = String(message || "").toLowerCase();
  return (
    text.includes("需要安全验证") ||
    text.includes("安全验证") ||
    text.includes("security verification") ||
    text.includes("secure verification") ||
    text.includes("passkey") ||
    text.includes("2fa")
  );
}

export async function tryEnsureApiKey(creds, fetchImpl = fetch, { signal } = {}) {
  try {
    const apiKey = await ensureApiKey(creds, fetchImpl, { signal });
    return { apiKey, warning: "" };
  } catch (err) {
    const msg = String(err?.message || "");
    return { apiKey: "", warning: msg };
  }
}

export async function ensureApiKey(creds, fetchImpl = fetch, { signal } = {}) {
  const origin = normalizeBaseUrl(creds?.baseUrl);
  const headers = buildSessionHeaders(creds, { refererPath: "/console/token" });

  // 1. Try listing existing tokens
  const listRes = await fetchImpl(`${origin}/api/token/?p=0&size=20`, {
    method: "GET",
    headers,
    signal,
  });
  const { json: listJson } = await readJsonSafe(listRes);

  const items = Array.isArray(listJson?.data?.items)
    ? listJson.data.items
    : Array.isArray(listJson?.data)
      ? listJson.data
      : [];

  const activeTokens = items.filter((t) => t && Number(t.status) === 1);
  const preferred =
    activeTokens.find((t) => String(t.name || "").toLowerCase().includes("magpie")) ||
    activeTokens.find((t) => t.unlimited_quota) ||
    activeTokens[0];

  if (preferred) {
    const direct = normalizeApiKey(preferred.key);
    if (direct) return direct;
    // New API may mask keys in list endpoint; request plaintext key by ID
    if (preferred.id !== undefined && preferred.id !== null) {
      const revealRes = await fetchImpl(`${origin}/api/token/${preferred.id}/key`, {
        method: "POST",
        headers: buildSessionHeaders(creds, { refererPath: "/console/token", includeJson: true }),
        body: "{}",
        signal,
      });
      const { json: revealJson } = await readJsonSafe(revealRes);
      const revealed = normalizeApiKey(revealJson?.data?.key || revealJson?.key);
      if (revealed) return revealed;
      if (isSecurityVerificationError(revealJson?.message)) {
        throw new Error(revealJson.message);
      }
    }
  }

  // 2. Create a dedicated Magpie token if none is usable
  const createRes = await fetchImpl(`${origin}/api/token/`, {
    method: "POST",
    headers: buildSessionHeaders(creds, { refererPath: "/console/token", includeJson: true }),
    body: JSON.stringify({
      name: "magpie",
      remain_quota: 0,
      expired_time: -1,
      unlimited_quota: true,
      model_limits_enabled: false,
      model_limits: "",
      allow_ips: "",
      group: "",
    }),
    signal,
  });
  const { json: createJson } = await readJsonSafe(createRes);
  if (!createRes.ok || createJson?.success === false) {
    throw new Error(createJson?.message || `自动创建 API Key 失败（HTTP ${createRes.status}）`);
  }

  const createdDirect = normalizeApiKey(createJson?.data?.key || createJson?.key);
  if (createdDirect) return createdDirect;

  // 3. Re-list to pick up the newly created token
  const relistRes = await fetchImpl(`${origin}/api/token/?p=0&size=20`, {
    method: "GET",
    headers,
    signal,
  });
  const { json: relistJson } = await readJsonSafe(relistRes);
  const newItems = Array.isArray(relistJson?.data?.items)
    ? relistJson.data.items
    : Array.isArray(relistJson?.data)
      ? relistJson.data
      : [];
  const created =
    newItems.find((t) => String(t?.name || "").toLowerCase() === "magpie" && Number(t.status) === 1) ||
    newItems.find((t) => Number(t?.status) === 1);

  if (created) {
    const direct = normalizeApiKey(created.key);
    if (direct) return direct;
    if (created.id !== undefined && created.id !== null) {
      const revealRes = await fetchImpl(`${origin}/api/token/${created.id}/key`, {
        method: "POST",
        headers: buildSessionHeaders(creds, { refererPath: "/console/token", includeJson: true }),
        body: "{}",
        signal,
      });
      const { json: revealJson } = await readJsonSafe(revealRes);
      const revealed = normalizeApiKey(revealJson?.data?.key || revealJson?.key);
      if (revealed) return revealed;
      if (isSecurityVerificationError(revealJson?.message)) {
        throw new Error(revealJson.message);
      }
    }
  }

  throw new Error("未能自动获取 API Key，请在控制台手动创建后填写");
}

function hasLeadingZeroBits(hashBuffer, difficultyBits) {
  const fullBytes = Math.floor(difficultyBits / 8);
  const remBits = difficultyBits % 8;
  for (let i = 0; i < fullBytes; i += 1) {
    if (hashBuffer[i] !== 0) return false;
  }
  if (remBits > 0) {
    const mask = 0xff << (8 - remBits);
    if ((hashBuffer[fullBytes] & mask) !== 0) return false;
  }
  return true;
}

export function solvePowChallenge(challenge, maxIterations = 2_000_000) {
  const challengeId = challenge?.challenge_id || challenge?.id;
  const prefix = String(challenge?.prefix ?? "");
  const difficulty = Number(challenge?.difficulty ?? 0);
  if (!challengeId || !prefix || !Number.isFinite(difficulty) || difficulty <= 0) {
    return null;
  }
  for (let n = 0; n < maxIterations; n += 1) {
    const nonce = n.toString(16).padStart(8, "0");
    const digest = crypto.createHash("sha256").update(prefix + nonce).digest();
    if (hasLeadingZeroBits(digest, difficulty)) {
      return { pow_challenge: String(challengeId), pow_nonce: nonce };
    }
  }
  return null;
}

export async function fetchPowSolutionIfNeeded(creds, fetchImpl = fetch, { signal } = {}) {
  const origin = normalizeBaseUrl(creds?.baseUrl);
  try {
    const res = await fetchImpl(`${origin}/api/user/pow/challenge?action=checkin`, {
      method: "GET",
      headers: buildSessionHeaders(creds, { refererPath: "/console/personal" }),
      signal,
    });
    if (!res.ok) return null;
    const { json } = await readJsonSafe(res);
    const data = json?.data || json;
    if (!data?.challenge_id || !data?.prefix || !data?.difficulty) return null;
    return solvePowChallenge(data);
  } catch {
    return null;
  }
}

export async function getCheckinStatus(creds, fetchImpl = fetch, { signal } = {}) {
  const origin = normalizeBaseUrl(creds?.baseUrl);
  const res = await fetchImpl(`${origin}/api/user/checkin`, {
    method: "GET",
    headers: buildSessionHeaders(creds, { refererPath: "/console/personal" }),
    signal,
  });
  const { json, text } = await readJsonSafe(res);
  if (res.status === 401 || res.status === 403) {
    const err = new Error(json?.message || "登录态已失效，请重新登录");
    err.status = res.status;
    err.signIn = "expired";
    throw err;
  }
  if (!res.ok) {
    const err = new Error(json?.message || text?.slice(0, 180) || `HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return json?.data || {};
}

function isCaptchaOrChallenge(res, text, message) {
  const combined = `${message || ""} ${text || ""}`.toLowerCase();
  if (res.status === 403 && (combined.includes("cloudflare") || combined.includes("just a moment"))) {
    return true;
  }
  return (
    combined.includes("turnstile") ||
    combined.includes("captcha") ||
    combined.includes("验证码") ||
    combined.includes("人机验证")
  );
}

function isAlreadyCheckedInMessage(msg) {
  const text = String(msg || "").toLowerCase();
  return (
    text.includes("今日已签到") ||
    text.includes("已经签到") ||
    text.includes("已签到") ||
    text.includes("already checked in") ||
    text.includes("already signed")
  );
}

function extractTodayAwardFromStatus(statusData) {
  const records = statusData?.stats?.records;
  if (!Array.isArray(records) || records.length === 0) return 0;
  const latest = records[0];
  return Number(latest?.quota_awarded) || 0;
}

export async function performCheckin(creds, fetchImpl = fetch, { signal } = {}) {
  if (!creds?.cookie && !creds?.accessToken) {
    return {
      outcome: "ineligible",
      message: "仅 API Key 登录无法打卡，请使用浏览器登录或配置 Cookie",
    };
  }
  if (!creds?.userId) {
    return {
      outcome: "ineligible",
      message: "缺少 New-Api-User 用户 ID，请重新通过浏览器登录",
    };
  }

  const origin = normalizeBaseUrl(creds.baseUrl);
  const siteStatus = await fetchSiteStatus(origin, fetchImpl, { signal });
  const quotaPerUnit = siteStatus.quotaPerUnit || DEFAULT_QUOTA_PER_UNIT;
  const currencyType = siteStatus.currencyType || DEFAULT_CURRENCY_TYPE;

  // 1. Pre-check current check-in status
  let preStatus = null;
  try {
    preStatus = await getCheckinStatus(creds, fetchImpl, { signal });
  } catch (err) {
    if (err?.signIn === "expired") {
      return {
        outcome: "failed",
        message: "登录态已失效，请在 Magpie 中重新浏览器登录",
      };
    }
    // Non-fatal: continue to POST attempt
  }

  if (preStatus && preStatus.enabled === false) {
    return {
      outcome: "inactive",
      message: "站点当前未开启每日打卡活动",
    };
  }

  if (preStatus?.stats?.checked_in_today === true) {
    const awarded = extractTodayAwardFromStatus(preStatus);
    const totalDays = Number(preStatus?.stats?.total_checkins) || undefined;
    const rewardText = awarded > 0 ? `（今日已领 ${formatQuota(awarded, quotaPerUnit, currencyType)}）` : "";
    return {
      outcome: "done",
      ...(totalDays ? { streak: totalDays } : {}),
      message: `今日已完成打卡${rewardText}`,
    };
  }

  // 2. Solve optional PoW challenge if site requires it
  const pow = await fetchPowSolutionIfNeeded(creds, fetchImpl, { signal });
  const postUrl = new URL(`${origin}/api/user/checkin`);
  if (pow) {
    postUrl.searchParams.set("pow_challenge", pow.pow_challenge);
    postUrl.searchParams.set("pow_nonce", pow.pow_nonce);
  }

  // 3. Submit POST /api/user/checkin
  const res = await fetchImpl(postUrl.toString(), {
    method: "POST",
    headers: buildSessionHeaders(creds, { refererPath: "/console/personal", includeJson: true }),
    body: "{}",
    signal,
  });
  const { json, text } = await readJsonSafe(res);
  const msg = String(json?.message || "");

  if (isCaptchaOrChallenge(res, text, msg)) {
    return {
      outcome: "captcha",
      message: `需要人机验证，请前往 ${origin}/console/personal 手动打卡`,
    };
  }

  if (res.status === 401 || res.status === 403) {
    return {
      outcome: "failed",
      message: "登录态已过期，请重新浏览器登录",
    };
  }

  if (isAlreadyCheckedInMessage(msg)) {
    return {
      outcome: "done",
      message: msg || "今日已打卡",
    };
  }

  if (res.ok && json?.success) {
    let awardedQuota = Number(json?.data?.quota_awarded) || 0;
    let streak = Number(preStatus?.stats?.total_checkins) ? Number(preStatus.stats.total_checkins) + 1 : undefined;

    if (!awardedQuota) {
      try {
        const afterStatus = await getCheckinStatus(creds, fetchImpl, { signal });
        awardedQuota = extractTodayAwardFromStatus(afterStatus);
        if (afterStatus?.stats?.total_checkins) {
          streak = Number(afterStatus.stats.total_checkins);
        }
      } catch {
        // ignore follow-up read error
      }
    }

    const creditAmount = quotaToAmount(awardedQuota, quotaPerUnit);
    const formatted = formatQuota(awardedQuota, quotaPerUnit, currencyType);
    return {
      outcome: "claimed",
      ...(creditAmount > 0 ? { credit: creditAmount } : {}),
      ...(streak ? { streak } : {}),
      message: awardedQuota > 0 ? `打卡成功，获得 ${formatted}` : msg || "打卡成功",
    };
  }

  return {
    outcome: "failed",
    message: msg || `打卡失败（HTTP ${res.status}）`,
  };
}

function inferModelMeta(modelId, pricingInfo) {
  const lower = String(modelId || "").toLowerCase();
  const isReasoning =
    lower.includes("thinking") ||
    lower.includes("reason") ||
    /\bo[134](-|$)/.test(lower) ||
    lower.includes("r1") ||
    lower.includes("claude-opus") ||
    lower.includes("claude-sonnet") ||
    lower.includes("gpt-5") ||
    lower.includes("gemini-2.5") ||
    lower.includes("gemini-3") ||
    lower.includes("gemini-4");

  const supportsImage =
    lower.includes("vision") ||
    lower.includes("gpt-4o") ||
    lower.includes("gpt-5") ||
    lower.includes("claude") ||
    lower.includes("gemini") ||
    lower.includes("qwen-vl") ||
    lower.includes("grok");

  const context =
    lower.includes("gemini") ? 1000000 : lower.includes("claude") ? 200000 : lower.includes("gpt-5") ? 256000 : 128000;
  const output = lower.includes("claude") || lower.includes("gpt-5") ? 32768 : 16384;

  const entry = {
    id: modelId,
    name: modelId,
    limit: { context, output },
    tool_call: true,
    reasoning: isReasoning,
    modalities: {
      input: supportsImage ? ["text", "image"] : ["text"],
      output: ["text"],
    },
    // Keep output.text = true so Magpie host plugins.go never filters the model out
    capabilities: {
      output: { text: true },
    },
  };

  if (pricingInfo && pricingInfo.quota_type === 0 && Number(pricingInfo.model_ratio) > 0) {
    const inputCost = Number((Number(pricingInfo.model_ratio) * 2).toFixed(4));
    const completionRatio = Number(pricingInfo.completion_ratio) || 1;
    const outputCost = Number((inputCost * completionRatio).toFixed(4));
    entry.cost = {
      input: inputCost,
      output: outputCost,
      ...(Number(pricingInfo.cache_ratio) > 0
        ? { cache_read: Number((inputCost * Number(pricingInfo.cache_ratio)).toFixed(4)) }
        : {}),
    };
  }

  return entry;
}

export async function fetchAccountModels(creds, fetchImpl = fetch, { signal } = {}) {
  const origin = normalizeBaseUrl(creds?.baseUrl);
  const pricingMap = new Map();

  // 1. Fetch public pricing metadata
  try {
    const pRes = await fetchImpl(`${origin}/api/pricing`, {
      method: "GET",
      headers: { Accept: "application/json", "User-Agent": DEFAULT_USER_AGENT },
      signal,
    });
    const { json: pJson } = await readJsonSafe(pRes);
    if (pRes.ok && Array.isArray(pJson?.data)) {
      for (const item of pJson.data) {
        if (item?.model_name) {
          pricingMap.set(String(item.model_name), item);
        }
      }
    }
  } catch {
    // non-fatal
  }

  let modelIds = [];

  // 2. Prefer /v1/models with API key (returns exact models available to the token)
  if (creds?.apiKey) {
    try {
      const mRes = await fetchImpl(`${origin}/v1/models`, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${creds.apiKey}`,
          Accept: "application/json",
          "User-Agent": DEFAULT_USER_AGENT,
        },
        signal,
      });
      const { json: mJson } = await readJsonSafe(mRes);
      if (mRes.ok && Array.isArray(mJson?.data)) {
        modelIds = mJson.data.map((m) => String(m?.id || "")).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }

  // 3. Fallback to /api/user/models with session credentials
  if (modelIds.length === 0 && (creds?.cookie || creds?.accessToken) && creds?.userId) {
    try {
      const uRes = await fetchImpl(`${origin}/api/user/models`, {
        method: "GET",
        headers: buildSessionHeaders(creds, { refererPath: "/dashboard/models" }),
        signal,
      });
      const { json: uJson } = await readJsonSafe(uRes);
      if (uRes.ok && Array.isArray(uJson?.data)) {
        modelIds = uJson.data.map((m) => String(m || "")).filter(Boolean);
      }
    } catch {
      // fall through
    }
  }

  // 4. Fallback to pricing catalog if still empty
  if (modelIds.length === 0 && pricingMap.size > 0) {
    modelIds = Array.from(pricingMap.keys());
  }

  if (modelIds.length === 0) {
    return { ...FALLBACK_MODELS };
  }

  const uniqueIds = Array.from(new Set(modelIds)).sort((a, b) => a.localeCompare(b));
  const result = {};
  for (const id of uniqueIds) {
    result[id] = inferModelMeta(id, pricingMap.get(id));
  }
  return result;
}
