# magpie-plugin-ducc

把 Baidu OneAPI（oneapi-comate）作为 magpie 的插件 provider（`baidu-oneapi`）。
每个请求都带上 ducc 或 ducx 签发的 API token 和 `comate_custom_header`，网关按
这个 header 计费。header 有效期 7 天，插件从第 6 天起让客户端重新签发。也可以不装客户端，
选 `generate-ducc`、`generate-ducx`、`generate-dush`，由 `scripts/du-generate-auth` 直接向鉴权服务取。

这是 PoC：内部用，`package.json` 是 `private`，不要发布到 npm（里面有内网域名）。

参考：

[magpie 插件写法](https://github.com/magpie-community/plugins/blob/main/README.md#writing-a-package)、
[magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)。

## 使用

按任务写的完整步骤和排查表见 [docs/USAGE.md](docs/USAGE.md)。

从 GitHub 安装（Bun 拉取 git 源，无依赖、无需构建）：

```sh
magpie plugin add github:elonnzhang/magpie-plugin-ducc
# 固定到某个分支/标签/提交：加 #ref
magpie plugin add github:elonnzhang/magpie-plugin-ducc#main
```

或从本地目录安装：

```sh
magpie plugin add /path/to/magpie-plugin-ducc
```

装好后登录：

```sh
magpie plugin login baidu-oneapi   # 在选项里选计费源，或「额度查询」
```

登录前要先在 ducc 或 ducx 里登录过，并且客户端本身能用

（选 `generate-*` 不需要客户端，只要 `~/.comate/login-user` 下有登录态，机器上有 `bash`、`curl` 和 `jq`，插件目录里有 `.env`：
`cp .env.example .env`，填上鉴权服务的地址和 client token）。模型写作`baidu-oneapi/<model>`，例如 `baidu-oneapi/Opus 5.5`。

登录方式只有一个「Baidu OneAPI」，选项有两类，**每个计费源登录一次，就是一个账号**：

- 计费源：`ducc`、`ducx`、`dush`、`generate-ducc`、`generate-ducx`、`generate-dush`、
  `duoc`、`dupi`、`ai-worker`、`ai-search`、`ai-chat-box`、`hermes`。选 ducc 或 ducx 会运行
  对应客户端取 header；选 `generate-*` 会运行 `scripts/du-generate-auth`，直接向鉴权服务取
  对应 agent 的 header，计费记为那个 agent（`generate-ducc` 记为 `ducc`，header 里的
  `source` 就是 `ducc`），原来的方式不变；选其他源不是单独的签发源，用 ducc 签一个 header
  （ducc 签不了就用 ducx），只把其中的 `source` 改成所选的源。不会自动退到 `generate-*`。
- 额度查询(浏览器登录)：打开浏览器走统一认证，取回 cookie 供用量卡片使用，所有账号共用一份。
  它也会建一个账号，用的是签了 header 的那个客户端（ducc，ducc 签不了就是 ducx）。

### 账号

一个账号就是一个计费源：一个 token、一个 header，账号名是 `<用户名> - <源>`，例如
`zhangjiabin02 - ducc`、`zhangjiabin02 - generate-dush`。账号里放着 `source`（计费源）、`signer`（谁签的
header，除了借 ducc 或 ducx 签的源，就是 `source` 自己）、`access`、`header`、`expires`。

- 再登录同一个源，替换它自己的账号（magpie 按账号名认），不影响别的源。
- 要换用哪个源：magpie 里把对应账号设为「首选」，或停用、移除别的账号。插件不指定账号，
  magpie 按自己的规则在账号间选，一个账号限流或出错时换下一个，所以几个账号可以同时用。
- 账号之间不共享 header，也不互相兜底：某个账号的 header 过期又签不了，就拒绝这个请求
  （401 并带 `X-Magpie-Sign-In: expired`），magpie 换别的账号。
- 旧版本存的账号（一个账号里放着 `sources`、`active`、`cookies`）第一次被用到时，只留下
  它当时的计费源，转成这个源的账号并按新名字保存，cookie 转到共享的 `quota-cookies.json`；
  其余的源要各自再登录一次。

支持的 source 列表:
https://oneapi-comate.baidu-int.com/api/source/options

magpie 给第二个及以后的账号起的 `baidu-oneapi#xxxxxx` 后缀，文档没说，插件不能指定；插件能定
的只有账号名。

## 工作方式

### 取 header

用 `BAIDU_CC_DEBUG=1` 运行一次客户端，从调试输出里只取 token 和 header 两个值。客户端在
空的临时目录里运行（它的 agent 看不到你的仓库），关掉自动更新，不带宿主的代理。

先用 `--magpie-credential-probe` 运行：launcher 先打印凭据，agent 再因未知选项退出，约
1 秒，不调用模型。如果某个版本不再这样打印，就退回完整运行（ducc `-p "say OK"`，ducx
`exec "say OK"`），这会调用一次模型。

`generate-*` 不运行客户端：用 `bash` 在空的临时目录里运行 `scripts/du-generate-auth json <agent>` （不要求有执行权限），
它读 `~/.comate/login-user/<用户>` 里的登录 JWT，向鉴权服务换 modelToken 和服务端签发的签名，本地拼出 header，约 0.5 秒，
不落盘，不调用模型。只取 `modelToken` 和 `header` 两个值；脚本失败时只转述它自己以 `du-generate-auth: ` 开头的那行诊断（没有登录态、鉴权
服务返回的 code 等）。header 里的版本号（`sourceVersion`）是脚本里写死的（ducc 2.1.76、ducx
10.168.0.1、dush 0.1.1-rc.3），服务端返回 426 时用 `DU_VERSION` 覆盖。`User-Agent` 见「请求」。
这三种在生产网关上都按各自的源计费，没有被记成 untrusted。账号下有多个登录态时
用 `BAIDU_CC_USERNAME` 指定，测试环境用 `BAIDU_CC_SERVER_ENV=test`，这几个变量原样传给脚本。

鉴权服务的地址和 client token 不在脚本里，在 `.env`（脚本的上一级目录，即插件目录；
`DU_ENV_FILE=<文件>` 指定别处），模板是 `.env.example`：

| 变量 | 作用 |
| --- | --- |
| `AUTH_PROD` / `CLIENT_TOKEN_PROD` | 生产鉴权服务的地址和它的 client token（`x-auth-client-token`） |
| `AUTH_TEST` / `CLIENT_TOKEN_TEST` | 同上，`BAIDU_CC_SERVER_ENV=test` 时用 |
| `LOGIN_DIR` | 登录态目录，不填是 `~/.comate/login-user`；值里的 `$HOME` 会换成真实的 HOME |

脚本只读这几个变量，按 `KEY=VALUE` 一行一个解析（支持引号、`#` 注释、`export ` 前缀和 CRLF），
不执行文件里的内容；环境里已经设了的同名变量优先于 `.env`。缺了地址或 client token 时，脚本说缺哪几个、
去哪个文件找，插件把这句话带进登录失败的错误里。`.env` 在 `.gitignore` 里，装在别的机器上要自己建。

### 独立取凭证

独立的 `./scripts/du-env <token|header|pair|refresh> [ducc|ducx|dush]` 可供其他客户端取凭证。
默认版需要 Bash 3.2 及以上和 `jq`，Node.js 版用 `./scripts/du-env.node`。两个版本在 macOS 上使用系统的
`lockf`，在 Linux 上使用 `util-linux` 的 `flock`，共用缓存和锁，来源都默认是 `ducc`。
若使用随 dush 安装的 `dush.js`，仍需 Node.js 来运行该客户端。

`token` 和 `header` 读取同一份缓存。需要一次取出两项时，用 `pair` 输出包含 `token` 和 `header` 的 JSON。
`refresh` 重新签发这一对凭证。缓存文件是 `~/.cache/du-env/credentials.<来源>.json`，权限为 `0600`。
有效期按签名中的时间戳计算，最多七天。`DU_ENV_HEADER_TTL` 可缩短缓存复用时间，单位为秒，设为 `0` 则每次重新获取。

### 续期

- 每个账号的 header 有效期是 `x-source-auth-timestamp` 加 7 天，账号的 `expires` 就是它。
- `refreshLead` 为 1 天：magpie 从第 6 天起，在 loader、模型列表或请求之前对这个账号调用
  `auth.refresh`，由账号的 `signer` 重签一次，返回要合并进账号的字段（token、header、
  `expires`）。token 一般不变，变的是 header。
- 客户端失败，或拿回的 header 不比现有的新（例如鉴权服务挂了，给回缓存），都算失败，
  10 分钟内不再运行这个客户端（几个账号用同一个签发源时共用这个退避）。失败抛给 magpie，
  退避期内不重复抛。

### 请求

- 请求带 `x-api-key`、同一个 token 的 `Authorization: Bearer` 和 `comate_custom_header`，
  模型列表请求也一样。
- 带有 Magpie 会话 ID 的 `POST /v1/messages` 请求若缺少 `metadata.user_id`，插件会按
  `user_<hash>_account_<accountUuid>_session_<sessionUuid>` 补写该字段。同一账号和会话跨模型复用标识。
  调用方已有的 `user_id` 和缓存断点会保留，Magpie 的内部会话头在发送前移除。
- `User-Agent` 是签这个请求 header 的客户端自己的，`claude-cli` 只给 ducc：
  - ducc：`claude-cli/<sourceVersion> (external, sdk-cli)`。版本取自请求带的签名 header 里的
    `sourceVersion`（现在 ducc 的是 2.1.293），所以两者总是一致，ducc 升级后不用改代码。
    header 里没有版本时用 `lib/user-agent.mjs` 的 `CLIENT_UA`。
  - ducx（客户端或 `generate-ducx` 签的）：`codex_exec/<版本> (<系统>), originator: codex_exec`。
    版本由 header 的 `sourceVersion` 推出（`10.168.0.1` 对应 codex `0.168.0`，即去掉第一段和最后
    一段，再补 `0.`；这是按一个样本推的），读不出来用 `0.168.0`。系统看 header 的 `os`：`darwin`
    （或 `macos`）固定是 `Mac OS 15.3.1; aarch64`，`linux`（以及其他值、没有 `os`）固定是
    `CentOS 7.0.0; x86_64`，都不是本机真实的系统和架构。
  - dush（`generate-dush` 签的）：`Anthropic/JS 0.91.1`，写死。
  - 看的是签 header 的客户端，不是计费源：计费源选 `hermes` 但 header 是 ducx 签的，照样发 codex 的
    UA。额度面板的请求不带签名 header，仍用 `CLIENT_UA`。
  - 网关加上的 `magpie/<版本>` 和 Bun 默认的 `Bun/<版本>` 都会换掉，模型列表请求也一样。
- 账号的 header 过期时先重签。重签不了就不发送，直接返回 401 并带 `X-Magpie-Sign-In: expired`，
  magpie 换别的账号；不会借用别的账号的 header。
- 网关返回 401 或 403 时，让账号的 `signer` 重签，用新 header 再发一次；签不了，或拿回的就是
  刚被拒绝的那个，就把这次的 401 或 403 原样给 magpie。被拒的 header 是这一分钟内签的，就不重签，
  直接原样返回。header 的时间戳只到分钟，同一分钟里重签拿不到更新的 header，只会白跑一次客户端并进入退避。

### 模型

- 列表来自网关的 `/v1/models`，去掉 System One 的 `jev*`；取不到就用内置列表。所有模型
  （Claude、GPT、GLM、DeepSeek、Kimi 等）都走网关的 Anthropic Messages 接口（`/v1/messages`）。
- 网关只给 id，所以上下文、输出上限、思考等级和输入类型维护在 `lib/models.mjs` 的
  `MODELS` 表里，每行 `[id, name, context, efforts, input, output]`，按厂商分组，组内新的
  在前。`id` 是网关的写法，`name` 是显示名（如 `Opus 5.5` 显示为 `Claude Opus 5.5`）。
- 表是 2026-11-26 网关返回的 38 个模型，加上网关已不再列出、仍保留的 Claude Haiku 4.5、
  Claude Sonnet 4.6 和 Grok-4.5，数值取自 models.dev 里厂商自己的条目（`limit`、
  `modalities.input`、`reasoning_options`）。`efforts` 变成 `variants`；只能开关思考或只给
  token 预算的模型没有 `efforts`。GLM-5.4 和 ERNIE 在 models.dev 里没有厂商自己的条目，分别取自
  zai-coding-plan 和 openrouter 的 `baidu/`（ERNIE 是 `-intl` 和 `:free` 版，网关的可能不同）。
- 更新表时运行 `npm run models:diff`：它用 `scripts/du-env.mjs` 的 ducc 凭证取网关列表，再对照
  models.dev，打印网关新增模型的建议行、表里有但网关没列出的模型、以及和 models.dev 不一致的字段。
  它只打印，不改表。网关列表是当前账号可用的那些，`--source` 换来源，`--gateway <文件>` 和
  `--models-dev <文件>` 用已保存的 JSON。
- id 先按原样找，找不到再按忽略大小写和符号匹配（`Kimi K2.6` 和 `kimi-k2.6` 是同一行；
  `gpt-6.1-sol-满血版` 原样命中自己那行，不会落到 `gpt-6.1-sol`）。表里没有的模型用默认值：
  200K 上下文、32K 输出、无 effort、只读文本。网关新增模型时在表里加一行。

### 用量卡片

用额度查询登录取到的 cookie 读 `/api/mine/quota_info` 和 `/api/mine/usage_statistics`。

额度是用户的，每个账号都一样，所以只显示在 magpie 标「首选」的那个账号上（读 magpie 的
`logins.json` 里这个插件账号的 `first` 标记），其他账号的额度查询是停用的，不显示额度；
读不到这个标记（没有文件、这个插件的账号都没标首选）时每个账号都显示。「设为首选」后下一次
读用量就换过去。卡片上的名字用账号自己的名字，不用面板返回的用户名。缺 cookie 或登录过期只在
卡片上提示，不会把账号标成已退出登录。

卡片显示：

- 本月额度：已用 / 上限（¥）。
- 今日已用、本周已用：¥ 和 token。按北京时间计，周从周一开始，今天、本周、本月只请求一次统计。
- 各客户端本月用量：每个一行，取前 5 个，其余合并成「其他」，条是占本月花费的份额。

¥ 是统计里的 quota 除以 250000（本月合计与 `quota_info` 的已用对得上）；token 是输入、输出
和缓存之和。除本月额度外都是展示项（`aside`），不带上限，不会让账号被当成用完。统计读不到时
只少这几项，本月额度照常显示。

两个 magpie 限制的应对：

- 切到「剩余」时，magpie 会把每条进度条取反，且不告诉插件。插件读 magpie 设置
  （`$XDG_CONFIG_HOME` 或 `~/.config` 下 `magpie/settings.json` 的 `quotaLeft`），是「剩余」
  时把客户端和空白项的条反着给，取反后正好复原；今日、本周的条和本月额度一样随模式取反。
  读不到设置按「已用」处理。在页面里切换后，要等下一次读用量（用量页约一分钟）才会对。
- magpie 没有分组或分隔符，两列网格按顺序填。前面的项是奇数个时，补一个空白项（名字为空、
  文字只有 ` · `、条为空）占满那一行，客户端从下一行开始。

### 额度 cookie

- 浏览器登录：用插件自己的临时 profile 启动 Chrome/Edge/Chromium，通过 DevTools 协议读
  cookie，读到后结束浏览器，等它退出再删 profile（里面有统一认证的 cookie）。浏览器启动失败
  或中途被关掉会立即报错，不等满 3 分钟。
- 自动续签：短期的 `session` 几天就过期，统一认证的长期 cookie 会在重定向里重新签发。插件
  逐跳跟随重定向，只向 `baidu-int.com` 及其子域发 cookie，按 domain 和 path 匹配，处理
  `Set-Cookie` 的删除（`Max-Age=0` 或已过期），并把更新后的 cookie 存回数据目录的
  `quota-cookies.json`（0600，所有账号共用一份），下次直接带新的。
- 过期判断：面板返回 401/403、返回 200 但 body 的 `code` 是 401/403、或返回统一认证登录页，
  都算登录过期，卡片提示重新登录额度查询。其他非 2xx（如 502）只报错。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `MAGPIE_DUCC_PATH` / `MAGPIE_DUCX_PATH` | 客户端可执行文件，支持 `~/` 和 PATH 上的名字。不设时先找 PATH，再找 Comate 的安装位置（`~/.comate/baidu-cc/bin/ducc`、`~/.comate/.baidu-cx/baidu-cx/bin/ducx`） |
| `MAGPIE_GENERATE_AUTH_PATH` | `generate-*` 运行的脚本，支持 `~/`。不设时用插件目录下的 `scripts/du-generate-auth` |
| `BAIDU_CC_USERNAME` / `BAIDU_CC_SERVER_ENV` / `DU_VERSION` | 原样传给 `du-generate-auth`：多个登录态时指定用户、`test` 用测试环境、覆盖上报的客户端版本 |
| `DU_ENV_FILE` | `du-generate-auth` 读的 `.env`，默认是脚本上一级目录的 `.env`；里面的变量见「取 header」 |
| `MAGPIE_ONEAPI_HOME` | 客户端运行时的 HOME。magpie 在自己的 HOME（沙箱）下运行时，设成你真正的 HOME，客户端才找得到登录信息 |
| `MAGPIE_ONEAPI_BASE` | 网关地址，默认 `https://oneapi-comate.baidu-int.com/v1`；额度面板用去掉 `/v1` 的同一地址。测试时指向本地服务 |
| `MAGPIE_ONEAPI_BROWSER` | 额度查询登录用的浏览器路径。不设时按平台找 Chrome、Edge、Chromium |
| `MAGPIE_ONEAPI_DATA_DIR` | 插件存数据的目录（额度 cookie 的 `quota-cookies.json`），默认 `~/.config/magpie/plugin-work/baidu-oneapi`（主要给测试用） |

## 验证情况

真实环境（2026-10-11，官方 magpie 0.1.1150，沙箱 HOME，ducc 2.1.258.3，ducx 10.162.0.1）：

- 取 header 每次约 1 秒；`expires` 正好是 header 时间戳加 7 天，header 里的本地字段（`repo`
  等）已清空。
- `magpie provider test` 通过真实网关跑通 Opus 5.5、DeepSeek-V4.1-Flash、GLM-5.3，以及 ducx
  签发的 header 下的 Claude Haiku 4.5。
- `magpie serve`：`baidu-oneapi/Opus 5.5[1m]` 和 `baidu-oneapi/DeepSeek-V4.1-Flash` 返回 200，
  发给网关的 model 是 `Opus 5.5`（`[1m]` 已去掉）。
- 把 `expires` 改到 24 小时内，下一条命令前 magpie 调用 `auth.refresh`，之后的请求带新 header。

三个账号（ducc、generate-ducx、generate-dush）同时发请求，生产网关都返回 200，分别记为 ducc、ducx、dush（2026-11-18）。账号的转换与改名、首选账号显示额度和额度 cookie 的共用目前只有单元测试覆盖。

生产环境（2026-11-18，`du-generate-auth` 直连生产鉴权服务）：三个 `generate-*` 各取一次 header
约 0.4 到 0.6 秒；经插件登录后，每个源用 DeepSeek-V4.1-Flash 发一条请求，分别带 `claude-cli`、codex
和 `Anthropic/JS` 的 User-Agent，网关都返回 200，模型列表也取得到，用量日志里的 source 分别是
`ducc`、`ducx`、`dush`，没有 `-untrusted`。

## 限制和待办

- System One（Decide）不能由插件提供，仍需一个只做 decide 的自定义 provider。
- 没有 `cost`，Usage 里价格为 0。
- `lib/models.mjs` 的数值是厂商规格，不是网关实测的限制，网关可能给得更少。`variants` 只写了
  名字（空对象），未验证 magpie 会把它传成网关认的思考参数。DeepSeek-V4-Flash、Gemini 3.7
  Flash、Kimi K2.6 和 Kimi-K2.7-Code 在 models.dev 里标为 deprecated，但网关仍提供，所以保留。
- 如果已有内置或自定义的 `baidu-oneapi`，插件的 id 会变成 `baidu-oneapi-plugin`，引用
  `baidu-oneapi/<model>` 的 agent 配置和 `modelEfforts` 需要迁移。
- 快速探测依赖 launcher 未公开的行为，最好请客户端维护方提供不调用模型的「输出凭据」命令。
  退回完整运行的路径已经有了。
- Windows 未验证：结束整个进程组只在 POSIX 上实现。GUI 里的登录流程未验证。
- 需要 Bun（magpie 自带）。

## 测试

```sh
bun test
```

159 个用例（`bun test` 末尾会打印总数），只用假客户端、假 `du-generate-auth`（以及本地假鉴权服务下真实的脚本）、假浏览器和本地 HTTP 服务（或替换 `fetch`），不运行真实的
ducc/ducx，也不访问网络。覆盖 header 解析（含脱敏的 ducc 2.1.258 真实输出）、客户端查找、
快速探测与回退、超时结束进程组、错误信息不泄露客户端输出、有效期与续期、退避、过期不发送与
账号之间互不借用、401 重试、每个源一个账号、旧账号转换、首选账号显示额度、额度 cookie 的域名匹配/删除/写回/过期判断、浏览器启动失败、
用量卡片和模型列表。

## 安全

- 客户端的输出只取 token 和 header 两个值；错误信息只说缺了什么，不带输出内容。
- 选 ducc/ducx 时不读 `~/.comate` 下的凭据文件，也不自己实现签名协议，签名完全交给客户端。
  选 `generate-*` 时由 `scripts/du-generate-auth` 读 `~/.comate/login-user` 里的登录 JWT 发给
  鉴权服务（签名仍是服务端签发的，插件不参与计算）。鉴权服务的地址和 client token 在 `.env`
  里，已在 `.gitignore`，不进仓库；`.env.example` 只列变量名，不带值。
- cookie 只发给 `baidu-int.com` 及其子域；浏览器登录用的临时 profile 用完即删。
- 日志只写时间戳，不写 token、header 或 cookie。
