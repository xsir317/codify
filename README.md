# Codify

> 企业级 AI Agent 权限治理、调度与协同平台（0 → 1 独立构建）

Codify 旨在解决企业将 Claude Code、Codex、OpenCode 等高权限通用 Agent 开放给团队时的核心安全治理难题（“糊涂代理人问题”）：通过**前置上下文意图审查 + RBAC 权限严格继承与沙箱硬隔离 + 事后确定性门禁**三道防线，确保没有权限的员工指挥 AI“想越权也做不到”，同时将合理的越权诉求自动转化为面向模块 Owner 的跨部门协作审批流。

## 文档导航

完整的产品定义、总体技术方案、各模块开发规格与验收标准位于 [`docs/`](./docs/README.md)：

- [文档总览](./docs/README.md)
- [MVP 产品文档（PRD）](./docs/MVP-PRD.md)
- [总体技术草案（v0.1 · 研发团队聚焦版）](./docs/TECH-DESIGN-v0.1.md)
- [01 · 领域模型、核心数据结构与接口契约](./docs/specs/01-DOMAIN-AND-DATA-MODEL.md)
- [02 · 双层 Harness、策略编译与硬权限兜底规格](./docs/specs/02-HARNESS-AND-SECURITY.md)
- [03 · 执行面（Runner）、沙箱隔离与 Agent Adapter 规格](./docs/specs/03-ADAPTER-AND-RUNNER.md)
- [04 · 交互流程、页面规格与资产冷启动设计](./docs/specs/04-UI-AND-WORKFLOWS.md)
- [05 · 验收标准（DoD）与安全红队测试矩阵](./docs/specs/05-ACCEPTANCE-CRITERIA.md)

## 当前状态

- [x] 产品愿景、总体架构、详细开发规格与安全验收矩阵定稿
- [ ] M1：Monorepo 骨架 + 控制面/Runner WSS 长连接 + Docker 沙箱与首个 Agent Adapter
- [ ] M2：RBAC 策略编译器 + 双层 Harness + 事后确定性门禁
- [ ] M3：受控 SQL 数据代理网关 + Git/DB 资产自动摸底
- [ ] M4：越权转协作与审批流 + 多引擎适配 + 审计回放与效能看板
