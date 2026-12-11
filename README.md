# opencode-gemai-auth

适用于 **Magpie** 与 **OpenCode** 的 **哈基米API站（`api.gemai.cc`）** Provider 插件（基于 New API 协议）。

## 核心功能

- **浏览器一键持久化登录**：自动调起本机 Chromium 内核浏览器（Chrome / Edge / Brave / Arc），登录态持久化保存在 `~/.config/magpie/gemai-browser-profile`，登录成功后自动抓取 `HttpOnly` 会话 Cookie、`New-Api-User` ID 并自动获取或创建 API Key。
- **每日自动打卡（`auth.checkin`）**：接入 Magpie 原生每日签到 Hook，可在 Magpie 设置中直接开关自动打卡与配置每日打卡时间；同时兼容 New API 的 PoW 校验、已签到幂等判断及人机验证提示。
- **用量卡片与手动打卡按钮（`auth.usage` / `auth.action`）**：实时展示人民币余额（按站点 `quota_per_unit = 500000` 换算）、已用额度、请求次数与今日打卡状态，并在卡片上提供「立即打卡」与「打开控制台」按钮。
- **动态模型目录与多线路支持**：支持主站 `api.gemai.cc`、亚太线路 `api2.gemai.cc`、国内直连 `gemai.huchan.cn`、全球加速 `api.gemapi.ai` 等官方线路，动态同步账号可用模型并保留 `output.text: true` 以确保完整显示。

## 安装与登录

### 1. 安装插件

在终端通过 GitHub 一键安装（或在 Magpie 插件页添加 `github:yxr1995-maker/magpie-gemai-plugin`）：

```bash
magpie plugin add github:yxr1995-maker/magpie-gemai-plugin
```

或下载源码后从本地目录安装：

```bash
magpie plugin add ./magpie-gemai-plugin
```

### 2. 登录账号

在 Magpie 界面进入 **Providers / 插件 → 哈基米API (GemAI)**，或运行：

```bash
magpie plugin login gemai
```

推荐选择 **「浏览器一键登录（支持自动打卡）」**：
1. 选择需要使用的线路（默认 `https://api.gemai.cc`）。
2. 在自动弹出的浏览器窗口中登录哈基米API站。
3. 登录完成后窗口会自动关闭，插件会自动保存会话并获取/创建 API Key。

> 也支持「Cookie / 系统令牌登录（支持自动打卡）」以及「仅 API Key 登录（不支持打卡）」。

### 3. 开启每日自动打卡

Magpie 对第三方插件的自动打卡默认处于关闭状态，请在 Magpie 中开启一次：

1. 打开 **设置（Settings） → 用量（Usage） → 插件（Plugins）**。
2. 找到 **哈基米API (GemAI)**，开启 **每日自动打卡** 开关（并可按需设置每天的自动打卡时间）。
3. 开启后，Magpie 会在每个北京时间自然日自动为所有已登录的启用账号执行打卡，并在用量卡片展示领取到的额度；也可随时点击用量卡片上的 **「立即打卡」** 手动触发。

### 4. 可选插件配置（Options）

可在 **Plugins → Installed → 哈基米API (GemAI) → Options** 中配置 JSON 参数（或通过 `magpie plugin options` 设置）：

```json
{
  "baseUrl": "https://api.gemai.cc",
  "autoCheckin": true,
  "browserProfileDir": "~/.config/magpie/gemai-browser-profile"
}
```

- `baseUrl`：默认站点域名，支持切换到 `https://api2.gemai.cc`、`https://gemai.huchan.cn` 等线路。
- `autoCheckin`：设为 `false` 可在插件层强制暂停自动打卡（默认 `true`，由 Magpie 设置中的自动打卡开关控制）。
- `browserPath` / `browserProfileDir`：自定义浏览器可执行文件路径与持久化 Profile 目录（也支持环境变量 `GEMAI_BROWSER_PATH`、`GEMAI_BROWSER_PROFILE_DIR`）。

## 运行测试

```bash
npm test
```
