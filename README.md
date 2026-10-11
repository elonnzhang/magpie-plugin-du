# magpie-plugin-ducc

把 Baidu OneAPI（oneapi-comate）作为 magpie 的插件 provider（`baidu-oneapi`）。
每个请求都带上 ducc 或 ducx 签发的 API token 和 `comate_custom_header`，网关按
这个 header 计费，没有它请求不会被正常计费。header 有效期 7 天，插件从第 6 天起
让客户端重新签发。

这是 PoC：内部用，`package.json` 是 `private`，不要发布到 npm（里面有内网域名）。

## 使用

```sh
magpie plugin add /path/to/magpie-plugin-ducc
magpie plugin login baidu-oneapi ducc     # 或 ducx
```

GUI 里在 Baidu OneAPI 的 Sign in 中选 ducc 或 ducx。登录前要先在对应客户端里
登录过，并且客户端本身能用。模型写作 `baidu-oneapi/<model>`，例如
`baidu-oneapi/Opus 5.5`。

## 工作方式

- 登录：用 `BAIDU_CC_DEBUG=1` 运行一次客户端，从它的调试输出里只取 token 和
  header 两个值。客户端在一个空的临时目录里运行（它的 agent 看不到你的仓库），
  关掉它的自动更新，也不带宿主的代理。先用 `--magpie-credential-probe` 运行：客户端
  的 launcher 会先打印凭据，agent 再拒绝这个未知选项退出，大约 1 秒，不调用模型。
  如果某个版本不再这样打印，就退回完整运行（ducc `-p "say OK"`，ducx
  `exec "say OK"`），这会调用一次模型。
- 有效期：`expires` 取 header 的 `x-source-auth-timestamp` 加 7 天。
  `refreshLead` 设为 1 天，所以 magpie 从第 6 天起，在 loader、模型列表或请求之前
  调用 `auth.refresh`，让客户端重新签发。token 本身一般不变，变的是 header。
- 重签失败：客户端失败，或者拿回的 header 不比现有的新（例如它的鉴权服务挂了，
  给回缓存），都算失败，10 分钟内不再运行客户端。最后一天里旧 header 仍然可用。
- 过期后不发送：header 已经超过 7 天又重签不了时，请求不会发出去，直接返回
  401，带 `X-Magpie-Sign-In: expired`，magpie 会把账号标成需要重新登录。
- 网关返回 401 或 403 时，重签一次，再重试一次。
- 模型：列表来自网关的 `/v1/models`，去掉 System One 的 `jev*`；取不到就用内置的
  默认列表。所有模型（Claude、GLM、DeepSeek、gpt、Kimi）都走网关的 Anthropic
  Messages 接口（`/v1/messages`）。

## 环境变量

| 变量 | 作用 |
| --- | --- |
| `MAGPIE_DUCC_PATH` / `MAGPIE_DUCX_PATH` | 客户端可执行文件，支持 `~/` 和 PATH 上的名字。不设时先找 PATH，再找 Comate 的安装位置（`~/.comate/baidu-cc/bin/ducc`、`~/.comate/.baidu-cx/baidu-cx/bin/ducx`） |
| `MAGPIE_ONEAPI_HOME` | 客户端运行时的 HOME。magpie 在自己的 HOME（沙箱）下运行时，设成你真正的 HOME，客户端才找得到登录信息 |
| `MAGPIE_ONEAPI_BASE` | 网关地址，默认 `https://oneapi-comate.baidu-int.com/v1`；测试时指向本地服务 |

## 已验证（2026-10-11）

环境：官方 magpie 0.1.1150，沙箱 HOME，ducc 2.1.258.3，ducx 10.162.0.1。

- `magpie plugin add`、`magpie plugin login baidu-oneapi ducc` 和 `ducx` 都能用，
  每次约 1 秒。保存的 `expires` 正好是 header 时间戳加 7 天，header 里的本地
  字段（`repo` 等）已清空。
- 通过真实网关，`magpie provider test` 跑通 Opus 5.5、DeepSeek-V4.1-Flash、GLM-5.3，
  以及 ducx 签发的 header 下的 Claude Haiku 4.5。
- `magpie serve` 网关路径：`baidu-oneapi/Opus 5.5[1m]` 和
  `baidu-oneapi/DeepSeek-V4.1-Flash` 都返回 200。发给网关的 model 是 `Opus 5.5`
  （`[1m]` 已去掉）。
- 用本地回显服务检查了每个请求：都带 `x-api-key`、同一个 token 的
  `Authorization: Bearer` 和 `comate_custom_header`，模型列表请求也一样。
- 续期：把保存的 `expires` 改到 24 小时以内，下一条命令前 magpie 调用
  `auth.refresh`，ducc 签出新 header，账号随之更新，之后的请求带的是新 header。

## 限制和待办

- System One（Decide）不能由插件提供，仍然需要一个只做 decide 的自定义 provider。
- 没有 `variants`，magpie 不显示 effort 选择；没有 `cost`，Usage 里价格为 0。
- 上下文和输出上限是占位值（1M / 32K），所有模型都一样。
- provider id：如果已经有内置或自定义的 `baidu-oneapi`，插件的 id 会变成
  `baidu-oneapi-plugin`。引用 `baidu-oneapi/<model>` 的 agent 配置和
  `modelEfforts` 需要迁移。
- 同一用户的 ducc 和 ducx 登录会合并成一个账号（`accountId` 是用户名），后登录的那个
  替换前一个。
- 快速探测依赖客户端 launcher 未公开的行为。最好请客户端维护方提供一个不调用模型的
  “输出凭据”命令。退回完整运行的路径已经有了。
- Windows 未验证：结束整个进程组只在 POSIX 上实现。GUI 里的登录流程未验证。
- 需要 Bun（magpie 自带）。

## 测试

```sh
bun test
```

一共 30 个用例，只用假客户端和本地 HTTP 服务，不运行真实的 ducc/ducx，也不访问网络。
覆盖：header 解析（含 ducc 2.1.258 的真实输出，已脱敏）、客户端查找、快速探测和
完整运行的回退、超时后结束整个进程组、错误信息不泄露客户端输出、7 天有效期、
第 6 天续期、退避、过期不发送、401 重试、模型列表。

## 安全

- 客户端的输出只取 token 和 header 两个值；错误信息只说缺了什么，不带输出内容。
- 不读 `~/.comate` 下的凭据文件，也不自己实现签名协议，签名完全交给客户端。
- 日志只写时间戳，不写 token 和 header。
