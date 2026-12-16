# Codify 文档总览

本目录包含 Codify（企业级 AI Agent 权限治理与协同工作台）从产品定义、架构设计到研发指导规范与验收标准的完整文档体系。

在正式进入编码前，所有模块实现均需严格遵循 `docs/specs/` 下的契约与标准，确保研发不跑偏、安全底线不打折。

## 文档索引

产品定位讨论见 [2026-12-16 · 首版聚焦研发 Agent 治理](./decisions/2026-12-16-product-positioning.md)，其中区分了已确认的方向、建议试点场景和待确认事项。

| 文档路径 | 定位 | 核心内容 |
| :--- | :--- | :--- |
| [MVP-PRD.md](./MVP-PRD.md) | 产品愿景与共识 | 背景痛点、市场定位、核心理念（三道防线、越权转协作、资产自动摸底、可插拔效能）、典型场景 |
| [TECH-DESIGN-v0.1.md](./TECH-DESIGN-v0.1.md) | 总体技术草案 | 研发聚焦版总体架构、控制面/执行面解耦、技术栈选型、里程碑划分 |
| [specs/01-DOMAIN-AND-DATA-MODEL.md](./specs/01-DOMAIN-AND-DATA-MODEL.md) | 领域模型与数据契约 | 核心枚举、PostgreSQL 完整表结构、`PermissionManifest` Schema、前后端 API 与事件契约 |
| [specs/02-HARNESS-AND-SECURITY.md](./specs/02-HARNESS-AND-SECURITY.md) | 双层 Harness 与安全规格 | 前置审查 Prompt 与 Fail-Closed 策略、策略编译器交集算法、执行层 Harness、硬隔离规则、SQL 代理与事后门禁 |
| [specs/03-ADAPTER-AND-RUNNER.md](./specs/03-ADAPTER-AND-RUNNER.md) | 执行面与 Adapter 规格 | Runner 状态机、控制面↔Runner WSS 协议、`AgentAdapter` 契约（Claude Code/Codex/OpenCode）、Docker 沙箱与防逃逸规范 |
| [specs/04-UI-AND-WORKFLOWS.md](./specs/04-UI-AND-WORKFLOWS.md) | 交互流程与页面规格 | 研发工作台 UI 规格、管理后台 6 大模块规格、资产冷启动扫描流、越权转协作与审批流 |
| [specs/05-ACCEPTANCE-CRITERIA.md](./specs/05-ACCEPTANCE-CRITERIA.md) | 验收标准与安全红队清单 | M1～M4 可量化验收标准（DoD）、端到端业务验收用例、安全攻防测试矩阵（证明“想越权也做不到”） |

## 阅读与研发顺序

1. **对齐目标**：阅读 `MVP-PRD.md` 与 `TECH-DESIGN-v0.1.md`。
2. **锁定契约**：先实现 `01-DOMAIN-AND-DATA-MODEL.md` 中的共享类型与数据库迁移（`packages/shared`）。
3. **按规格编码**：参照 `02`、`03`、`04` 分模块实现控制面、Runner 与前端。
4. **按标准验收**：每个里程碑必须跑通 `05-ACCEPTANCE-CRITERIA.md` 中对应的全部功能与安全用例，方可视为完成。
