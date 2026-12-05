# agentic-sdlc-mcp 2.0.0：仅支持现代协议的发布设计

状态：**已实施并正式发布 2.0.0**。日期：2026-12-06。验证与分发证据见[发布记录](../../releases/v2.0.0.md)。

## 目标与范围

将产品发布为 `agentic-sdlc-mcp@2.0.0`，运行时和活跃验证链仅支持 MCP `2026-07-28`。移除项目维护的 2025 协议服务路径、fallback、双时代成功矩阵和仅适用于旧协议的发布设施。旧客户端必须得到明确拒绝，不能静默降级；已发布 1.11.0 是旧客户端的回退版本。

继续复用 GitHub 证据、仓库策略、13 个 MCP 工具、5 个静态资源和只读 CLI。运行范围仍为本机 stdio 与 loopback HTTP；业务写入默认预览、只读模式和人工控制边界继续执行。

本次“采用新协议”不扩展为远程 OAuth、多租户、托管服务或新增业务工具。基础消息模式交由 SDK 实现并验证，不额外增加业务交互；tasks 等扩展仅按实际需求声明，不能添加空实现来冒充能力支持。

## 规范与依赖依据

- [MCP 最新正式发布](https://github.com/modelcontextprotocol/modelcontextprotocol/releases/latest)在核验时仍为 `2026-07-28`。其[变更说明](https://modelcontextprotocol.io/specification/2026-07-28/changelog)、[基础消息定义](https://modelcontextprotocol.io/specification/2026-07-28/basic)和[Discovery 定义](https://modelcontextprotocol.io/specification/2026-07-28/server/discover)约束无 initialize 握手、逐请求 metadata、`server/discover` 和现代结果格式。
- [官方 SDK 的严格模式](https://ts.sdk.modelcontextprotocol.io/v2/serving/legacy-clients)提供 `legacy: 'reject'`。设计调研时已从当时安装的 SDK 2.0.0 类型与实现核验该能力；1.11.0 的双协议行为源于项目适配器选择。2.0 实施升级 SDK 后固定严格模式。
- 本版按核验时的稳定版本精确固定 [server](https://registry.npmjs.org/@modelcontextprotocol%2fserver/2.4.0)/[client](https://registry.npmjs.org/@modelcontextprotocol%2fclient/2.4.0) **2.4.0**、[Node adapter](https://registry.npmjs.org/@modelcontextprotocol%2fnode/2.1.2) **2.1.2**、[Express adapter](https://registry.npmjs.org/@modelcontextprotocol%2fexpress/2.0.2) **2.0.2**；不假定各包版本号必须相同。现有其他依赖保持任务相关的最小变更，产品 Node 22+ 下限保留。

## 协议行为

| 项目 | 2.0.0 行为 |
|---|---|
| 支持的协议 | 只声明并接受 `2026-07-28` |
| 发现 | 实现 `server/discover`，请求同样遵守标准 `_meta`；是否预先探测由客户端选择，不能变成新握手前置条件 |
| 请求 | `Mcp-Method`/`Mcp-Name` 等 HTTP headers、逐请求 `_meta` 版本与能力使用官方 SDK 校验；身份和能力不从旧 initialize 状态继承 |
| 结果 | 由 SDK 生成 `resultType` 和服务端 metadata；业务 handler 保持人类可读内容与 schema 校验后的结构化内容 |
| 缓存格式 | 对规范列出的可缓存结果断言 wire 上存在 `ttlMs`/`cacheScope`；默认采用 SDK 保守的 `0`/`private`，不增加共享缓存或复用旧 gate 证明 |
| 旧请求 | `initialize`、旧版本和缺失现代 envelope 的请求明确拒绝，不创建旧 server、不执行工具、不回退；不能把 discover 可选误写为其 envelope 可省略 |
| 旧通知 | 按 SDK 规范确认或丢弃，不作为调用业务逻辑的入口 |
| HTTP | 保留 loopback、Host/Origin 前置校验、100 KiB body 上限、GET/DELETE 405、安全错误和幂等关闭 |
| 请求生命周期 | 保留断连、取消、关闭与 pending factory 竞态保护；目标 SDK 若已覆盖某项，须以同等回归证明后才能移除项目补丁 |

严格入口使用官方 API，且调用方不能通过 options 重新启用旧协议：

```typescript
serveStdio(createAgenticSdlcServer, { ...options, legacy: "reject" });
createSdkMcpHandler(createAgenticSdlcServer, { legacy: "reject" });
```

HTTP 删除 `serveLegacyJsonRequest`、`isLegacyRequest` 分流及旧 transport 导入；stdio 收敛参数类型并在运行时固定严格模式。`initializeConfig()` 属于本地配置初始化，不是旧协议握手，不按名称误删。

## 实施顺序

| 阶段 | 文件与工作 | 验收 |
|---|---|---|
| 1. 固定依赖与现代测试入口 | `package.json`、lockfile、`src/__tests__/fixtures/mcp-client.ts`；精确固定 SDK 包，公共 client 显式 pin 现代版本并经过生产入口 | 消除默认 initialize 和直接绕过路由的测试假阳性；原领域回归继续通过 |
| 2. 移除运行时兼容层 | `src/stdio-server.ts`、`src/http-server.ts` 及 protocol/era/process 集成测试 | stdio、真实 HTTP、构建后进程均拒绝旧请求；13 工具、5 资源现代调用正常；factory/取消/关闭竞态保留 |
| 3. 迁移契约与 Evaluation | `scripts/lib/mcp-contract-client.mjs`、契约生成/检查脚本、`src/contracts/`、evaluation fixtures | 当前 discovery 走现代生产入口，删除旧 SDK loader/fallback；12 场景、critical 6/6、13 预算、11 故障仍经真实现代 MCP 调用验证 |
| 4. 替换黑盒门禁 | Inspector runner/fixtures、Conformance runner、`tools/conformance/`、相关 tests 与 CI | Inspector 使用已核实的 `protocolEra: 'modern'` 配置，不虚构 CLI 参数；完整现代 discovery、资源读取、零写预览和错误矩阵先通过，再移除旧 Conformance 工具链 |
| 5. 更新公开契约与迁移说明 | README 中英、CLAUDE、客户端配方、Skill、测试文档、版本元数据和 2.0 发布说明 | 明确 wire 破坏性变化、旧客户端回退 1.11.0、重启与 discovery 验证；不把旧客户端配方当现代客户端实测 |
| 6. 审查、合并与发布 | 独立审查、实际 tarball、PR/main CI、现有 npm/Registry OIDC 流程 | 所有发布门禁通过后发布 v2.0.0，独立核验最终包、Registry、tag/source 和运行时身份 |

阶段 1 与 2 分开验证，先暴露旧测试入口依赖再删兼容层；阶段 3 与 4 完成替代覆盖后，才能删除相应旧测试设施。

## 契约与测试治理

- 不改写 `contracts/mcp/v1.9.0.json` 的历史内容和来源。保留历史 schema 作为审计数据；现代发布链不再安装或运行旧 SDK 来重放旧协议。
- 现代契约采集显式记录支持的 wire revision 与拒绝旧版的策略。业务 tool/resource schema 继续做差异审查，不能把“schema 无 breaking”解释为旧协议仍可连接。
- 2.0 的契约基线按显式、可审查命令生成，绑定 reviewed candidate/source；正式 tag 发布后再建立该发布点的不可变重放证据。不得从新工作树伪造旧发布基线。
- 旧 Conformance 0.1.16 的 25 个 expected failures 不迁成现代通过证据。用现代 SDK 进程外和 loopback 正向/负向矩阵替代，再移除 runner、工具依赖与仅服务旧版的 active baseline。
- 保持现有 required check 名称和分支保护；修改测试内容与 artifact，不能跳过失败、放宽阈值或依赖管理员绕过。
- coverage 下限继续为 statements 94%、branches 89%、functions 94%、lines 95%。测试数量减少必须能对应已移除的双时代重复和旧工具链，并说明现代替代覆盖；数量与覆盖率都不能替代正确性。

## 验证命令与成功标准

沿用现有命令名，实施时将其内部切到现代路径：

```powershell
npm run check:line-endings
npm run typecheck
npm run test:coverage
npm run smoke
npm run contracts:check
npm run contracts:inspector:stdio
npm run contracts:inspector:http
npm run eval:ci
npm.cmd run release:prepare -- --output-name v2-modern-review
```

验收必须包括：

1. 现代客户端可在 stdio、真实 HTTP 和实际安装 tarball 上完成 discovery、13 工具/5 资源发现、资源读取和默认预览；两个 CLI binary 均可启动。
2. 旧握手、错误/缺失版本、metadata/header 冲突都不会进入工具或产生 GitHub 写入；现代请求不要求先 initialize，也不要求先 discover。
3. `resultType`、逐请求版本/能力、存在时的客户端身份、服务端 metadata，以及 discover/list/read 等规定结果的 `ttlMs`/`cacheScope` 通过原始 wire 断言，不能只观察可能补默认值的 SDK 返回对象。补充省略可选 `clientInfo` 仍合法的正例；自报的 client/server identity 不作为鉴权。旧成功 fixture 不再驱动默认工具/evaluation 路径。
4. 预取消、运行中取消、factory 永不释放、同 tick handoff、迟到实例和 shutdown 均有现代回归；错误原文与凭据不回显。
5. 实际 tarball 用固定现代客户端黑盒验证，PR 与合并后的 main 在 Node 22/24、Windows、契约评估和 Gitleaks 上全绿。

## 发布与回退

- 版本定为 2.0.0：移除受支持协议是破坏性变更，不能放进兼容性 minor/patch。
- 同步 package、lockfile root、`src/version.ts`、`server.json` 及 Registry package version。审查 reusable PR workflow 的默认精确包版本。
- 更新客户端配方前核对真实支持能力，至少记录一个实际目标客户端的现代 discovery/只读调用；SDK/Inspector 成功不等同所有客户端兼容。
- 发布前备齐精确候选的 tarball、SBOM、digest、审查记录和远端门禁；Release 继续触发既有 OIDC 发布，不手工绕过元数据或 ancestry 检查。
- 发布后分别核验 npm 精确 2.0.0、Registry 身份/版本/transport、tag 与 source commit、安装包两个入口和现代 runtime discovery。分发失败如实报告，不覆盖已发布版本。
- 需要旧协议的用户固定已发布 1.11.0 并重启客户端连接；2.0 不增加兼容开关。失败修复使用新版本或普通 revert PR，不强推、不篡改旧制品。

上述范围已实施并正式发布；实际检查、客户端验证范围和分发来源以[2.0.0 发布记录](../../releases/v2.0.0.md)为准。
