# magpie-plugin-du

Baidu OneAPI 的 magpie 插件：入口 `index.mjs`，其余在 `lib/`，独立脚本在 `scripts/`。用户文档见 `README.md`。

## 怎么在这里工作

- `bun test`：离线跑完全部测试（假客户端、假脚本、本地 HTTP），改完必须全绿。仓库约定（README 写到的路径和变量、
  `.env.example`、打包、日志不带凭据、模型表顺序）都在 `test/repo.test.mjs` 等测试里，失败就照它改。
- 网关的模型列表变了：`bun run models:diff`，按输出改 `lib/models.mjs`，再同步 `test/models.test.mjs` 里的网关列表。
- 默认不运行真实的 ducc / ducx / dush，不请求网关或鉴权服务；`.env` 里是密钥，不读、不提交。
  用户要求实测时，按下面「和 magpie 的集成测试」做。

## 和 magpie 的集成测试

只在用户要求实测时做。先跑 `bun test`，全绿再开始。你自己的会话可能就经过 magpie 的这个插件，插件坏了会断掉你自己。

1. 确认 magpie 加载的是这个目录：`~/.config/magpie/plugins.json` 里有这个仓库的路径。改完文件后 magpie 会自己重启插件进程，
   `~/Library/Logs/magpie/app.log` 里出现 `plugin: host starts`，不用重装。
2. 看插件状态：`magpie plugin list` 里应该有 `baidu-oneapi (Baidu OneAPI, <n> models)  signed in as <账号>`。
3. 通过 magpie 的网关发请求。端口取自 `~/.config/magpie/gateway.json`，caller key 取自 `~/.config/magpie/caller-keys.json`。
   key 只在命令里引用，不打印：

   ```sh
   K=$(jq -r '.[0].secret' ~/.config/magpie/caller-keys.json)
   P=$(jq -r '.addr | sub(".*:"; "")' ~/.config/magpie/gateway.json)
   H=(-H "x-api-key: $K" -H "anthropic-version: 2023-06-01" -H "content-type: application/json")
   curl -sS "http://127.0.0.1:$P/v1/models" "${H[@]}"
   curl -sS "http://127.0.0.1:$P/v1/messages" "${H[@]}" \
     -d '{"model":"baidu-oneapi/Opus 5.5","max_tokens":64,"messages":[{"role":"user","content":"Reply with exactly: pong"}]}'
   ```

   请求体加上 `"stream":true` 测流式，收到 `event: message_stop` 才算完整。
4. 判读结果。下面两种不是插件的问题：
   - magpie 自己返回 403 `is not one of the models ticked for Baidu OneAPI`：模型在 magpie 里没勾选，请求没到插件。
   - 网关返回 503「当前分组 default 下模型 … 暂无可用渠道」：账号的分组没有这个模型。
5. 测没勾选的模型时，不改用户的勾选。直接用插件的 `loader` 发请求，走的是 magpie 用的同一个 `send`：

   ```sh
   bun -e '
   const { BaiduOneAPIPlugin } = await import("./index.mjs")
   const { token, header } = JSON.parse(Bun.spawnSync([process.execPath, "scripts/du-env.mjs", "pair", "ducc"]).stdout.toString())
   const hooks = await BaiduOneAPIPlugin({ client: { auth: { set: async () => {} } } })
   const o = await hooks.auth.loader(async () => ({ type: "oauth", accountId: "test - ducc", source: "ducc", signer: "ducc", access: token, header, expires: Date.now() + 6 * 864e5 }))
   const res = await o.fetch(`${o.baseURL}/messages`, { method: "POST", headers: { "content-type": "application/json", "anthropic-version": "2023-06-01" }, body: JSON.stringify({ model: "GLM-5.3", max_tokens: 256, messages: [{ role: "user", content: "Reply with exactly: pong" }] }) })
   const body = await res.json()
   console.log(res.status, body.content?.filter((c) => c.type === "text").map((c) => c.text).join(""))
   '
   ```

   有的模型先返回 `thinking` 块，所以只取 `text` 块。
6. 不打印 token、header 或 caller key，测完删掉临时文件。

## 测试抓不到的

- 新行为要有测试；不要为了让测试通过而改掉已有用例的断言。
- 只改请求需要的部分；代码注释只写代码表达不了的约束，语气和密度跟周围一致。
- 不往 `README.md` 里写会过时的数字（模型数、用例数）。
