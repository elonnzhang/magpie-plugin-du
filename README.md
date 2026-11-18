# magpie-plugin-ducc

把 Baidu OneAPI（oneapi-comate）作为 magpie 的插件 provider（`baidu-oneapi`）。
每个请求都带上 ducc 或 ducx 签发的 API token 和 `comate_custom_header`，网关按
这个 header 计费。header 有效期 7 天，插件从第 6 天起让客户端重新签发。

这是 PoC：内部用，`package.json` 是 `private`，不要发布到 npm（里面有内网域名）。

参考：[magpie 插件写法](https://github.com/magpie-community/plugins/blob/main/README.md#writing-a-package)、
[magpie 插件文档](https://usemagpie.ai/docs/zh/plugins)。

## 使用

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

登录前要先在 ducc 或 ducx 里登录过，并且客户端本身能用。模型写作
`baidu-oneapi/<model>`，例如 `baidu-oneapi/Opus 5.5`。

登录方式只有一个「Baidu OneAPI」，选项有两类：

- 计费源：`ducc`、`ducx`、`dush`、`duoc`、`dupi`、`ai-worker`、`ai-search`、
  `ai-chat-box`、`hermes`。选 ducc 或 ducx 会运行对应客户端取 header；选其他源不运行
  客户端，复用已有的 header，只把其中的 `source` 改成所选的源。账号里还没有 header 时，
  先运行 ducc（失败再 ducx）取一个。
- 额度查询(浏览器登录)：打开浏览器走统一认证，取回 cookie 供用量卡片使用。

### 账号

同一个用户只有一个账号，`accountId` 是用户名。账号里放着 ducc 和 ducx 各自的 header
（`sources`）、当前计费源（`active`）和额度查询的 cookie（`cookies`），每次登录只改
其中一项，其余保留。

magpie 保存登录结果时整体替换，也不会把已存的账号交给登录流程，所以插件只能保留本进程
里见过的部分。在 GUI 或已加载过账号的进程里，先后登录 ducc、ducx、额度查询会累加；在新开
的 `magpie plugin login` 进程里，每次登录都从空账号开始，之前存的其他部分会丢失。登出后
再登录也从空账号开始。

## 工作方式

### 取 header

用 `BAIDU_CC_DEBUG=1` 运行一次客户端，从调试输出里只取 token 和 header 两个值。客户端在
空的临时目录里运行（它的 agent 看不到你的仓库），关掉自动更新，不带宿主的代理。

先用 `--magpie-credential-probe` 运行：launcher 先打印凭据，agent 再因未知选项退出，约
1 秒，不调用模型。如果某个版本不再这样打印，就退回完整运行（ducc `-p "say OK"`，ducx
`exec "say OK"`），这会调用一次模型。

### 续期

- 每个 header 的有效期是 `x-source-auth-timestamp` 加 7 天。账号的 `expires` 取各 header
  中最早且未过期的那个，任何一个快到期都会触发续期。
- `refreshLead` 为 1 天：magpie 从第 6 天起，在 loader、模型列表或请求之前调用
  `auth.refresh`，对每个已登录的客户端各重签一次。token 一般不变，变的是 header。
- 客户端失败，或拿回的 header 不比现有的新（例如鉴权服务挂了，给回缓存），都算失败，
  10 分钟内不再运行这个客户端。部分成功时，失败的那个保持原样；全部失败时，把第一个失败
  抛给 magpie，退避期内不重复抛。

### 请求

- 请求带 `x-api-key`、同一个 token 的 `Authorization: Bearer` 和 `comate_custom_header`，
  模型列表请求也一样。
- 所有请求的 `User-Agent` 都是 ducc 自己的 `claude-cli/<sourceVersion> (external, sdk-cli)`：
  版本取自这个请求带的签名 header 里的 `sourceVersion`（现在 ducc 的是 2.1.293），所以两者
  总是一致，ducc 升级后不用改代码。header 里没有版本（ducx 的 header、额度面板的请求）时用
  `lib/user-agent.mjs` 的 `CLIENT_UA`。网关加上的 `magpie/<版本>` 和 Bun 默认的 `Bun/<版本>`
  都会换掉，模型列表请求也一样。
- 当前计费源的 header 过期时先重签。重签不了就改用另一个客户端仍有效的 header（按那个
  客户端计费）；都不行就不发送，直接返回 401 并带 `X-Magpie-Sign-In: expired`，magpie
  会把账号标成需要重新登录。
- 网关返回 401 或 403 时，依次重签各客户端并重试。客户端签不了就用它手里未过期的 header，
  但不会重发刚被拒绝的那个。

### 模型

- 列表来自网关的 `/v1/models`，去掉 System One 的 `jev*`；取不到就用内置列表。所有模型
  （Claude、GPT、GLM、DeepSeek、Kimi 等）都走网关的 Anthropic Messages 接口（`/v1/messages`）。
- 网关只给 id，所以上下文、输出上限、思考等级和输入类型维护在 `lib/models.mjs` 的
  `MODELS` 表里，每行 `[id, name, context, efforts, input, output]`，按厂商分组，组内新的
  在前。`id` 是网关的写法，`name` 是显示名（如 `Opus 5.5` 显示为 `Claude Opus 5.5`）。
- 表是 2026-10-11 网关返回的 28 个模型，数值取自 models.dev 里厂商自己的条目（`limit`、
  `modalities.input`、`reasoning_options`）。`efforts` 变成 `variants`；只能开关思考或只给
  token 预算的模型没有 `efforts`。
- id 按忽略大小写和符号匹配（`Kimi K2.6` 和 `kimi-k2.6` 是同一行）。表里没有的模型用默认值：
  200K 上下文、32K 输出、无 effort、只读文本。网关新增模型时在表里加一行。

### 用量卡片

用额度查询登录取到的 cookie 读 `/api/mine/quota_info` 和 `/api/mine/usage_statistics`，显示：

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
  `Set-Cookie` 的删除（`Max-Age=0` 或已过期），并把更新后的 cookie 存回账号，下次直接带新的。
- 过期判断：面板返回 401/403、返回 200 但 body 的 `code` 是 401/403、或返回统一认证登录页，
  都算登录过期，magpie 会提示重新登录额度查询。其他非 2xx（如 502）只报错。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `MAGPIE_DUCC_PATH` / `MAGPIE_DUCX_PATH` | 客户端可执行文件，支持 `~/` 和 PATH 上的名字。不设时先找 PATH，再找 Comate 的安装位置（`~/.comate/baidu-cc/bin/ducc`、`~/.comate/.baidu-cx/baidu-cx/bin/ducx`） |
| `MAGPIE_ONEAPI_HOME` | 客户端运行时的 HOME。magpie 在自己的 HOME（沙箱）下运行时，设成你真正的 HOME，客户端才找得到登录信息 |
| `MAGPIE_ONEAPI_BASE` | 网关地址，默认 `https://oneapi-comate.baidu-int.com/v1`；额度面板用去掉 `/v1` 的同一地址。测试时指向本地服务 |
| `MAGPIE_ONEAPI_BROWSER` | 额度查询登录用的浏览器路径。不设时按平台找 Chrome、Edge、Chromium |

## 验证情况

真实环境（2026-10-11，官方 magpie 0.1.1150，沙箱 HOME，ducc 2.1.258.3，ducx 10.162.0.1）：

- 取 header 每次约 1 秒；`expires` 正好是 header 时间戳加 7 天，header 里的本地字段（`repo`
  等）已清空。
- `magpie provider test` 通过真实网关跑通 Opus 5.5、DeepSeek-V4.1-Flash、GLM-5.3，以及 ducx
  签发的 header 下的 Claude Haiku 4.5。
- `magpie serve`：`baidu-oneapi/Opus 5.5[1m]` 和 `baidu-oneapi/DeepSeek-V4.1-Flash` 返回 200，
  发给网关的 model 是 `Opus 5.5`（`[1m]` 已去掉）。
- 把 `expires` 改到 24 小时内，下一条命令前 magpie 调用 `auth.refresh`，之后的请求带新 header。

多来源账号的合并、客户端之间的回退和额度 cookie 写回目前只有单元测试覆盖。

## 限制和待办

- System One（Decide）不能由插件提供，仍需一个只做 decide 的自定义 provider。
- 没有 `cost`，Usage 里价格为 0。
- `lib/models.mjs` 的数值是厂商规格，不是网关实测的限制，网关可能给得更少。`variants` 只写了
  名字（空对象），未验证 magpie 会把它传成网关认的思考参数。DeepSeek-V4-Flash 和
  DeepSeek-V4-Flash-Vision-Exp 在 models.dev 里标为 deprecated，但网关仍提供，所以保留。
- 如果已有内置或自定义的 `baidu-oneapi`，插件的 id 会变成 `baidu-oneapi-plugin`，引用
  `baidu-oneapi/<model>` 的 agent 配置和 `modelEfforts` 需要迁移。
- 在新进程里分别登录会互相覆盖（见「账号」）。
- 快速探测依赖 launcher 未公开的行为，最好请客户端维护方提供不调用模型的「输出凭据」命令。
  退回完整运行的路径已经有了。
- Windows 未验证：结束整个进程组只在 POSIX 上实现。GUI 里的登录流程未验证。
- 需要 Bun（magpie 自带）。

## 测试

```sh
bun test
```

98 个用例，只用假客户端、假浏览器和本地 HTTP 服务（或替换 `fetch`），不运行真实的
ducc/ducx，也不访问网络。覆盖 header 解析（含脱敏的 ducc 2.1.258 真实输出）、客户端查找、
快速探测与回退、超时结束进程组、错误信息不泄露客户端输出、有效期与续期、退避、过期不发送与
客户端回退、401 重试、登录合并、额度 cookie 的域名匹配/删除/写回/过期判断、浏览器启动失败、
用量卡片和模型列表。

## 安全

- 客户端的输出只取 token 和 header 两个值；错误信息只说缺了什么，不带输出内容。
- 不读 `~/.comate` 下的凭据文件，也不自己实现签名协议，签名完全交给客户端。
- cookie 只发给 `baidu-int.com` 及其子域；浏览器登录用的临时 profile 用完即删。
- 日志只写时间戳，不写 token、header 或 cookie。
