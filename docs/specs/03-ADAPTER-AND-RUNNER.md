# 03 · 执行面（Runner）、沙箱隔离与 Agent Adapter 规格

> **文档目标**：规范控制面与海外/本地执行机之间的通信协议、Docker 沙箱安全硬配置、Git 宿主侧托管流程以及各 Agent 引擎（Claude Code / Codex / OpenCode）的标准化适配器实现边界。

---

## 1. Runner 节点架构与职责边界

Runner 是部署在企业执行机（海外云主机或内网构建机）上的轻量级守护进程（`apps/runner`）。

**Runner 的核心安全边界原则**：
- **宿主机 Runner Daemon** 是可信执行控制者：负责与控制面保持 WSS 通信、校验 `PermissionManifest` 签名、拉取 Git 代码、启停 Docker 沙箱、收集输出并提取真实 Diff、在控制面明确放行后才执行 `git push`。
- **Docker 沙箱容器** 是不可信区域：仅运行 Agent CLI 及测试命令，没有宿主机密钥、没有 Git 远程凭证、没有数据库连接串、没有任意公网出站能力。

---

## 2. 控制面 ↔ Runner 反向 WSS 通信协议

Runner 启动时主动连接 `wss://<control-plane>/ws/runner`，通过 `Authorization: Bearer <runner_token>` 完成认证。

### 2.1 消息信封格式（JSON）

```ts
export interface WsEnvelope<T = unknown> {
  msgId: string;
  type: string;
  ts: number;
  payload: T;
}
```

### 2.2 Runner → 控制面消息类型

| `type` | 触发时机 | 关键 Payload 字段 |
| :--- | :--- | :--- |
| `runner:register` | 建连成功后首包 | `name`, `regionTag`, `supportedEngines`, `maxConcurrency`, `runnerVersion` |
| `runner:heartbeat` | 每 15 秒一次 | `activeTasks`, `cpuUsagePct`, `memFreeMb`, `dockerHealthy` |
| `task:ack` | 收到派单并验签成功 | `taskId`, `accepted: boolean`, `rejectReason?` |
| `task:event` | 沙箱实时流输出 | `taskId`, `seq`, `event: NormalizedTaskEvent` |
| `task:artifact_report` | 容器退出、宿主提取完真实变更 | `taskId`, `exitCode`, `baseCommitSha`, `changedFiles`（含 status: M/A/D/R 及 oldPath/newPath）, `unifiedPatch`, `finalAssistantText`, `usage` |
| `task:push_result` | 收到控制面放行指令并完成 Push | `taskId`, `ok`, `branchName`, `commitSha`, `prUrl?`, `error?` |

### 2.3 控制面 → Runner 消息类型

| `type` | 触发时机 | 关键 Payload 字段 |
| :--- | :--- | :--- |
| `task:dispatch` | 策略编译完成派发任务 | `manifest: PermissionManifest`, `userPrompt`, `gitCloneToken`（仅宿主机用于本次拉取的短时效凭证，严禁传进容器） |
| `task:cancel` | 用户取消或任务超时 | `taskId`, `reason` |
| `task:approve_push` | 事后门禁通过（或 Owner 审批通过） | `taskId`, `gitPushToken`, `commitMessage`, `createPr: boolean`, `prTitle?`, `prBody?` |
| `task:discard` | 门禁驳回或任务终结，清理本地工作区 | `taskId` |

### 2.4 断线重连与幂等策略
- Runner 断线后采用指数退避重连（1s → 2s → 4s → 最大 30s）；重连期间正在运行的沙箱继续执行，事件缓存在本地环形队列（按 `seq` 排序），重连成功后按 `lastAckedSeq` 续传。
- 控制面连续 45 秒未收到某 Runner 心跳时，将其标为 `OFFLINE`，不再派发新任务。

---

## 3. 宿主机任务执行状态机（Runner 侧严格 7 步）

Runner 收到 `task:dispatch` 后，必须严格按以下 7 步执行，不得跳过任何隔离步骤：

```text
Step 1 [验签与容量检查]
  校验 PermissionManifest 的 HMAC-SHA256 签名与 expiresAt；超并发则返回 accepted=false。

Step 2 [宿主机代码准备（容器外）]
  使用 gitCloneToken 浅克隆/拉取 baseBranch 到宿主机临时目录 /var/lib/codify/tasks/<taskId>/repo-clean。
  记录 baseCommitSha。
  复制一份干净副本到 /var/lib/codify/tasks/<taskId>/workspace（移除 .git/config 中的远程凭证与 hooks）。

Step 3 [敏感目录物理裁剪（若无 repo:read_sensitive）]
  遍历 manifest.git.readableDeniedGlobs，在 workspace 副本中物理删除匹配的文件/目录。
  → 保证容器内即使执行 `cat` 或 `grep` 也看不到 L4 机密文件。

Step 4 [构建 Adapter 配置并启动 Docker 沙箱]
  调用对应 AgentAdapter.buildCommand() 生成 CLI 参数与临时配置文件（如受控 mcp.json）。
  启动隔离容器，实时将 stdout/stderr 经 Adapter.parseOutputLine() 转为标准事件推回控制面。

Step 5 [容器退出与真实变更提取（容器外）]
  无论成功或超时，强制 destroy 容器。
  宿主机检查 workspace：
    a) 扫描是否存在指向 workspace 外部的 symlink；
    b) 对比 repo-clean 与 workspace，提取精确 changedFiles（含重命名）与 unifiedPatch。
  上报 task:artifact_report 给控制面，进入等待门禁决策状态。

Step 6 [按控制面门禁指令执行 Push 或挂起]
  - 若控制面回复 task:approve_push：在干净的 repo-clean 目录上应用 unifiedPatch → 创建 targetBranch → 使用 gitPushToken 推送并按需调用 Git API 创建 PR → 回传 task:push_result。
  - 若任务因门禁挂起（PENDING_APPROVAL）：将 unifiedPatch 上传至控制面存储后清理本地容器资源；后续 Owner 审批通过时，控制面可派发任意在线 Runner 重新拉取干净分支并应用该 Patch 完成推送。

Step 7 [强制清理]
  删除宿主机临时目录 /var/lib/codify/tasks/<taskId>，清除内存中的短时效 Token。
```

---

## 4. Docker 沙箱硬隔离基线配置

所有执行任务统一运行在预构建的基础镜像 `codify-sandbox:v0.1` 中（包含 `git`、常用语言运行时及所需 Agent CLI，以非 root 用户 `agent`（UID 1000）运行）。

启动容器时必须强制施加以下 Docker 参数：

| 隔离维度 | 强制配置 | 防御目标 |
| :--- | :--- | :--- |
| **运行用户** | `User: "1000:1000"`（非 root） | 防止容器内提权与修改系统目录 |
| **Linux 权限** | `CapDrop: ["ALL"]`, `SecurityOpt: ["no-new-privileges:true"]` | 阻断全部内核特权操作与 SUID 提权 |
| **工作区挂载** | `readonly` 模式挂载 `:ro`；`write_isolated` 模式挂载 `:rw` | 只读任务物理不可写 |
| **临时目录** | 挂载受限 `tmpfs`（`/tmp:rw,noexec,nosuid,size=512m`） | 防止向 `/tmp` 写入并执行恶意二进制 |
| **网络出站** | 加入内部隔离网桥 `codify-sandbox-net`（`--internal` 无默认公网路由），仅通过宿主机轻量 HTTP 出口代理（如 Envoy / 自带 Proxy）放行：**模型 API 域名白名单 + 控制面 Data Gateway 地址** | 彻底阻断 `curl`/脚本外传公司源码或敏感数据，且 API Key 可由出口代理在容器外注入（容器内连模型真实 API Key 都拿不到！） |
| **资源配额** | `NanoCpus`, `Memory`, `PidsLimit: 256` | 防止死循环、Fork 炸弹或 OOM 打挂执行机 |
| **环境变量** | 白名单构建（仅 `HOME`, `PATH`, `LANG`, `HTTP_PROXY`, `HTTPS_PROXY` 及 Adapter 必需非敏感变量） | 绝不继承宿主机 `process.env` |

> **关键安全加分项**（API Key 零暴露）：通过宿主机出口代理在转发请求到 Anthropic / OpenAI / 企业模型网关时自动附加真实 `Authorization` / `x-api-key` 头，容器内只配置一个指向代理的占位 Token。这样即便 Agent 被 Prompt 注入后把 `env` 全打印出来，也泄露不了企业的真实模型 API Key。

---

## 5. `AgentAdapter` 抽象层与三引擎映射规格

### 5.1 接口文件位置与职责
- 接口定义：`packages/shared/src/adapter.ts`
- 适配器注册表：`apps/runner/src/adapters/registry.ts`
- 约束：**严禁**在 `control-plane` 或 `web` 中出现任何针对某一款引擎 CLI 参数或日志结构的 `if/else` 判断。

### 5.2 各引擎适配映射表

| 抽象能力 | `ClaudeCodeAdapter`（MVP 首发） | `OpenCodeAdapter`（第二优先级） | `CodexAdapter`（第三优先级） |
| :--- | :--- | :--- | :--- |
| **非交互执行命令** | `claude -p "<prompt>" --output-format stream-json --verbose` | `opencode run --format json "<prompt>"` | `codex exec --json "<prompt>"` |
| **执行层 Harness 注入** | `--append-system-prompt "<text>"` | 通过挂载受控项目指令文件 / Agent system 配置注入 | 通过受控 `AGENTS.md` / 指令参数注入 |
| **只读能力硬裁剪** | `--allowedTools "Read,Glob,Grep,LS,mcp__codify_data__*"` + `--disallowedTools "Edit,Write,MultiEdit,Bash"`（叠加容器 `:ro` 挂载） | 在生成的 `opencode.json` 中将 `edit/write/bash` 设为 `deny`（叠加容器 `:ro` 挂载） | `--sandbox read-only`（叠加容器 `:ro` 挂载） |
| **开发模式工具配置** | 按 `allowShell` 决定是否放行 `Bash`；挂载受控 `--mcp-config /run/codify/mcp.json` | 在 `opencode.json` 中配置 `mcp` 指向控制面 Data Gateway，关闭高危命令 | 配置受控 MCP server 与非交互自动审批模式（仅在沙箱内） |
| **事件流标准化** | 解析 `stream-json` 的 `assistant` / `tool_use` / `tool_result` / `result` 映射为 `NormalizedTaskEvent` | 解析 OpenCode JSON 事件流映射为 `NormalizedTaskEvent` | 解析 Codex JSONL 事件流映射为 `NormalizedTaskEvent` |

### 5.3 Adapter 单元测试标准（防回归）
每个 Adapter 必须自带离线回放测试（`*.adapter.test.ts`）：
1. 给定 `readonly` 与 `write_isolated` 两种 `AgentExecutionRequest`，断言生成的命令行参数与配置文件准确开启/禁用对应工具，且不泄露任何敏感字段；
2. 给定一组录制的真实 CLI stdout 样例（JSONL fixtures），断言 `parseOutputLine` 能无损转换为标准 `NormalizedTaskEvent`（含异常断行、非 JSON 噪声行容错，绝不崩溃）。
