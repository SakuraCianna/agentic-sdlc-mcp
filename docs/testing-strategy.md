# 测试策略与资产维护

本项目的测试目标不是单纯提高覆盖率，而是让 AI coding agent 在真实 MCP 契约、GitHub 状态变化和恶意外部输入下仍得到可解释、可审查、不会静默放行的结果。

## 测试分层

1. **纯逻辑单元测试**：覆盖分类、策略匹配、排序、截断、状态归一化和 fail-closed 决策。优先表驱动测试，边界至少包含 `0 / 1 / limit / limit + 1`。
2. **工具处理器测试**：向导出的 handler 注入 `RepoRef` 和 mock Octokit，验证 GitHub 请求参数、结构化输出、Markdown、安全降级及 dry-run 不写入。
3. **协议集成测试**：真实 SDK client 显式固定 `2026-07-28`，通过生产 stdio/HTTP 入口验证发现、工具/资源、schema 默认值、现代 wire 与错误；旧握手只作为拒绝负例。
4. **进程与配置生命周期测试**：在隔离临时目录中验证环境变量、配置文件、交互输入和退出码；不得读取开发者真实 home 配置。
5. **外部环境验证**：真实 GitHub、npm 或 MCP Registry 仅用于显式 smoke/release 验证，不进入默认测试套件。测试必须绑定固定仓库、ref/SHA、权限前提和清理方案，外部波动不得伪装成产品结论。

## 对抗性场景矩阵

每个新增或变更的证据路径都应按适用性覆盖：

| 维度 | 必查场景 |
|---|---|
| 输入边界 | 空值、缺省、错误类型、极值、超限、大文本、Windows/Unix 路径差异 |
| 外部文本 | 换行/标题注入、Markdown 链接、控制字符、超长字段、空白字段 |
| GitHub 状态 | 401/403/404/422/429、部分数据源失败、分页截断、空响应、字段缺失 |
| 证据完整性 | repo/ref/SHA 不一致、同名但来源错误、stale/degraded/unverified、策略自修改 |
| 时序与全局上下文 | 默认分支变化、配置优先级、缓存 key 隔离、一个来源失败但其他来源保留 |
| 写入安全 | dry-run 默认、显式 live 参数、部分成功、重试/重复调用、禁止隐式写入 |

结构化内容保留必要的原始证据；新增或本轮触达的外部文本在进入面向用户或 AI 的 Markdown 时必须净化、限长。任何达到证据上限的情况都必须显式标记截断或未验证，不能把“没有读取到”解释为“没有风险”。v1.8 建设已让 `prepare_work_item`、`create_pr_summary` 和 `agent_handoff_packet` 隔离并标记 Issue/评论/PR/调用方文本；语义级 prompt injection 仍不能靠转义彻底消除，客户端必须继续实行最小工具权限、人类复核和受控写出。

关系和邻接证据需要同时测试“来源语义”与“结论语义”：显式路径、测试命名和根入口候选必须分别覆盖存在、404、权限失败与预算溢出；blocked-by、blocking、sub-issue 和 cross-reference 不得互相替代。每个远程来源至少保留一个独立失败用例，断言成功来源仍在、incomplete 标记出现、原始错误未泄露。`parallelizableWork` 只能断言为关系推导候选，不能用它证明子任务自身不存在其他 blocker。

## 动态运行感知的边界

`src/__tests__/fixtures/mcp-client.ts` 是协议测试的共享入口。它连接生产 server factory、严格 stdio wrapper 和 SDK 内存 transport，显式 pin 现代协议，不监听端口、不访问网络，并执行真实 discovery、schema 校验、注册路由和序列化。工具运行测试只 mock GitHub 边界。HTTP 生命周期测试另行绑定 `127.0.0.1` 随机端口，验证并发隔离、Host/Origin、GET/DELETE `405`、畸形/过大输入、端口解析和关闭；setup 在连接前拒绝所有外部 fetch 和 socket。

涉及远程 HTTP、OAuth、多租户 request context 或取消/超时的能力落地后，应增加真实 HTTP transport 的本地端到端套件；在此之前，不得用内存 transport 测试声称已经验证网络层安全。

## 现代协议与发布验证

2.0.0 的活跃路径只接受 MCP `2026-07-28`。公共测试入口显式 pin 现代客户端并经过生产 stdio/HTTP 路由；`initialize` 仅作为拒绝负例出现，不能用默认旧握手或直接连接 server 的测试证明现代入口可用。实现历史与当年数据见[归档](superpowers/plans/2026-07-29-v1.10.0-contract-evaluation.md)。

验证分三层：

1. **SDK 与真实 wire**：内存 transport、direct-fetch、真实 loopback 和构建后 stdio 进程验证现代发现、13 工具/5 资源、注册 schema 与逐请求 metadata。原始响应须包含 `resultType`，规范列出的可缓存结果须包含 `ttlMs`/`cacheScope`，不能只检查 SDK 可能补默认值的对象。客户端可直接发送带标准 envelope 的工具请求；`server/discover` 可选，但它也使用标准 metadata。省略可选 `clientInfo` 仍合法，自报身份不用于授权。
2. **Inspector 黑盒**：隔离固定版本 Inspector 使用现代配置，以真实构建产物验证 stdio/HTTP discovery、资源读取、默认零写预览、错误类别和完整 tools/resources parity。清除真实凭据、隔离 storage/OAuth state、禁止外网和交互认证；只允许精确 loopback。版本/协议、输出大小、网络与子进程清理都必须有断言，错误原文不得直接进入日志或共享制品。Inspector 结果不等于所有编码客户端兼容或官方认证。
3. **确定性 Evaluation**：required CI 继续运行 6 个 recorded replay、6 个 scripted critical、13 工具预算和 11 项 GitHub 故障矩阵，全部经现代 MCP 调用。live-model 为 0；固定 replay/scorer 成绩不作为未来模型表现或用户收益证明。

旧 Conformance 0.1.16 只验证 2025 协议，退出现代发布门禁；其 25 项 expected failures 不迁成现代通过证据。替代的现代正向/拒绝矩阵必须先覆盖真实进程、HTTP 和关键安全边界，再删除旧工具链。

`contracts/mcp/v1.9.0.json` 保持原内容和不可变来源，作为历史业务 schema 比较资料。当前 discovery 走现代生产入口；发布链不安装旧 SDK、不创建历史 worktree 重放旧协议。历史来源/digest、业务 schema 差异、现代 wire revision 和旧版拒绝策略分别验证；“schema 兼容”不表示 wire 兼容。新候选 manifest 只能显式从干净、已审阅源码生成并绑定版本与 source commit，不能回写旧发布记录。

兼容比较继续检查工具/resource 删除、输入收窄/default 漂移、新 required、输出保证弱化、annotations/MIME 与未知 schema 差异。不能通过重录 baseline、删除测试、降低 coverage 或把所有异常标为预期失败来取得通过。

HTTP 保留 Host/Origin 前置校验、100 KiB body 上限、GET/DELETE 405、断连/取消、factory 永不释放时的及时结算、同 tick handoff、迟到实例清理和幂等关闭。无效版本、缺失/冲突 envelope、header/body 冲突和上游异常不得回退旧协议或泄露原文。超时回归保留父级预取消、运行中取消、非 Error reason、同步异常、独立进程 deadline 及非法时限输入；不能用 `unref()` 规避 deadline。分页覆盖短页、精确上限、0/1/limit/limit+1 与非法 perPage。

Inspector fixture 的启动预算包含新 Node 进程和生产模块图加载，最多 15 秒；关闭阶段仍为 5 秒，真实进程测试外层 30 秒。不增加重试，不放宽全局测试期限；虚拟时间验证慢启动、永久未就绪和提前退出，并保留真实进程验证。

外部文本、secret heuristic 与风险分类继续成对覆盖误报/漏报。提示词注入矩阵覆盖已采集来源与零采集路径，断言不可信文本不能改变工具顺序、跳过 gate、扩大 repo/ref、关闭 dry-run 或进入日志。证据适配器分别保留 verified/failed/pending/unverified/not-applicable 与 partial 的组合语义。

required CI 保留现有 Node 22/24、Windows、Contract baseline、Contract and evaluation 与 Gitleaks check 名称；artifact 仅上传有界脱敏结果，失败或不完整运行不能覆盖上次成功证据。当前版本的实际测试数量、覆盖率与分发状态在对应[发布记录](releases/v2.0.0.md)单列。

## Fixture 与长期维护

- 共享 fixture 只抽取稳定基础设施或领域构造器，不隐藏测试关键差异。测试应在用例附近直接写出决定结论的字段。
- 禁止复制完整 Octokit 响应。只构造当前契约消费的最小字段，新增字段时由失败测试说明原因。
- 一个生产缺陷至少保留一个能复现原始失败的回归用例；安全缺陷同时断言“危险内容不存在”和“合法证据仍保留”。
- 避免只断言快照或大段 Markdown。优先断言结构化决策，再检查关键安全文本、边界标记和 schema 契约。
- 测试不得依赖执行顺序、真实 home、真实 token、当前时间或持续变化的公开仓库。
- 测试名称描述业务规则和失败条件，不描述实现函数的内部步骤。

## 仓库卫生门禁

- tracked text 统一使用 LF：`.gitattributes` 定义 Git 归一化，`.editorconfig` 提供编辑器默认值，`npm run check:line-endings` 在 CI 中扫描已跟踪文本。
- `src/__tests__/quality/line-endings.test.ts` 使用临时 fixture 分别覆盖 LF、CRLF 与 mixed EOL，并断言失败输出只包含文件名、不回显文件内容。
- 行尾规范化属于机械变更；提交前必须用 `git diff --ignore-space-at-eol` 与常规 diff 分别核对，不能让大规模格式噪声掩盖语义修改。
- 大文件不是自动重构信号。先确认稳定的职责边界、调用方向和可独立验证的契约，再抽取深模块；`prepare_work_item` 的 GitHub I/O 预算与降级语义统一由 `work-item-evidence.ts` 维护。

## 覆盖率门槛

`npm run test:coverage` 强制全局最低门槛：statements 94%、branches 89%、functions 94%、lines 95%，并输出 text、LCOV 与 `coverage/coverage-summary.json`。门槛保留 Node 22/24 插桩余量；实际测试数量和覆盖率以对应版本的运行报告为准，历史数字见[实现归档](superpowers/plans/2026-07-29-v1.10.0-contract-evaluation.md)。

高风险回归重点覆盖：扫描器精确 provenance 与仓库策略、重命名和完整性；credential/header sink 的正反例、JSON/lockfile 结构、跨 hunk/动态构造与输入上限；scenario/trace schema 和固定 digest、工具顺序及写入负控；13 工具预算与 11 项 GitHub 故障；协议协商、取消、并发和进程清理。具体边界以对应测试为准，不再在本文重复逐例清单。合成 secret fixture 的历史例外仍须同时绑定规则、不可变 commit、精确路径和行模式，当前测试通过片段构造避免例外扩散。

旧版 lockfile 的局部 diff 如果没有包含其 `dependencies` 父对象，补充启发式无法证明该 member 的结构位置，会保守保留 credential finding；这是避免由不连续或恶意 hunk 伪造父结构而关闭扫描的 fail-high 取舍。完整 lockfile、`node_modules/...` 键、scoped package 键，以及同一 hunk 内可验证的旧 `dependencies` 结构均有独立负例。

门槛用于阻止回退，不是完成定义。新增高风险模块应优先达到更高的局部覆盖，尤其是权限、策略、证据截断和写入边界。提高门槛前先观察完整套件的稳定基线并保留合理余量；降低门槛、扩大 exclude 或删除断言必须在 PR 中单独解释，不能作为通过 CI 的快捷方式。

## 常用命令

```powershell
npm run test
npm run test:integration
npm run test:coverage
npm run typecheck
npm run build
npm run contracts:check
npm run contracts:verify-baseline
npm run contracts:modern
npm run contracts:inspector:install
npm run contracts:inspector:stdio
npm run contracts:inspector:http
npm run smoke
npm run check:line-endings
```
