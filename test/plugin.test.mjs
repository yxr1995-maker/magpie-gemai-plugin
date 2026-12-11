import assert from "node:assert/strict";
import test from "node:test";
import { GemAIAuthPlugin } from "../index.mjs";
import { solvePowChallenge } from "../lib/api.mjs";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function createMockFetch(routes) {
  return async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const method = (init.method || "GET").toUpperCase();
    const key = `${method} ${new URL(url).pathname}`;
    const handler = routes[key] || routes[new URL(url).pathname];
    if (!handler) {
      return jsonResponse({ success: false, message: `Unmocked ${key}` }, 404);
    }
    return handler(url, init);
  };
}

test("config hook registers gemai provider with OpenAI-compatible gateway and valid models", async () => {
  const plugin = await GemAIAuthPlugin({}, {});
  const cfg = {};
  await plugin.config(cfg);

  assert.ok(cfg.provider.gemai);
  assert.equal(cfg.provider.gemai.npm, "@ai-sdk/openai-compatible");
  assert.equal(cfg.provider.gemai.api, "https://api.gemai.cc/v1");
  const models = Object.values(cfg.provider.gemai.models);
  assert.ok(models.length > 0);
  for (const m of models) {
    assert.equal(m.capabilities?.output?.text, true);
  }
});

test("browser login method grabs session, reveals masked API key, and returns full metadata", async () => {
  const mockFetch = createMockFetch({
    "GET /api/token/": () =>
      jsonResponse({
        success: true,
        data: {
          items: [{ id: 9, name: "magpie", key: "sk-****abcd", status: 1, unlimited_quota: true }],
        },
      }),
    "POST /api/token/9/key": () =>
      jsonResponse({
        success: true,
        data: { key: "plainkey1234567890" },
      }),
  });

  const plugin = await GemAIAuthPlugin(
    {},
    {
      fetchImpl: mockFetch,
      browserLoginImpl: async ({ baseUrl }) => ({
        baseUrl,
        cookieHeader: "session=abc123; theme=dark",
        sessionCookie: "abc123",
        userId: "42",
        user: {
          id: 42,
          username: "demo",
          display_name: "Demo",
          email: "demo@example.com",
          group: "default",
        },
      }),
    }
  );

  const browserMethod = plugin.auth.methods[0];
  const authStart = await browserMethod.authorize({ baseUrl: "https://api2.gemai.cc" });
  assert.equal(authStart.method, "auto");
  const result = await authStart.callback();

  assert.equal(result.type, "success");
  assert.equal(result.key, "sk-plainkey1234567890");
  assert.equal(result.uid, "42");
  assert.equal(result.accountId, "demo@example.com");
  assert.equal(result.metadata.baseUrl, "https://api2.gemai.cc");
  assert.equal(result.metadata.userId, "42");
  assert.equal(result.metadata.cookie, "session=abc123; theme=dark");
});

test("browser login succeeds in session-only mode when site returns 需要安全验证 on key reveal", async () => {
  const mockFetch = createMockFetch({
    "GET /api/token/": () =>
      jsonResponse({
        success: true,
        data: {
          items: [{ id: 9, name: "default", key: "sk-****abcd", status: 1, unlimited_quota: true }],
        },
      }),
    "POST /api/token/9/key": () =>
      jsonResponse({
        success: false,
        message: "需要安全验证",
      }),
  });

  const plugin = await GemAIAuthPlugin(
    {},
    {
      fetchImpl: mockFetch,
      browserLoginImpl: async ({ baseUrl }) => ({
        baseUrl,
        cookieHeader: "session=abc123",
        sessionCookie: "abc123",
        userId: "42",
        user: { id: 42, username: "demo", group: "default" },
      }),
    }
  );

  const browserMethod = plugin.auth.methods[0];
  const authStart = await browserMethod.authorize({ baseUrl: "https://api.gemai.cc" });
  const result = await authStart.callback();

  assert.equal(result.type, "success");
  assert.equal(result.refresh, "session=abc123");
  assert.equal(result.metadata.userId, "42");
  assert.equal(result.metadata.apiKeyWarning, "需要安全验证");
  assert.equal(result.metadata.apiKey, undefined);
});

test("auth.checkin claims daily reward and converts quota using site quota_per_unit", async () => {
  let postHeaders = null;
  const mockFetch = createMockFetch({
    "GET /api/status": () =>
      jsonResponse({
        success: true,
        data: {
          system_name: "哈基米API站",
          checkin_enabled: true,
          quota_per_unit: 500000,
          quota_display_type: "CNY",
        },
      }),
    "GET /api/user/checkin": () =>
      jsonResponse({
        success: true,
        data: {
          enabled: true,
          stats: { checked_in_today: false, total_checkins: 4, records: [] },
        },
      }),
    "GET /api/user/pow/challenge": () => jsonResponse({ success: false }, 404),
    "POST /api/user/checkin": (_url, init) => {
      postHeaders = init.headers;
      return jsonResponse({
        success: true,
        message: "签到成功",
        data: { quota_awarded: 1250000, checkin_date: "2026-12-10" },
      });
    },
  });

  const plugin = await GemAIAuthPlugin({}, { fetchImpl: mockFetch });
  const res = await plugin.auth.checkin(async () => ({
    type: "oauth",
    refresh: "session=xyz",
    access: "session=xyz",
    expires: 0,
    metadata: {
      baseUrl: "https://api.gemai.cc",
      cookie: "session=xyz",
      userId: "1001",
    },
  }));

  assert.equal(res.outcome, "claimed");
  assert.equal(res.credit, 2.5);
  assert.equal(res.streak, 5);
  assert.match(res.message, /¥2\.50/);
  assert.equal(postHeaders["New-Api-User"], "1001");
  assert.equal(postHeaders.Cookie, "session=xyz");
});

test("auth.checkin returns done when already checked in today", async () => {
  const mockFetch = createMockFetch({
    "GET /api/status": () =>
      jsonResponse({
        success: true,
        data: { checkin_enabled: true, quota_per_unit: 500000, quota_display_type: "CNY" },
      }),
    "GET /api/user/checkin": () =>
      jsonResponse({
        success: true,
        data: {
          enabled: true,
          stats: {
            checked_in_today: true,
            total_checkins: 12,
            records: [{ checkin_date: "2026-12-10", quota_awarded: 500000 }],
          },
        },
      }),
  });

  const plugin = await GemAIAuthPlugin({}, { fetchImpl: mockFetch });
  const res = await plugin.auth.checkin(async () => ({
    type: "api",
    key: "sk-test",
    metadata: { baseUrl: "https://api.gemai.cc", cookie: "session=xyz", userId: "1001" },
  }));

  assert.equal(res.outcome, "done");
  assert.equal(res.streak, 12);
  assert.match(res.message, /¥1\.00/);
});

test("auth.checkin respects plugin options autoCheckin=false", async () => {
  const plugin = await GemAIAuthPlugin({}, { autoCheckin: false });
  const res = await plugin.auth.checkin(async () => ({
    type: "api",
    key: "sk-test",
    metadata: { baseUrl: "https://api.gemai.cc", cookie: "session=xyz", userId: "1001" },
  }));
  assert.equal(res.outcome, "inactive");
});

test("solvePowChallenge finds valid sha256 nonce for leading zero bits", () => {
  const sol = solvePowChallenge({
    challenge_id: "ch-1",
    prefix: "gemai-test:",
    difficulty: 8,
  });
  assert.ok(sol);
  assert.equal(sol.pow_challenge, "ch-1");
  assert.equal(sol.pow_nonce.length, 8);
});

test("auth.usage and auth.action expose balance, check-in status, and card actions", async () => {
  const mockFetch = createMockFetch({
    "GET /api/status": () =>
      jsonResponse({
        success: true,
        data: { checkin_enabled: true, quota_per_unit: 500000, quota_display_type: "CNY" },
      }),
    "GET /api/user/self": () =>
      jsonResponse({
        success: true,
        data: {
          id: 7,
          username: "demo",
          display_name: "Demo",
          group: "default",
          quota: 5000000,
          used_quota: 1500000,
          request_count: 88,
        },
      }),
    "GET /api/user/checkin": () =>
      jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: false, total_checkins: 3, records: [] } },
      }),
  });

  const plugin = await GemAIAuthPlugin({ magpie: { cardActions: true } }, { fetchImpl: mockFetch });
  const getAuth = async () => ({
    type: "api",
    key: "sk-test",
    metadata: { baseUrl: "https://api.gemai.cc", cookie: "session=abc", userId: "7" },
  });

  const usage = await plugin.auth.usage(getAuth);
  assert.equal(usage.balance, "¥10.00");
  assert.equal(usage.user, "Demo");
  assert.equal(usage.windows[0].balance, 10);
  assert.equal(usage.actions.length, 2);
  assert.equal(usage.actions[0].id, "checkin-now");

  const openRes = await plugin.auth.action(getAuth, {}, { id: "open-dashboard" });
  assert.equal(openRes.url, "https://api.gemai.cc/console/personal");
});

test("provider.models loads /v1/models merged with /api/pricing and keeps output.text=true", async () => {
  const mockFetch = createMockFetch({
    "GET /api/pricing": () =>
      jsonResponse({
        success: true,
        data: [
          {
            model_name: "gpt-5.6-terra",
            quota_type: 0,
            model_ratio: 10,
            completion_ratio: 4,
            cache_ratio: 0.1,
          },
          {
            model_name: "[官]gemini-3.1-flash-image-preview",
            quota_type: 1,
            model_price: 2,
          },
        ],
      }),
    "GET /v1/models": () =>
      jsonResponse({
        data: [{ id: "gpt-5.6-terra" }, { id: "[官]gemini-3.1-flash-image-preview" }],
      }),
  });

  const plugin = await GemAIAuthPlugin({}, { fetchImpl: mockFetch });
  const models = await plugin.provider.models(
    { models: {} },
    { auth: { type: "api", key: "sk-test", metadata: { baseUrl: "https://api.gemai.cc" } } }
  );

  assert.ok(models["gpt-5.6-terra"]);
  assert.ok(models["[官]gemini-3.1-flash-image-preview"]);
  assert.equal(models["gpt-5.6-terra"].capabilities.output.text, true);
  assert.equal(models["[官]gemini-3.1-flash-image-preview"].capabilities.output.text, true);
  assert.equal(models["gpt-5.6-terra"].cost.input, 20);
  assert.equal(models["gpt-5.6-terra"].cost.output, 80);
});

test("auth.usage sums recharge quota and gift_quota (total_quota) for current balance", async () => {
  const mockFetch = createMockFetch({
    "GET /api/status": () =>
      jsonResponse({
        success: true,
        data: { checkin_enabled: true, quota_per_unit: 500000, quota_display_type: "CNY" },
      }),
    "GET /api/user/self": () =>
      jsonResponse({
        success: true,
        data: {
          id: 100001,
          username: "demo_user",
          group: "default",
          quota: 0,
          gift_quota: 99580000,
          total_quota: 99580000,
          used_quota: 217870000,
          request_count: 88,
        },
      }),
    "GET /api/user/checkin": () =>
      jsonResponse({
        success: true,
        data: { enabled: true, stats: { checked_in_today: true, total_checkins: 34, records: [] } },
      }),
  });

  const plugin = await GemAIAuthPlugin({ magpie: { cardActions: true } }, { fetchImpl: mockFetch });
  const usage = await plugin.auth.usage(async () => ({
    type: "oauth",
    refresh: "session=abc",
    access: "session=abc",
    expires: 0,
    metadata: { baseUrl: "https://api.gemai.cc", cookie: "session=abc", userId: "100001" },
  }));

  assert.equal(usage.balance, "¥199.16");
  assert.equal(usage.windows[0].balance, 199.16);
  assert.match(usage.windows[0].balanceText, /¥199\.16/);
  assert.match(usage.windows[0].balanceText, /赠送 ¥199\.16/);
});
