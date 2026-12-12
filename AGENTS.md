# magpie-plugin-du

Baidu OneAPI 的 magpie 插件：入口 `index.mjs`，其余在 `lib/`，独立脚本在 `scripts/`。用户文档见 `README.md`。

## 怎么在这里工作

- `bun test`：离线跑完全部测试（假客户端、假脚本、本地 HTTP），改完必须全绿。仓库约定（README 写到的路径和变量、
  `.env.example`、打包、日志不带凭据、模型表顺序）都在 `test/repo.test.mjs` 等测试里，失败就照它改。
- 网关的模型列表变了：`bun run models:diff`，按输出改 `lib/models.mjs`，再同步 `test/models.test.mjs` 里的网关列表。
- 默认不运行真实的 ducc / ducx / dush，不请求网关或鉴权服务；`.env` 里是密钥，不读、不提交。
  用户要求实测时，按下面「和 magpie 的集成测试」做。

## provider 插件的要求

要求写在两处。宿主仓库：https://github.com/yetone/magpie/blob/main/docs/subsystems/provider-plugins.md（契约）、
https://github.com/yetone/magpie/blob/main/internal/plugin/host.js（实现）。
社区插件仓库：https://github.com/magpie-community/plugins 的 README「Writing a package」和
https://github.com/magpie-community/plugins/blob/main/scripts/check.mjs（对包的检查）。改 hooks 的形状前先读它们。

宿主接口：

- 入口：`package.json` 的 `main` 指向 `index.mjs`，里面只导出插件函数 `BaiduOneAPIPlugin`；宿主调用它，返回的对象就是全部 hooks。
- `auth`：`provider`（非空字符串）、`methods`（非空数组）、`loader`（函数）。
  - 登录方法：`{ type: "oauth", label, prompts?, authorize }`，`authorize` 返回 `{ url, instructions, method: "auto" | "code", callback }`；密钥登录是 `{ type: "api", label }`。
  - `loader(getAuth, provider)` 返回 `baseURL`、`apiKey`、`headers`、`fetch`；凭证用 `getAuth` 给的账号，续期后用 `client.auth.set` 存回。
- `config(cfg)`：`cfg.provider[auth.provider] = { name, npm, api, models }`，`npm` 是模型所说协议的 AI SDK 包（本插件是 `@ai-sdk/anthropic`）；
  按账号决定的模型表放在 `provider: { id, models(provider, { auth }) }`。
- magpie 自己的扩展（OpenCode 没有）：`auth.icon`、`auth.refresh(stored, provider)` 和 `auth.refreshLead`、`auth.usage(getAuth, provider)`、`auth.checkin`、`auth.action`、`"chat.headers"` 等。
- id：magpie 里已有同名的内置订阅、预设或用户自建 provider 时，插件的 provider 显示为 `<id>-plugin`，内置迁到插件后恢复原 id。
  两个插件声明同一个 id 时只跑一个：`plugins.json` 的 `prefer` 选了谁就是谁，没选取列表最后一个，`magpie plugin use <name> <provider>` 可以指定。
- 限时：加载和 `config` 各 20 秒，超时的插件不加载；`provider.models` 20 秒，没答上就沿用旧模型表。

这个仓库是本地路径插件，不在社区插件仓库里。要提交到那边时，还要满足它的要求：

- `packages/<name>/` 下放 `package.json`（包名 `@magpie-community/opencode-<name>-auth`、版本、`"type": "module"`、`main`、`files`、MIT 许可、不带运行时依赖）
  和 `README.md`（登录到什么、怎么登录、登录态存在哪、有哪些模型）。
- 通过那边仓库的检查脚本（README「Checking a package」写了怎么跑）：除插件函数外不能有别的导出；供模型的包还要带 OpenCode 2.x 入口，
  `exports["."]` 指向 `opencode2.mjs`（https://github.com/magpie-community/plugins/blob/main/scripts/opencode2.mjs 的一字不差的副本）。

## 和 magpie 的集成测试

只在用户要求实测时做，先 `bun test` 全绿。你自己的会话可能就经过这个插件，插件坏了会断掉你自己。

1. `magpie plugin list` 里应该有这个仓库的路径和 `baidu-oneapi (Baidu OneAPI, <n> models)  signed in as <账号>`。改完文件 magpie 会自己重启插件进程，不用重装。
2. 经 magpie 的网关发请求，端口和 caller key 取自 `~/.config/magpie/gateway.json` 和 `~/.config/magpie/caller-keys.json`：

   ```sh
   K=$(jq -r '.[0].secret' ~/.config/magpie/caller-keys.json)
   P=$(jq -r '.addr | sub(".*:"; "")' ~/.config/magpie/gateway.json)
   curl -sS "http://127.0.0.1:$P/v1/messages" -H "x-api-key: $K" -H "anthropic-version: 2023-06-01" -H "content-type: application/json" \
     -d '{"model":"baidu-oneapi/Opus 5.5","max_tokens":64,"messages":[{"role":"user","content":"Reply with exactly: pong"}]}'
   ```

   请求体加上 `"stream":true` 测流式，收到 `event: message_stop` 才算完整。这两种返回不是插件的问题：
   - 403 `is not one of the models ticked for Baidu OneAPI`：模型在 magpie 里没勾选，请求没到插件。
   - 503「当前分组 default 下模型 … 暂无可用渠道」：账号的分组没有这个模型。
3. 测没勾选的模型不改用户的勾选，用插件的 `loader` 直接发，走的是 magpie 用的同一个 `send`：

   ```sh
   bun -e '
   const { BaiduOneAPIPlugin } = await import("./index.mjs")
   const { token, header } = JSON.parse(Bun.spawnSync([process.execPath, "scripts/du-env.mjs", "pair", "ducc"]).stdout.toString())
   const o = await (await BaiduOneAPIPlugin({ client: { auth: { set: async () => {} } } })).auth.loader(async () => ({ type: "oauth", accountId: "test - ducc", source: "ducc", signer: "ducc", access: token, header, expires: Date.now() + 6 * 864e5 }))
   const res = await o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: "GLM-5.3", max_tokens: 256, messages: [{ role: "user", content: "Reply with exactly: pong" }] }) })
   console.log(res.status, (await res.json()).content?.filter((c) => c.type === "text").map((c) => c.text).join(""))
   '
   ```

有的模型先返回 `thinking` 块，所以只取 `text` 块。不打印 token、header 或 caller key，测完删掉临时文件。

## 测试抓不到的

- 新行为要有测试；不要为了让测试通过而改掉已有用例的断言。
- 只改请求需要的部分；代码注释只写代码表达不了的约束，语气和密度跟周围一致。
- 不往 `README.md` 里写会过时的数字（模型数、用例数）。
