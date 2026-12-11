import {
  computeUserBalanceQuota,
  ensureApiKey,
  extractCredentials,
  fetchAccountModels,
  fetchSiteStatus,
  fetchUserSelf,
  formatCurrency,
  formatQuota,
  getCheckinStatus,
  normalizeApiKey,
  normalizeCookieHeader,
  performCheckin,
  quotaToAmount,
  tryEnsureApiKey,
} from "./lib/api.mjs";
import { launchBrowserLogin } from "./lib/browser-login.mjs";
import {
  DEFAULT_BASE_URL,
  FALLBACK_MODELS,
  PROVIDER_ID,
  PROVIDER_NAME,
  ROUTE_OPTIONS,
  getDefaultProfileDir,
  normalizeBaseUrl,
} from "./lib/constants.mjs";

function resolvePluginOptions(options) {
  return options && typeof options === "object" ? options : {};
}

function buildLoginResult({ baseUrl, apiKey, user, userId, cookie, accessToken, authMode, apiKeyWarning }) {
  const uid = String(user?.id || userId || "").trim();
  const username = String(user?.username || "").trim();
  const displayName = String(user?.display_name || "").trim();
  const email = String(user?.email || "").trim();
  const group = String(user?.group || "default").trim();
  const accountId = email || username || (uid ? `user-${uid}` : "gemai-account");
  const normalizedKey = normalizeApiKey(apiKey);
  const normalizedCookie = normalizeCookieHeader(cookie);

  const metadata = {
    baseUrl: normalizeBaseUrl(baseUrl),
    authMode,
    ...(uid ? { userId: uid } : {}),
    ...(normalizedCookie ? { cookie: normalizedCookie } : {}),
    ...(accessToken ? { accessToken } : {}),
    ...(normalizedKey ? { apiKey: normalizedKey } : {}),
    ...(apiKeyWarning && !normalizedKey ? { apiKeyWarning } : {}),
    ...(username ? { username } : {}),
    ...(displayName ? { displayName } : {}),
    ...(email ? { email } : {}),
    ...(group ? { group } : {}),
  };

  if (normalizedKey) {
    return {
      type: "success",
      key: normalizedKey,
      accountId,
      ...(uid ? { uid } : {}),
      metadata,
    };
  }

  // Session-only sign-in (e.g., site requires security verification to reveal/create plaintext API keys).
  // Saved as oauth shape so check-in, balance, and model catalog work immediately without blocking login.
  return {
    type: "success",
    refresh: normalizedCookie || accessToken || `session:${uid}`,
    access: normalizedCookie || accessToken || `session:${uid}`,
    expires: 0,
    accountId,
    ...(uid ? { uid } : {}),
    metadata,
  };
}

export const GemAIAuthPlugin = async (input = {}, rawOptions = {}) => {
  const options = resolvePluginOptions(rawOptions);
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const browserLoginImpl = options.browserLoginImpl || launchBrowserLogin;
  const defaultBaseUrl = normalizeBaseUrl(
    options.baseUrl || process.env.GEMAI_BASE_URL || DEFAULT_BASE_URL
  );
  const magpieCaps = input?.magpie || {};

  return {
    config: async (cfg) => {
      cfg.provider ??= {};
      cfg.provider[PROVIDER_ID] ??= {
        name: PROVIDER_NAME,
        npm: "@ai-sdk/openai-compatible",
        api: `${defaultBaseUrl}/v1`,
        models: { ...FALLBACK_MODELS },
      };
    },

    auth: {
      provider: PROVIDER_ID,
      maxConcurrency: 6,

      methods: [
        {
          type: "oauth",
          label: "浏览器一键登录（支持自动打卡）",
          prompts: [
            {
              type: "select",
              key: "baseUrl",
              message: "选择线路域名",
              options: ROUTE_OPTIONS,
            },
            {
              type: "password",
              key: "apiKey",
              message: "API Key（可选，留空自动获取；若站点开启安全验证可在此填入 sk-...）",
              placeholder: "sk-...（可留空）",
            },
          ],
          async authorize(inputs = {}, ctx = {}) {
            const baseUrl = normalizeBaseUrl(inputs?.baseUrl || defaultBaseUrl);
            const manualApiKey = normalizeApiKey(inputs?.apiKey || "");
            const profileDir = options.browserProfileDir || getDefaultProfileDir();
            return {
              url: `${baseUrl}/dashboard/models`,
              instructions:
                "已弹出持久化登录窗口（登录态保存在 ~/.config/magpie/gemai-browser-profile）。请在浏览器中完成登录，登录成功后窗口会自动关闭并抓取会话；若站点开启了安全验证拦截明文密钥，登录仍会完成且自动打卡可用。",
              method: "auto",
              async callback(_code, cbCtx = {}) {
                const signal = cbCtx?.signal || ctx?.signal;
                try {
                  const session = await browserLoginImpl({
                    baseUrl,
                    profileDir,
                    browserPath: options.browserPath,
                    signal,
                  });
                  const creds = {
                    baseUrl: session.baseUrl,
                    cookie: session.cookieHeader,
                    userId: session.userId,
                  };
                  let apiKey = manualApiKey;
                  let apiKeyWarning = "";
                  if (!apiKey) {
                    const keyRes = await tryEnsureApiKey(creds, fetchImpl, { signal });
                    apiKey = keyRes.apiKey;
                    apiKeyWarning = keyRes.warning;
                  }
                  return buildLoginResult({
                    baseUrl: session.baseUrl,
                    apiKey,
                    apiKeyWarning,
                    user: session.user,
                    userId: session.userId,
                    cookie: session.cookieHeader,
                    authMode: "browser",
                  });
                } catch (err) {
                  const msg = err?.message === "ABORTED" ? "已取消浏览器登录" : err?.message || "浏览器登录失败";
                  return { type: "failed", error: msg.slice(0, 480) };
                }
              },
            };
          },
        },
        {
          type: "api",
          label: "Cookie / 系统令牌登录（支持自动打卡）",
          prompts: [
            {
              type: "select",
              key: "baseUrl",
              message: "选择线路域名",
              options: ROUTE_OPTIONS,
            },
            {
              type: "text",
              key: "userId",
              message: "New-Api-User 用户 ID（数字，控制台请求头可查看）",
              placeholder: "例如：12345",
              validate: (v) => (/^\d+$/.test(String(v || "").trim()) ? undefined : "请输入纯数字用户 ID"),
            },
            {
              type: "password",
              key: "cookie",
              message: "浏览器 session Cookie（留空则使用下方系统 Access Token）",
              placeholder: "session=... 或完整 Cookie",
            },
            {
              type: "password",
              key: "accessToken",
              message: "系统 Access Token（若已填 Cookie 可留空）",
              placeholder: "个人设置里生成的系统访问令牌",
            },
            {
              type: "password",
              key: "apiKey",
              message: "API Key（可选，留空自动获取；若开启安全验证请手动粘贴）",
              placeholder: "sk-...",
            },
          ],
          async authorize(inputs = {}, ctx = {}) {
            const baseUrl = normalizeBaseUrl(inputs?.baseUrl || defaultBaseUrl);
            const userId = String(inputs?.userId || "").trim();
            const cookie = normalizeCookieHeader(inputs?.cookie || "");
            const accessToken = String(inputs?.accessToken || "").trim();
            const manualApiKey = normalizeApiKey(inputs?.apiKey || "");

            if (!cookie && !accessToken) {
              return { type: "failed", error: "请至少填写 Cookie 或系统 Access Token 中的一项" };
            }

            const creds = { baseUrl, userId, cookie, accessToken };
            try {
              const user = await fetchUserSelf(creds, fetchImpl, { signal: ctx?.signal });
              let apiKey = manualApiKey;
              let apiKeyWarning = "";
              if (!apiKey) {
                const keyRes = await tryEnsureApiKey(creds, fetchImpl, { signal: ctx?.signal });
                apiKey = keyRes.apiKey;
                apiKeyWarning = keyRes.warning;
              }
              return buildLoginResult({
                baseUrl,
                apiKey,
                apiKeyWarning,
                user,
                userId: String(user.id || userId),
                cookie,
                accessToken,
                authMode: cookie ? "cookie" : "access_token",
              });
            } catch (err) {
              return {
                type: "failed",
                error: String(err?.message || "验证会话失败").slice(0, 480),
              };
            }
          },
        },
        {
          type: "api",
          label: "仅 API Key 登录（不支持打卡）",
          placeholder: "sk-...",
          prompts: [
            {
              type: "select",
              key: "baseUrl",
              message: "选择线路域名",
              options: ROUTE_OPTIONS,
            },
            {
              type: "password",
              key: "apiKey",
              message: "哈基米 API Key",
              placeholder: "sk-...",
              validate: (v) => (String(v || "").trim().length >= 8 ? undefined : "请输入有效的 API Key"),
            },
          ],
          async authorize(inputs = {}) {
            const baseUrl = normalizeBaseUrl(inputs?.baseUrl || defaultBaseUrl);
            const apiKey = normalizeApiKey(inputs?.apiKey || "");
            if (!apiKey) {
              return { type: "failed", error: "请输入有效的 API Key" };
            }
            return {
              type: "success",
              key: apiKey,
              accountId: `key-${apiKey.slice(-6)}`,
              metadata: {
                baseUrl,
                apiKey,
                authMode: "api_key",
              },
            };
          },
        },
      ],

      async loader(getAuth) {
        const auth = await getAuth();
        const creds = extractCredentials(auth, options);
        const baseURL = `${creds.baseUrl}/v1`;
        if (!creds.apiKey) {
          return {
            baseURL,
            async fetch() {
              return new Response(
                JSON.stringify({
                  error: {
                    message:
                      "当前账号未绑定明文 API Key（站点安全验证阻止了自动读取）。请重新登录并在可选 API Key 栏粘贴 sk-...，或先在控制台完成安全验证。",
                    type: "authentication_error",
                  },
                }),
                { status: 403, headers: { "content-type": "application/json" } }
              );
            },
          };
        }
        return {
          baseURL,
          apiKey: creds.apiKey,
          async fetch(reqInput, reqInit) {
            const headers = new Headers(reqInit?.headers);
            headers.set("authorization", `Bearer ${creds.apiKey}`);
            return fetchImpl(reqInput, { ...reqInit, headers });
          },
        };
      },

      async usage(getAuth) {
        const auth = await getAuth();
        const creds = extractCredentials(auth, options);

        const baseActions = magpieCaps?.cardActions
          ? [
              ...(creds.cookie || creds.accessToken
                ? [
                    {
                      id: "checkin-now",
                      label: "Check in now",
                      labels: { zh: "立即打卡", "zh-TW": "立即打卡" },
                    },
                  ]
                : []),
              ...(!creds.apiKey
                ? [
                    {
                      id: "open-tokens",
                      label: "API Keys",
                      labels: { zh: "复制 API Key", "zh-TW": "複製 API Key" },
                    },
                  ]
                : []),
              {
                id: "open-dashboard",
                label: "Open console",
                labels: { zh: "打开控制台", "zh-TW": "打開控制台" },
              },
            ]
          : undefined;

        if (!creds.cookie && !creds.accessToken) {
          return {
            plan: "API Key",
            user: creds.username || auth?.accountId || undefined,
            windows: [
              {
                name: "打卡状态",
                display: "仅 API Key 登录（使用浏览器登录可查余额并自动打卡）",
                aside: true,
              },
            ],
            ...(baseActions ? { actions: baseActions } : {}),
          };
        }

        try {
          const [siteStatus, user, checkinStatus] = await Promise.all([
            fetchSiteStatus(creds.baseUrl, fetchImpl),
            fetchUserSelf(creds, fetchImpl),
            getCheckinStatus(creds, fetchImpl).catch(() => null),
          ]);

          const quotaPerUnit = siteStatus.quotaPerUnit;
          const currencyType = siteStatus.currencyType;
          const { rechargeQuota, giftQuota, totalQuota } = computeUserBalanceQuota(user);
          const remainAmount = quotaToAmount(totalQuota, quotaPerUnit);
          const rechargeAmount = quotaToAmount(rechargeQuota, quotaPerUnit);
          const giftAmount = quotaToAmount(giftQuota, quotaPerUnit);
          const usedAmount = quotaToAmount(user.used_quota, quotaPerUnit);
          const balanceText = formatCurrency(remainAmount, currencyType);
          const balanceDetailText =
            giftQuota > 0
              ? `${balanceText}（充值 ${formatCurrency(rechargeAmount, currencyType)} · 赠送 ${formatCurrency(giftAmount, currencyType)}）`
              : balanceText;
          const usedText = formatCurrency(usedAmount, currencyType);

          const checkedToday = checkinStatus?.stats?.checked_in_today === true;
          const totalCheckins = Number(checkinStatus?.stats?.total_checkins) || 0;
          const checkinSummary =
            checkinStatus?.enabled === false
              ? "站点未开启打卡"
              : checkedToday
                ? `今日已打卡${totalCheckins > 0 ? ` · 累计 ${totalCheckins} 天` : ""}`
                : `今日未打卡${totalCheckins > 0 ? ` · 累计 ${totalCheckins} 天` : ""}`;

          const windows = [
            {
              name: "账户余额",
              balance: remainAmount,
              balanceText: balanceDetailText,
              unit: currencyType,
            },
            {
              name: "已用额度",
              display: `${usedText}（请求 ${Number(user.request_count) || 0} 次）`,
              aside: true,
            },
            {
              name: "每日打卡",
              display: checkinSummary,
              aside: true,
            },
          ];

          if (!creds.apiKey) {
            windows.push({
              name: "API Key",
              display: "未绑定明文 Key（自动打卡正常；调用模型请重登并粘贴 sk-...）",
              aside: true,
            });
          }

          return {
            plan: user.group || creds.group || "default",
            user: user.display_name || user.username || user.email || creds.username,
            balance: balanceText,
            signIn: "kept",
            windows,
            ...(baseActions ? { actions: baseActions } : {}),
          };
        } catch (err) {
          return {
            error: String(err?.message || "读取余额失败").slice(0, 280),
            ...(err?.signIn ? { signIn: err.signIn } : {}),
            windows: [],
            ...(baseActions ? { actions: baseActions } : {}),
          };
        }
      },

      async checkin(getAuth) {
        if (options.autoCheckin === false) {
          return {
            outcome: "inactive",
            message: "已在插件 Options 中关闭自动打卡（autoCheckin: false）",
          };
        }
        const auth = await getAuth();
        const creds = extractCredentials(auth, options);
        return performCheckin(creds, fetchImpl);
      },

      async action(getAuth, _provider, { id, signal } = {}) {
        const auth = await getAuth();
        const creds = extractCredentials(auth, options);
        if (id === "open-dashboard") {
          return { url: `${creds.baseUrl}/console/personal` };
        }
        if (id === "open-tokens") {
          return { url: `${creds.baseUrl}/console/token` };
        }
        if (id === "checkin-now") {
          const result = await performCheckin(creds, fetchImpl, { signal });
          if (result.outcome === "failed" || result.outcome === "ineligible") {
            throw new Error(result.message || "打卡失败");
          }
          const msg = result.message || (result.outcome === "done" ? "今日已打卡" : "打卡成功");
          return {
            message: msg,
            messages: { zh: msg, "zh-TW": msg },
          };
        }
        throw new Error(`未知操作：${id}`);
      },
    },

    provider: {
      id: PROVIDER_ID,
      async models(provider, { auth } = {}) {
        const creds = extractCredentials(auth, options);
        try {
          const fetched = await fetchAccountModels(creds, fetchImpl);
          if (fetched && Object.keys(fetched).length > 0) {
            return fetched;
          }
          return provider?.models || { ...FALLBACK_MODELS };
        } catch {
          return provider?.models || { ...FALLBACK_MODELS };
        }
      },
    },
  };
};

export const _internal = {
  buildLoginResult,
  computeUserBalanceQuota,
  ensureApiKey,
  extractCredentials,
  fetchAccountModels,
  fetchSiteStatus,
  fetchUserSelf,
  formatCurrency,
  formatQuota,
  getCheckinStatus,
  normalizeApiKey,
  normalizeBaseUrl,
  normalizeCookieHeader,
  performCheckin,
  quotaToAmount,
  tryEnsureApiKey,
};
