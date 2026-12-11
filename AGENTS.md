# magpie-plugin-du

Baidu OneAPI 的 magpie 插件：入口 `index.mjs`，其余在 `lib/`，独立脚本在 `scripts/`。用户文档见 `README.md`。

## 怎么在这里工作

- `bun test`：离线跑完全部测试（假客户端、假脚本、本地 HTTP），改完必须全绿。仓库约定（README 写到的路径和变量、
  `.env.example`、打包、日志不带凭据、模型表顺序）都在 `test/repo.test.mjs` 等测试里，失败就照它改。
- 网关的模型列表变了：`bun run models:diff`，按输出改 `lib/models.mjs`，再同步 `test/models.test.mjs` 里的网关列表。
- 不运行真实的 ducc / ducx / dush，不请求网关或鉴权服务；`.env` 里是密钥，不读、不提交。

## 测试抓不到的

- 新行为要有测试；不要为了让测试通过而改掉已有用例的断言。
- 只改请求需要的部分；代码注释只写代码表达不了的约束，语气和密度跟周围一致。
- 不往 `README.md` 里写会过时的数字（模型数、用例数）。
