# 使用说明

本文按实际使用场景说明如何安装插件、登录计费源、调用模型、查看额度、在外部工具中复用凭证以及排查常见问题。环境变量完整清单见 [README.md](../README.md#环境变量)，计费源借用规则见 [docs/SOURCES.md](SOURCES.md)。

## 1. 准备工作

插件支持两种取凭证方式，任选其一即可，也可同时登录多个账号混用：

### 方式 A：通过本地客户端取凭证（`ducc` / `ducx`） 【推荐】

1. 安装并登录 `ducc` 或 `ducx`，确认客户端自身可以正常对话。
2. 若客户端不在 `PATH` 或默认安装位置（`~/.comate/baidu-cc/bin/ducc`、`~/.comate/.baidu-cx/baidu-cx/bin/ducx`），设置 `MAGPIE_DUCC_PATH` 或 `MAGPIE_DUCX_PATH`。

### 方式 B：不装客户端，直连鉴权服务（`generate-*`）

只要机器上有 Comate 登录态（`~/.comate/login-user/<用户名>`，曾登录过 ducc、ducx、dush 或 Comate 插件即会生成），无需安装客户端二进制：

1. macOS/Linux 确认系统已安装 `bash`、`curl`、`jq`。Windows 插件使用宿主的 JavaScript 运行时执行 `scripts/du-generate-auth.mjs`，单独使用命令行时可用 Node.js 18 或更新版本。
2. 在插件目录创建 `.env` 并填入鉴权服务地址与 client token：

   ```sh
   cp .env.example .env
   # 编辑 .env，填入 AUTH_PROD 和 CLIENT_TOKEN_PROD（测试环境填 AUTH_TEST 和 CLIENT_TOKEN_TEST）
   ```

`.env` 已在 `.gitignore` 中忽略，请勿提交；迁移目录或换机器时需重新配置（或通过 `DU_ENV_FILE` 指向固定路径）。

## 2. 安装与确认

从 GitHub 安装：

```sh
magpie plugin add github:elonnzhang/magpie-plugin-du
# 如需固定分支、标签或提交：
magpie plugin add github:elonnzhang/magpie-plugin-du#main
```

或直接加载本地目录（适合本地修改，保存代码后 magpie 会自动重启插件进程，无需重装）：

```sh
magpie plugin add /path/to/magpie-plugin-du
```

检查加载状态：

```sh
magpie plugin list
```

正常加载后会看到 `baidu-oneapi (Baidu OneAPI, … models)`。

> **注意**：如果 magpie 中已有同名的自定义 provider `baidu-oneapi`，插件的 provider ID 会显示为 `baidu-oneapi-plugin`。删除旧自定义 provider 后会恢复为 `baidu-oneapi`；保留两者时模型前缀需写 `baidu-oneapi-plugin/<模型>`。

## 3. 登录计费源与多账号管理

运行登录命令：

```sh
magpie plugin login baidu-oneapi
```

在交互列表中选择一个计费源（也可在 magpie GUI 的「来自插件」区域点击 **Baidu OneAPI** 登录）：

![Baidu OneAPI 登录计费源选择](image.png)

| 登录选项（显示为「签发方 → 计费源」） | 凭证来源 | 网关记录的计费源 | 前置条件 |
| --- | --- | --- | --- |
| `ducc → ducc`、`ducx → ducx` | 运行本地 `ducc` 或 `ducx` | `ducc` / `ducx` | 对应客户端已登录 |
| `gen/ducc → ducc`、`gen/ducx → ducx`、`gen/dush → dush`、`gen/dupi → dupi` | 运行 `scripts/du-generate-auth` 直连鉴权服务 | `ducc` / `ducx` / `dush` / `dupi` | `~/.comate/login-user` 登录态 + `.env` |
| `ducc → dush`、`ducc → duoc`、`ducc → dupi`、`ducc → ai-worker`、`ducc → ai-search`、`ducc → ai-chat-box`、`ducc → hermes` | 先用 `ducc` 签（失败则用 `ducx`），再将 header 的 `source` 改写为所选源 | 所选的目标源 | `ducc` 或 `ducx` 已登录 |
| `额度查询(浏览器登录)` | 取 cookie：先从 ego lite 导入，导入不了再打开浏览器完成统一认证（同时用客户端签一个账号） | 签发客户端自身 | `ego-browser` 能运行且 ego lite 打开了 cookie 读取开关，或本地装有 Chrome / Edge / Brave / Chromium |

### 多账号与自动续期机制

- **一源一号**：每个计费源登录一次即生成一个独立账号，名称为 `<用户名> - <计费源>`（如 `zhangjiabin02 - ducc`、`zhangjiabin02 - generate-ducx`）。重复登录同一计费源只会覆盖该账号，不影响其他账号。
- **账号与计费源**　magpie 先调度账号，插件再按模型决定计费源。想固定走某一个源时，将 `modelSourceRules` 设为空数组，再只启用该账号。
- **自动续期与重签**　`comate_custom_header` 有效期为 7 天，插件从第 6 天起通过 `auth.refresh` 在后台续期。签发用户与原账号不一致时拒绝写回。跨源请求可复用同一用户名的有效凭证。

### 按模型设置计费源（插件选项）

插件默认按模型族自动路由计费源：**Claude 系列（`Claude*`、`Opus*`、`Fable*`）走 `ducc`，GPT 系列（`gpt-*`）走 `ducx`，DeepSeek 系列（`deepseek-*`）走 `dush`**，未命中的模型沿用当前账号自身的计费源。命中规则的模型会在模型列表旁显示对应的 `source` 标签。

在 magpie 的 **设置 → 插件** 中找到 **Baidu OneAPI · 模型计费源** 卡片即可直接增删模型与计费源规则（也可以在顶部 **插件** 页点击 **Options** 编辑 JSON，或在终端运行 `magpie plugin options magpie-plugin-du '<json>'`）：

```json
{
  "modelSourceRules": [
    { "pattern": "Claude*", "source": "ducc" },
    { "pattern": "Opus*", "source": "ducc" },
    { "pattern": "Fable*", "source": "ducc" },
    { "pattern": "gpt-*", "source": "ducx" },
    { "pattern": "deepseek-*", "source": "dush" }
  ]
}
```

- **匹配规则**　精确模型 ID 优先，通配符 `*` 按数组顺序匹配，均忽略大小写。公开 ID 和上游中文 ID 都能匹配。同一模型同时配置两条精确规则时，公开 ID 优先。将 `source` 设为 `""` 或 `null` 可直接使用当前账号。`modelSourceRules` 优先于旧版 `modelSources` 对象，面板保存后只保留数组。旧对象在宿主中可能已按键排序，迁移时请检查通配符顺序，特别是 `*` 的位置。
- **跨源签名与缓存**：映射到可借用源（`dush`、`duoc`、`dupi`、`ai-worker`、`ai-search`、`ai-chat-box`、`hermes`）时直接复用当前账号签名仅改写 `source`；映射到另一个强校验源（如当前登录的是 `ducc`，而模型指定了 `ducx`）时，插件会自动调用对应客户端（或 `generate-*` 账号下的 `generate-ducx`）签发真实凭证并缓存到 `~/.config/magpie/plugin/baidu-oneapi/signer-creds.json`（权限 `0600`），避免产生 `*-untrusted` 记录。
- **回退策略**　外部签名方不可用、无法核实用户或外部凭证遇到 401 且无法更新时，默认使用当前账号。能重签时先用新凭证重试一次，再次遇到 401 也按此策略处理。设置 `"modelSourceFallback": "error"` 可改为直接返回 503。外部源 403 会直接返回，避免切换账号或误判登录过期。

## 4. 调用模型

### 勾选可用模型

magpie 默认只转发在 provider 卡片里**已勾选**的模型。首次登录或网关上新模型后，先到 magpie 的 **Baidu OneAPI** 模型列表中勾选需要的模型。

### 模型命名与调用示例

模型标识写作 `baidu-oneapi/<公开模型 ID>`。运行 `magpie models codex` 可查看 Codex 能选的 ID。ID 含空格时记得加引号。

```sh
# 通过 magpie 启动或配置 agent 时指定模型
magpie claude "baidu-oneapi/Opus 5.5"
```

如果通过 HTTP 直接调用本地 magpie 网关（端口与 caller key 位于 `~/.config/magpie/gateway.json` 和 `~/.config/magpie/caller-keys.json`）：

```sh
curl -sS "http://127.0.0.1:<端口>/v1/messages" \
  -H "x-api-key: <caller-key>" \
  -H "anthropic-version: 2023-06-01" \
  -H "content-type: application/json" \
  -d '{
    "model": "baidu-oneapi/DeepSeek-V4.1-Flash-1214",
    "max_tokens": 1024,
    "messages": [{"role": "user", "content": "你好"}]
  }'
```

- **思考档位（`variants`）**：`lib/models.mjs` 已按厂商规格声明支持推理档位的模型（如 `low`、`medium`、`high`、`xhigh`、`max`），可在支持档位切换的客户端或 magpie 路由中选择。
- **会话粘性**：通过 magpie 发起的 `/v1/messages` 请求会自动注入稳定的 `metadata.user_id`（不破坏原始 JSON 的大整数与转义），满足上游需要固定会话标识的模型（如 Claude / Fable 系列）及前缀缓存命中。
- **协议与隐藏模型**　GPT 聊天模型走 OpenAI Responses 协议（`@ai-sdk/openai`），Claude 与其他聊天模型走 Anthropic Messages 协议（`@ai-sdk/anthropic`）。网关列出对应基础 GPT 模型时，插件会补上 `gpt-6.3-astra-low-risk`、`gpt-6.2-sol-low-risk`、`gpt-6.2-astra-low-risk`。`Fable 5.2 exp` 对应网关的 `Fable 5.2 尝鲜`，与 GPT 模型是否可用无关。刷新列表时也会保留 `~/.config/magpie/providers.json` 中该供应商 `models` 数组里的手动添加项，但 `lib/models.mjs` 里已有、网关又不再列出的模型视为下线，不再提供。

### Codex 使用中文显示名的模型

在 Codex 中选择 `baidu-oneapi/gpt-6.3-astra-low-risk`。界面仍可显示 `gpt-6.3-astra-低风控`，发给 OneAPI 的 JSON 也使用这个中文原名。Codex 会在 WebSocket 握手时把模型 ID 放进 `x-codex-routing-hint`，部分版本遇到非 ASCII 字符会反复重连，随后回退到 HTTPS。

插件通过 Magpie 的 `former` 字段关联旧勾选。已经启动的 Codex 进程如果仍显示旧 ID，重新启动后再选择公开 ID。其他含中文的模型会使用百分号编码的 ID，直接复制模型列表中的完整 ID 即可。

### 生图与改图模型

插件内置了 OneAPI 的三组生图/改图模型：

- **Grok（推荐）**：`grok-imagine-image-2.0`、`grok-imagine-image-quality`、`grok-imagine-image`（走 `/v1/images/generations` 与 `/v1/images/edits`，插件自动归一化 Grok 的合法尺寸并过滤不兼容参数）。
- **GPT**：`gpt-image-2.6-sunburst`、`gpt-image-2.6-flare`、`gpt-image-2.5-sunburst`、`gpt-image-2.5-flare`、`gpt-image-2`（走 `/v1/images/generations` 与 multipart `/v1/images/edits`）。
- **Gemini**：`gemini-3.1-flash-image-preview`、`gemini-3-pro-image-preview`（插件自动改写到 `/v1beta/models/...` 并兼容非流式回退，同时支持生图、改图与图片理解）。

在 magpie 的 **设置 › 模型 › 生图** 中选择 `baidu-oneapi/<模型 ID>` 后，各 Agent 的内置 `generate_image` 工具或网关的 `/v1/images/generations`、`/v1/images/edits` 接口均可直接调用：

```sh
curl -sS "http://127.0.0.1:<端口>/v1/images/generations" \
  -H "x-api-key: <caller-key>" \
  -H "content-type: application/json" \
  -d '{"model":"baidu-oneapi/grok-imagine-image","prompt":"生成一张暹罗猫照片","size":"1024x1024"}'
```

### 决策模型（System One）

插件声明了 `decide: true` 并内置 OneAPI 的决策模型 `jev-latest`（外部）与 `nimble-latest`（内部），复用当前账号凭证直连 `/v1/systemone`。决策模型会自动对所有对话 Agent 隐藏，仅用于 magpie 路由组分类器以及网关的 `/v1/systemone`、`/v1/decisions` 接口：

```sh
curl -sS "http://127.0.0.1:<端口>/v1/systemone" \
  -H "authorization: Bearer <caller-key>" \
  -H "content-type: application/json" \
  -d '{"model":"baidu-oneapi/jev-latest","state":"我的付款连续失败三天，请尽快处理。","questions":{"urgent":{"type":"noul","instructions":"这条消息是否需要紧急处理？"}}}'
```

## 5. 查看额度与用量明细

额度属于用户维度，在多账号下**仅显示在 magpie 标记为「首选」的那个账号卡片上**：

1. **本月总额度（免浏览器登录）**：只要账号 header 里带有用户名，插件直接从公开接口读取本月总额度与已用/剩余金额，开箱即用。
2. **今日、本周及各客户端花费明细**：
   - 用量明细和倍率都用一份 cookie 读。还没有 cookie，或 cookie 已失效时，插件会从运行中的 ego lite 导入一次（ego lite 未启动时不会自动拉起；只在这两种时候会在 ego lite 里短暂开一个标签页），之后每次刷新只用 cookie。导入要求 `ego-browser` 能运行、ego lite 正在运行且已登录 OneAPI，并在 `ego://flags/#allow-ego-node-cdp-cookie-reads` 打开 cookie 读取开关后重启过 ego lite。导入失败后 1 小时内不再自动试。可在 **设置 → 插件**（或选项 `"egoLiteImport"`）中切换为 `running`（默认，仅运行时导入）、`launch`（允许自动拉起）或 `off`（关闭 ego lite 导入）。
   - 没有 ego lite，或导入不了时，运行 `magpie plugin login baidu-oneapi`，选择 `额度查询(浏览器登录)`。这一步也会先试从 ego lite 导入，导入成功就不开浏览器。
   - 在弹出的独立浏览器窗口中完成统一认证登录，检测到登录成功后窗口会自动关闭。
   - 捕获的 cookie 保存在 `~/.config/magpie/plugin/baidu-oneapi/quota-cookies.json`（权限 `0600`），所有账号共用。短期会话失效时插件会自动跟随 SSO 重定向续期；长期统一认证 cookie 过期时，插件先从 ego lite 重新导入，成功就接着用新的 cookie，用户不会察觉；导入不了时，用量卡片退回只显示本月总额度（header 里没有用户名的账号会提示重新登录「额度查询」），按同样步骤重登一次即可。
   - 同一份 cookie 还用来读 OneAPI「模型状态」页上的模型倍率（如 `0.2x`），刷新模型列表时带给 magpie，显示在模型旁。没有 cookie 时模型不带倍率；页面上没列出的模型也没有。
3. **已用 / 剩余（Used / Left）切换**：跟随 magpie 设置里的 Used / Left 开关自动切换本月额度的已用与剩余视图，今日/本周及客户端花费占比条保持正向显示。

## 6. 在外部脚本或工具中单独获取凭证

不经过 magpie、想在其他 CLI 或脚本里直接调用 OneAPI 时，可以使用仓库自带的两套独立工具：

### 带本地缓存与并发锁：`scripts/du-env`

首次调用时运行客户端取凭证并缓存到 `~/.cache/du-env/credentials.<来源>.json`（权限 `0600`），有效期内直接读缓存，多进程并发调用由文件锁串行化：

```sh
./scripts/du-env pair             # 输出 {"token":"...","header":"..."}（推荐一次取出，保证配对）
./scripts/du-env token            # 仅输出 token
./scripts/du-env header           # 仅输出 comate_custom_header
./scripts/du-env refresh          # 强制重签并更新缓存，无标准输出
./scripts/du-env pair ducx        # 指定来源：ducc（默认）、ducx 或 dush
```

- 没有安装 `jq` 的环境可改用 Node.js 版 `./scripts/du-env.node`，参数与缓存文件完全通用。
- Windows PowerShell 可执行 `node .\scripts\du-env.mjs refresh ducc`，刷新成功时无输出。可用 `MAGPIE_DUCC_PATH` 或 `MAGPIE_DUCX_PATH` 指定 `.exe` 完整路径。Windows 默认从 `%USERPROFILE%\.config\magpie` 读取宿主设置，绝对路径的 `XDG_CONFIG_HOME` 优先。
- 两种 CLI 都在 `MAGPIE_ONEAPI_HOME` 指向的客户端主目录下缓存凭证，未设置时使用用户主目录。不同主目录的缓存相互独立。
- 同时需要 token 和 header 时请使用 `pair` 一次性解出，避免两次命令之间恰好触发刷新导致不配对：

  ```sh
  pair="$(./scripts/du-env pair ducc)"
  token="$(jq -r '.token' <<<"$pair")"
  header="$(jq -r '.header' <<<"$pair")"
  ```

- 设置 `DU_ENV_HEADER_TTL=<秒>` 可缩短缓存复用时间（设为 `0` 则每次重取）。

### 免客户端直取：`scripts/du-generate-auth`

使用 `.env` 和 `~/.comate/login-user` 直接向鉴权服务换取凭证（约 0.2s，不落盘缓存）。Windows 使用 Node.js 版本：

```sh
bash scripts/du-generate-auth token ducc     # 输出 modelToken
bash scripts/du-generate-auth header ducx    # 输出 comate_custom_header
bash scripts/du-generate-auth json dupi      # 输出 {"username","modelToken","header","sessionKey"}
# Windows
node scripts/du-generate-auth.mjs json dupi
```

第二个参数支持 `ducc`（默认）、`ducx`、`dush`、`dupi`。多登录态时用 `BAIDU_CC_USERNAME` 指定账号，测试环境设 `BAIDU_CC_SERVER_ENV=test`，鉴权服务返回 `426` 时用 `DU_VERSION` 覆盖客户端版本号。

## 7. 更新模型表

网关上下线模型后，可对比当前网关模型列表、`models.dev` 与 `lib/models.mjs`：

```sh
bun run models:diff
bun scripts/models-diff.mjs --source ducx                                # 换用其他来源凭证查询
bun scripts/models-diff.mjs --gateway gw.json --models-dev api.json      # 离线对比已保存的 JSON
```

脚本只打印差异与可直接粘贴的建议行，不自动改写文件。网关刚上线、尚未写入 `lib/models.mjs` 的模型仍可正常使用，插件会以默认规格（200K 上下文、32K 输出、纯文本输入）兜底。

## 8. 常见问题排查

| 现象 / 报错 | 原因 | 解决办法 |
| --- | --- | --- |
| `failed to convert header to a str` 且含 `x-codex-routing-hint` | Codex 在发送 WebSocket 握手前无法序列化中文 ID | 从 `magpie models codex` 复制公开 ID，同时检查主模型和子 Agent 指定的模型 |
| `403` 或 `response.failed` 中含 `Collaborative subagents are not allowed` | 当前分组不允许这次子 Agent 请求。流式请求的 HTTP 状态可能是 200 | 指定已获权限的模型，或联系 OneAPI 管理员核对分组权限 |
| `403`: `is not one of the models ticked for Baidu OneAPI` | 模型未在 magpie 中勾选，请求未进入插件 | 在 magpie 的 Baidu OneAPI 模型列表中勾选该模型 |
| `503`: `当前分组 default 下模型 … 暂无可用渠道` | 网关已配置该模型，但当前分组的渠道暂时不可用或限流 | 稍后重试或换用其他模型 |
| `503`: `当前分组 default 下对于模型 … 无可用渠道，请检查模型名是否正确` | 当前分组未配置该模型，或模型名拼写有误 | 核对模型 ID 拼写，或切换有权限的账号/模型 |
| `401` 且响应头含 `X-Magpie-Sign-In: expired` | 本地保存的 header 已满 7 天过期，且重签失败 | 检查对应的客户端或 `.env` 配置是否正常，再执行 `magpie plugin login baidu-oneapi` 重登该计费源 |
| 登录报错 `ducc executable not found or not executable` | 未在 `PATH` 或默认安装目录找到客户端 | 安装对应客户端，或设置 `MAGPIE_DUCC_PATH` / `MAGPIE_DUCX_PATH` |
| 登录报错 `did not return COMATE_CUSTOM_HEADER` | 客户端未登录或本地登录态已失效 | 单独运行一次 `ducc` 或 `ducx` 完成登录 |
| magpie 运行在沙箱 `HOME` 下导致找不到 `~/.comate` | 子进程继承了沙箱 `HOME` | 设置 `MAGPIE_ONEAPI_HOME` 指向真实用户主目录 |
| `generate-*` 报错 `AUTH_PROD and CLIENT_TOKEN_PROD not set` | 未创建 `.env` 或缺少必填项 | 按「准备工作」复制 `.env.example` 为 `.env` 并填好，或检查 `DU_ENV_FILE` |
| `generate-*` 报错 `multiple accounts in …` | `~/.comate/login-user` 下存在多个账号文件 | 设置 `BAIDU_CC_USERNAME=<用户名>` 指定要使用的账号 |
| `generate-*` 报错 `jwt/model returned {"code":426,…}` | 默认上报的客户端版本号低于服务端最低要求 | 设置 `DU_VERSION=<新版本号>` 后重试 |
| 额度卡片只有本月总额度，没有今日/本周明细 | 尚未执行「额度查询」浏览器登录，或旧 cookie 已失效 | 运行 `magpie plugin login baidu-oneapi` 选择 `额度查询(浏览器登录)` |
| 额度登录报错 `no ego lite/Chrome/Edge/Brave/Chromium found` | 默认路径下未找到受支持的 Chromium 系浏览器 | 安装浏览器，或设置 `MAGPIE_ONEAPI_BROWSER` 指向浏览器可执行文件 |
