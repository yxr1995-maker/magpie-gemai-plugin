import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { getDefaultProfileDir, normalizeBaseUrl } from "./constants.mjs";

const BROWSER_CANDIDATES = {
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
    "/Applications/Arc.app/Contents/MacOS/Arc",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
  ],
  linux: [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
    "/usr/bin/brave-browser",
  ],
  win32: [
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\BraveSoftware\\Brave-Browser\\Application\\brave.exe",
  ],
};

export function findBrowserExecutable(customPath) {
  const candidates = [
    customPath,
    process.env.GEMAI_BROWSER_PATH,
    ...(BROWSER_CANDIDATES[process.platform] || []),
  ].filter(Boolean);

  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // ignore
    }
  }
  return null;
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error("ABORTED"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("ABORTED"));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.ws = null;
    this.nextId = 1;
    this.pending = new Map();
  }

  connect() {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      ws.onopen = () => resolve();
      ws.onerror = (err) => reject(err instanceof Error ? err : new Error("CDP WebSocket error"));
      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data));
          if (msg.id && this.pending.has(msg.id)) {
            const { resolve: res, reject: rej } = this.pending.get(msg.id);
            this.pending.delete(msg.id);
            if (msg.error) {
              rej(new Error(msg.error.message || "CDP error"));
            } else {
              res(msg.result);
            }
          }
        } catch {
          // ignore parse error
        }
      };
      ws.onclose = () => {
        for (const { reject: rej } of this.pending.values()) {
          rej(new Error("CDP connection closed"));
        }
        this.pending.clear();
      };
    });
  }

  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new Error("CDP socket not open"));
        return;
      }
      const id = this.nextId++;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function waitForCdpTarget(port, origin, signal, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw new Error("ABORTED");
    try {
      const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal });
      if (res.ok) {
        const list = await res.json();
        const page =
          list.find((t) => t.type === "page" && String(t.url || "").startsWith(origin)) ||
          list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) {
          return page;
        }
      }
    } catch {
      // browser still starting
    }
    await sleep(300, signal);
  }
  throw new Error("未能连接到浏览器调试端口，请检查浏览器是否正常启动");
}

const PROBE_SESSION_EXPR = `
(async () => {
  try {
    let uid = "";
    try {
      uid = localStorage.getItem("uid") || "";
      if (!uid) {
        const rawUser = localStorage.getItem("user");
        if (rawUser) {
          const parsed = JSON.parse(rawUser);
          if (parsed && parsed.id) uid = String(parsed.id);
        }
      }
    } catch (_) {}
    const headers = { "Accept": "application/json" };
    if (uid) headers["New-Api-User"] = uid;
    const res = await fetch("/api/user/self", {
      method: "GET",
      credentials: "include",
      headers
    });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json || !json.success || !json.data || !json.data.id) return null;
    return {
      userId: String(json.data.id),
      user: json.data
    };
  } catch (_) {
    return null;
  }
})()
`;

export async function launchBrowserLogin({
  baseUrl,
  profileDir,
  browserPath,
  signal,
  timeoutMs = 5 * 60 * 1000,
} = {}) {
  const origin = normalizeBaseUrl(baseUrl);
  const executable = findBrowserExecutable(browserPath);
  if (!executable) {
    throw new Error(
      "未找到支持的 Chromium 内核浏览器（Chrome / Edge / Brave / Arc），可设置环境变量 GEMAI_BROWSER_PATH 或改用 Cookie 登录"
    );
  }

  const userDataDir = path.resolve(profileDir || getDefaultProfileDir());
  fs.mkdirSync(userDataDir, { recursive: true });

  const port = await getFreePort();
  const startUrl = `${origin}/dashboard/models`;

  const child = spawn(
    executable,
    [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1180,820",
      startUrl,
    ],
    {
      stdio: "ignore",
      detached: false,
    }
  );

  let exited = false;
  child.on("exit", () => {
    exited = true;
  });

  const cleanup = () => {
    try {
      if (!exited) child.kill("SIGTERM");
    } catch {
      // ignore
    }
  };

  const onAbort = () => cleanup();
  signal?.addEventListener("abort", onAbort, { once: true });

  let cdp = null;
  try {
    const target = await waitForCdpTarget(port, origin, signal);
    cdp = new CDPClient(target.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send("Network.enable").catch(() => {});

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (signal?.aborted) throw new Error("ABORTED");
      if (exited) {
        throw new Error("登录窗口已关闭，未检测到登录状态");
      }

      try {
        const evalRes = await cdp.send("Runtime.evaluate", {
          expression: PROBE_SESSION_EXPR,
          awaitPromise: true,
          returnByValue: true,
        });

        const probe = evalRes?.result?.value;
        if (probe && probe.userId && probe.user) {
          const cookieRes = await cdp.send("Network.getCookies", { urls: [origin] });
          const cookies = Array.isArray(cookieRes?.cookies) ? cookieRes.cookies : [];
          const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join("; ");
          const sessionCookie = cookies.find((c) => c.name === "session")?.value || "";

          if (cookieHeader) {
            await cdp.send("Browser.close").catch(() => {});
            return {
              baseUrl: origin,
              cookieHeader,
              sessionCookie,
              userId: String(probe.userId),
              user: probe.user,
            };
          }
        }
      } catch {
        // page might be navigating; keep polling
      }

      await sleep(1200, signal);
    }

    throw new Error("浏览器登录超时（5 分钟内未完成登录）");
  } finally {
    signal?.removeEventListener("abort", onAbort);
    cdp?.close();
    cleanup();
  }
}
