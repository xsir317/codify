# Codify

**企业研发 Agent 治理平台 · v0.1 开发中**

Codify 让企业按项目授权员工使用不同的工作 Agent。员工可以远程修改、验证和审阅代码，无需人人持有完整仓库。**一旦独立评审发现重大技术风险，Codify 暂停相关自动化操作，通知有权的人手动裁决。**

开发进展见 [v0.1 开发 Backlog](docs/BACKLOG.md)。按可复现的样本验证流程，工作 Agent 与外部服务可使用模拟实现。真实引擎的效果另行验证。

## 本机演示

使用 Docker Compose 的 Linux 容器模式。`docker compose up -d --build --wait` 启动 PostgreSQL、Fastify、Runner 和隔离工作容器。`http://127.0.0.1:4317/health` 返回 `runner: true` 后可接单。`docker compose down` 停止服务并保留演示数据。端口可通过 `CODIFY_PORT` 调整。

只使用合成样本和本地演示身份。签名、数据库、Git、WSS、目录权限和容器实际运行，模拟 OpenCode 只识别登记的示例任务。控制面在本机生成签名密钥、节点令牌和自签名证书，工作容器不接收这些材料，也不挂载 Docker 控制接口。演示身份可自由切换，数据库使用演示配置，只适合本机验证，切勿接入真实仓库或对外开放。

## 本地开发

准备 Node.js 22.14+、pnpm 11.1.3 和 Git。仓库根目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm check
```

`pnpm check` 执行 TypeScript 检查和单元测试。测试在临时目录中创建、核对并清理合成仓库，不使用当前检出的 Git 历史或远端。测试数据与对照答案见 [样本生成器](packages/sample/src/fixture.ts)。

启动 Docker 后，`pnpm test:docker` 可运行独立的容器测试。默认使用带 Node 24 和 Git 的 `mcr.microsoft.com/playwright:v1.64.1-noble`，可用 `CODIFY_TEST_IMAGE` 指定等价镜像。隔离排障测试只读挂载临时样本和模拟适配器，禁用网络。它从 Git 查到 `99707ba` 在 `activity/stock.mjs` 第 3 行引入每秒轮询，宿主再核对提交、行号和间隔。该结果未验证真实 OpenCode 的推理能力。

集成测试用独立的 Compose 项目，避免与演示环境共用任务和工作区。

```sh
docker compose -p codify-test --profile test run --rm --build tests
docker compose -p codify-test --profile test down
```

默认镜像基于 `node:24-bookworm-slim`。如本机已缓存带 Git 和 OpenSSL 的 `mcr.microsoft.com/playwright:v1.64.1-noble`，可将 `CODIFY_NODE_IMAGE` 设为该镜像。两种配置都按同一份锁文件安装依赖。

## 一次活动页改动

产品和设计借助工作 Agent 修改活动页的 HTML，后端提供接口，测试部门整体验收。活动原本只对少数国家开放。现在有人要改代码，向全球用户开放，每位访客每秒刷新一次库存。

1. **先看授权。** 假设这次发起人获准修改开放地区、使用库存接口、提交特性分支 PR。涉及未授权的后端规则时，先说明依赖，可转交给有权的人。
2. **再看实际影响。** 评审 AI 发现新增请求可能拖垮下单共用的库存服务。若缺关键数据，先补证。若已有重大风险依据，Codify 在推送这个版本前停下，向库存服务负责人展示风险和依据。
3. **人来拍板。** 负责人亲自选择批准本次、退回修改或拒绝。退回时，意见交给发起人，由他决定如何修订或放弃，系统不会把评审意见自动下发给 Agent。企业可明确指定少数人处理自己发起的任务，但他们的 Agent 不能代批。批准后仍需核对交付条件。
4. **按约定交付。** 员工可查看获准的改动片段和差异。代码最多交付到特性分支 PR。企业自行合并、测试、灰度和上线，首版无需改造发布系统，也不控制平台外的独立操作。

产品和运营决定玩法与收益目标。Codify 关注技术可行性和风险，不替业务部门判断活动值不值得做。

## 首版边界

- 聚焦参与研发交付的开发、产品、设计、测试和技术负责人。通用全员协作、任意业务数据查询和员工绩效评价放在首版之外。
- M1 先用 OpenCode 验证，后续再比较 Codex 等引擎。客户自行安排可用的上游服务及执行环境，Codify 不代购、转售或代部署这些服务。
- 获准读取整仓和历史时，远程工作区优先提供完整 Git 历史以便排障。受限任务只用授权快照。首版不做跨独立任务的风险匹配。
- 减少源码副本分发和限制非项目用途是远程工作的收益。能看到哪些结果仍取决于授权，平台不能承诺杜绝泄露，也不管理平台外的独立账号。

## 从哪里读起

| 想了解的内容 | 文档 |
| --- | --- |
| 两轮评审的取舍和 M1 实验起点 | [首轮决策](docs/decisions/2026-12-16-v0.1-review-decisions.md) · [第二轮决策](docs/decisions/2026-12-16-v0.1-second-review-decisions.md) |
| 为什么做、给谁用、首版怎么验证 | [MVP 产品文档](docs/MVP-PRD.md) |
| 最初的定位讨论和团队分工 | [产品讨论记录](docs/decisions/2026-12-16-product-positioning.md) |
| 受控执行、人工裁决和交付如何配合 | [技术方案草案](docs/TECH-DESIGN-v0.1.md) |
| 领域契约、权限、执行、交互和验收 | [文档索引](docs/README.md) |
| 仓库协作与提交约定 | [AGENTS.md](AGENTS.md) |
