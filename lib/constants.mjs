import os from "node:os";
import path from "node:path";

export const PROVIDER_ID = "gemai";
export const PROVIDER_NAME = "哈基米API (GemAI)";
export const DEFAULT_BASE_URL = "https://api.gemai.cc";
export const DEFAULT_QUOTA_PER_UNIT = 500000;
export const DEFAULT_CURRENCY_TYPE = "CNY";

export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36";

export const ROUTE_OPTIONS = [
  {
    label: "默认主站 (api.gemai.cc · US 负载)",
    value: "https://api.gemai.cc",
    hint: "https://api.gemai.cc",
  },
  {
    label: "亚太线路 (api2.gemai.cc)",
    value: "https://api2.gemai.cc",
    hint: "亚洲机房，中国大陆及周边访问更快",
  },
  {
    label: "国内直连 (gemai.huchan.cn)",
    value: "https://gemai.huchan.cn",
    hint: "推荐给中国大陆用户",
  },
  {
    label: "全球加速线路 (api.gemapi.ai)",
    value: "https://api.gemapi.ai",
    hint: "全球加速",
  },
  {
    label: "US 备用线路 (api3.gemai.cc)",
    value: "https://api3.gemai.cc",
    hint: "US 负载服务器",
  },
];

export function getDefaultProfileDir() {
  return (
    process.env.GEMAI_BROWSER_PROFILE_DIR ||
    path.join(os.homedir(), ".config", "magpie", "gemai-browser-profile")
  );
}

export function normalizeBaseUrl(rawUrl) {
  const input = String(rawUrl || DEFAULT_BASE_URL).trim();
  if (!input) return DEFAULT_BASE_URL;
  const withProto = /^https?:\/\//i.test(input) ? input : `https://${input}`;
  try {
    const parsed = new URL(withProto);
    return parsed.origin;
  } catch {
    return DEFAULT_BASE_URL;
  }
}

export const FALLBACK_MODELS = {
  "gpt-5.6-terra": {
    id: "gpt-5.6-terra",
    name: "gpt-5.6-terra",
    limit: { context: 256000, output: 32768 },
    tool_call: true,
    reasoning: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    capabilities: { output: { text: true } },
  },
  "deepseek-v4-flash": {
    id: "deepseek-v4-flash",
    name: "deepseek-v4-flash",
    limit: { context: 128000, output: 16384 },
    tool_call: true,
    reasoning: false,
    modalities: { input: ["text"], output: ["text"] },
    capabilities: { output: { text: true } },
  },
  "[特价E]claude-opus-5": {
    id: "[特价E]claude-opus-5",
    name: "[特价E]claude-opus-5",
    limit: { context: 200000, output: 32768 },
    tool_call: true,
    reasoning: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    capabilities: { output: { text: true } },
  },
  "[特价F]claude-sonnet-5": {
    id: "[特价F]claude-sonnet-5",
    name: "[特价F]claude-sonnet-5",
    limit: { context: 200000, output: 32768 },
    tool_call: true,
    reasoning: true,
    modalities: { input: ["text", "image"], output: ["text"] },
    capabilities: { output: { text: true } },
  },
};
