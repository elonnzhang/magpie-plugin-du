# 签发 agent 与计费 source

网关按 `comate_custom_header` 里的 `source` 计费。header 里有两个字段各管一件事：`agentId` 的前缀是签发它的 agent（ducc、ducx、dush、dupi），`source` 是计费的渠道。插件可以把 `source` 改成和签发 agent 不同的渠道再发出去，下面把这种情况写成「签发 agent → source」。

客户端和 `generate-*` 只是取同一个 agent 签名的两种方式，对网关没有区别。实测 ducc 客户端和 `generate-ducc`、ducx 客户端和 `generate-ducx`，两行的 19 格结果完全一样。

## 规则

2026-12-11 实测：6 种签名各签一次（ducc 客户端、ducx 客户端、`generate-ducc`、`generate-ducx`、`generate-dush`、`generate-dupi`），把 `source` 逐个改成网关渠道表里的 19 个渠道，发 `DeepSeek-V4.1-Flash`，再对照 https://oneapi-comate.baidu-int.com/log 的「来源」列。

| 签发 agent → source | 网关 |
| --- | --- |
| A → A | 200，日志来源就是 A |
| 任意 A → dush、duoc、dupi、ai-worker、ai-search、ai-chat-box、hermes | 200，日志来源就是所改的渠道 |
| 不是 A → ducc 或 ducx | 200，但日志记成 `ducc-untrusted` 或 `ducx-untrusted`，不可用 |
| 任意 A → zulu、dodo、dodo-brain、openclaw-official、iCode、int-cursor、biubiu、bunny、dumate、mali-agent | 403（`source authentication failed`） |
| `source` 为空的 header | 不能借用 |

前四行是实测结果，6 种签名一致。最后一行是约定，这轮日志里没有出现来源为空的记录。

## 矩阵

行是签发 agent 和取法，列是改成的 `source`。单元格是网关的结果和日志里的来源。

| 签发 agent（取法） | ducc | ducx | dush | duoc | dupi | ai-worker | ai-search | ai-chat-box | hermes | 其余 10 个 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| ducc（客户端） | 可用 | `ducx-untrusted` | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 403 |
| ducc（`generate-ducc`） | 可用 | `ducx-untrusted` | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 403 |
| ducx（客户端） | `ducc-untrusted` | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 403 |
| ducx（`generate-ducx`） | `ducc-untrusted` | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 403 |
| dush（`generate-dush`） | `ducc-untrusted` | `ducx-untrusted` | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 403 |
| dupi（`generate-dupi`） | `ducc-untrusted` | `ducx-untrusted` | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 可用 | 403 |

## 插件里的对应逻辑

登录列表的每一项是「签发 agent → source」，先列自己签的，再列借用的，存的 source 值不变：

- `ducc → ducc`、`ducx → ducx`：运行对应的客户端。
- `gen/ducc → ducc`、`gen/ducx → ducx`、`gen/dush → dush`、`gen/dupi → dupi`：跑 `scripts/du-generate-auth`。
- `ducc → dush`、`ducc → duoc`、`ducc → dupi`、`ducc → ai-worker`、`ducc → ai-search`、`ducc → ai-chat-box`、`ducc → hermes`：这些渠道没有自己的签名方，先试 ducc 客户端，不行再试 ducx（`signAny`），再把 header 的 `source` 改成所选的渠道。

`billedHeader` 负责改 `source`：

- 签名方就是该 agent：原样保留，header 没带 `source` 时补上。
- 签名方是别的 agent：只允许改成规则表第二行那 7 个（`BORROWABLE`），header 没有 `source` 时拒绝。
- 其余情况抛错，不签发也不续期，所以插件不会产生 `untrusted` 的请求。

## 复测

1. 用一个签名方取一次 header。
2. 只改 header 的 `source`，其余字段不动，经插件的 loader 发一个 `DeepSeek-V4.1-Flash` 请求。
3. 在日志页按模型过滤，看「来源」列：干净的渠道名、`<渠道>-untrusted`，还是根本没有记录（403）。
