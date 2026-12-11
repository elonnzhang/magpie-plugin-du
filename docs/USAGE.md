# 使用说明

这份文档按任务写：装插件、登录、用模型、看额度、在别的工具里取凭证、更新模型表、排查问题。插件怎么取 header、怎么续期、请求带什么，见 [README 的「工作方式」](../README.md#工作方式)。

## 准备

插件有两种取凭证的方式，任选一种。

用客户端签发时，先在 ducc 或 ducx 里登录，并确认客户端本身能用。插件会运行它取 header。

不装客户端时，用 `generate-*` 计费源，需要三样东西：

- `~/.comate/login-user` 下有登录态（ducc、ducx 或 dush 登录过就有）。
- 机器上有 `bash`、`curl` 和 `jq`。
- 插件目录里有 `.env`，写着鉴权服务的地址和 client token。

建 `.env`：

```sh
cp .env.example .env
# 填 AUTH_PROD 和 CLIENT_TOKEN_PROD，测试环境再填 AUTH_TEST 和 CLIENT_TOKEN_TEST
```

`.env` 在 `.gitignore` 里，换一台机器要重新建。

## 安装插件

从 GitHub 安装：

```sh
magpie plugin add github:elonnzhang/magpie-plugin-ducc
```

要固定版本，在后面加 `#<分支、标签或提交>`，例如 `#main`。

从本地目录安装：

```sh
magpie plugin add /path/to/magpie-plugin-ducc
```

从本地目录装时，magpie 直接加载这个目录。改了代码以后，magpie 会自己重启插件进程，不用重装。

确认装好了：

```sh
magpie plugin list
```

输出里应该有一行 `baidu-oneapi (Baidu OneAPI, <数量> models)`。

## 登录一个计费源

```sh
magpie plugin login baidu-oneapi
```

在选项里选一个计费源。每个计费源登录一次就是一个账号，账号名是 `<用户名> - <计费源>`，例如 `zhangjiabin02 - ducc`。

| 计费源 | 谁签发 header | 需要什么 |
| --- | --- | --- |
| `ducc`、`ducx` | 对应的客户端 | 客户端已登录 |
| `generate-ducc`、`generate-ducx`、`generate-dush` | `scripts/du-generate-auth` 向鉴权服务取 | 「准备」里的三样东西 |
| `dush`、`duoc`、`dupi`、`ai-worker`、`ai-search`、`ai-chat-box`、`hermes` | ducc，ducc 签不了就用 ducx。header 里的 `source` 改成所选的计费源 | ducc 或 ducx 已登录 |

网关按 header 里的 `source` 计费。`generate-ducc` 计为 `ducc`，`generate-ducx` 计为 `ducx`，`generate-dush` 计为 `dush`。

再登录同一个计费源，会替换它原来的账号，不影响别的账号。

## 在 agent 里用模型

模型名写作 `baidu-oneapi/<网关的模型 id>`，例如：

```sh
magpie claude "baidu-oneapi/Opus 5.5"
```

模型 id 里有空格时，要加引号。

magpie 只转发在 Baidu OneAPI 的模型列表里勾选了的模型。没勾选的模型，magpie 直接返回 403，错误信息是 `model baidu-oneapi/<id> is not one of the models ticked for Baidu OneAPI in magpie`。要用这个模型，先在 magpie 里勾选它。

网关列出的模型，就是你的账号能用的模型。列表里没有的模型，有的仍然能用，有的会返回 503。

## 有多个账号时选用哪一个

magpie 会在几个账号之间挑选。一个账号限流或出错时，magpie 换下一个。

要固定用某个账号，在 magpie 里把它设为「首选」，或者停用、移除其他账号。

## 查看额度

额度要用浏览器登录统一认证后才能读到：

1. 运行 `magpie plugin login baidu-oneapi`。
2. 选「额度查询(浏览器登录)」。
3. 在弹出的浏览器里完成统一认证登录。登录完成后，浏览器自己关闭。

额度属于用户，所以只显示在标了「首选」的账号上。卡片显示本月额度、今日和本周的花费，以及各客户端本月的花费。

cookie 过期后，卡片会提示「额度登录已过期」。重新做一遍上面三步即可。

## 在别的工具里取凭证

`scripts/du-env` 输出 token 和 header，给不经过 magpie 的工具用。它先签发一次，然后从缓存里读，缓存到 header 过期为止。

```sh
./scripts/du-env token            # 只要 token
./scripts/du-env header           # 只要 comate_custom_header
./scripts/du-env pair             # {"token": ..., "header": ...}
./scripts/du-env refresh          # 重新签发，不输出
./scripts/du-env pair ducx        # 换计费源：ducc（默认）、ducx 或 dush
```

`scripts/du-env` 需要 Bash 3.2 及以上和 `jq`。没有 `jq` 时，改用 Node.js 版 `./scripts/du-env.node`，参数相同。两个版本用同一份缓存 `~/.cache/du-env/credentials.<计费源>.json`。

同时要 token 和 header 时，用 `pair`，一次取出。分开调 `token` 和 `header`，两次之间缓存可能刚好被刷新，取到的两个值就不配对了。

```sh
pair=$(./scripts/du-env pair)
token=$(jq -r .token <<<"$pair")
header=$(jq -r .header <<<"$pair")
```

想让缓存短于 7 天，设 `DU_ENV_HEADER_TTL`，单位是秒。设为 `0` 时每次都重新签发。

## 不经过客户端直接取凭证

`scripts/du-generate-auth` 直接向鉴权服务取凭证，每次大约 0.5 秒，不写缓存：

```sh
bash scripts/du-generate-auth token ducc     # modelToken
bash scripts/du-generate-auth header ducx    # header
bash scripts/du-generate-auth json dush      # {"username", "modelToken", "header", "sessionKey"}
```

脚本没有执行权限，所以用 `bash` 运行，插件也是这样调用它的。

需要时设置下面这些变量：

| 变量 | 什么时候设 |
| --- | --- |
| `BAIDU_CC_USERNAME` | `~/.comate/login-user` 下有多个登录态 |
| `BAIDU_CC_SERVER_ENV=test` | 用测试环境的鉴权服务 |
| `DU_VERSION` | 鉴权服务返回 426，要求更新的客户端版本 |
| `DU_ENV_FILE` | `.env` 不在插件目录 |

## 更新模型表

网关增删模型后，运行：

```sh
npm run models:diff
```

它用 ducc 的凭证取网关的模型列表，再对照 models.dev，打印三类内容：

- 网关新增的模型，并给出可以直接粘进 `lib/models.mjs` 的 `MODELS` 行。
- 表里有、但网关这次没列出的模型。
- 表里某一行和 models.dev 不一致的字段。

脚本只打印，不改文件。你对照输出手动编辑 `lib/models.mjs`，然后运行 `bun test`。

网关列表只包含当前账号能用的模型。要用别的账号取列表，加 `--source ducx`。没有网络时，用 `--gateway <文件>` 和 `--models-dev <文件>` 读之前保存的 JSON。

## 排查问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| magpie 返回 403，提示 `is not one of the models ticked` | 这个模型在 magpie 里没勾选 | 在 magpie 的 Baidu OneAPI 模型列表里勾选它 |
| 返回 503，提示「当前分组 default 下模型 … 暂无可用渠道」 | 网关没给你的分组配这个模型 | 换一个模型 |
| 返回 401，响应头带 `X-Magpie-Sign-In: expired` | header 过期了，签发方又签不出新的 | 确认 ducc 或 ducx 还能用，然后重新登录这个计费源 |
| 登录失败，提示 `ducc executable not found` | 插件找不到客户端 | 设 `MAGPIE_DUCC_PATH` 或 `MAGPIE_DUCX_PATH` 为客户端路径 |
| 登录失败，提示 `did not return COMATE_CUSTOM_HEADER` | 客户端没登录，或登录已失效 | 在客户端里重新登录 |
| magpie 在自己的 HOME 下运行，客户端找不到登录信息 | 客户端用的是 magpie 的 HOME | 设 `MAGPIE_ONEAPI_HOME` 为你的真实 HOME |
| `generate-*` 登录失败，提示 `AUTH_PROD and CLIENT_TOKEN_PROD not set` | 没有 `.env`，或 `.env` 里缺这两项 | 按「准备」一节建 `.env` |
| `generate-*` 提示 `multiple accounts in …` | `~/.comate/login-user` 下有多个登录态 | 设 `BAIDU_CC_USERNAME` |
| `generate-*` 提示 426 | 上报的客户端版本太旧 | 设 `DU_VERSION=<新版本>` |
| 额度卡片提示「登录「额度查询」以查看额度」 | 还没有额度 cookie | 按「查看额度」一节登录 |

所有环境变量的说明，见 [README 的「环境变量」](../README.md#环境变量)。

## 运行测试

```sh
bun test
```

测试只用假客户端、假浏览器和本地 HTTP 服务，不会运行真实的 ducc 或 ducx，也不访问网络。
