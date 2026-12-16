# 01 · 领域模型、核心数据结构与接口契约

> **文档目标**：锁定全系统的单一事实来源（Single Source of Truth）。所有前后端代码、控制面、Runner 与数据库迁移均必须严格遵守本文档定义的枚举、Schema 与接口契约。

---

## 1. 核心枚举规范（全局唯一定义）

所有枚举沉淀在 `packages/shared/src/enums.ts` 中，控制面、Runner、前端共享引用。

### 1.1 标准化研发能力原语（`Capability`）

```ts
export const CAPABILITIES = [
  "repo:read",           // 读取 L1/L2 普通代码目录
  "repo:read_sensitive", // 读取 L3/L4 核心或机密代码目录
  "repo:write_non_core", // 在隔离分支修改 L1/L2 目录
  "repo:write_core",     // 在隔离分支修改 L3/L4 目录
  "git:create_pr",       // 由宿主 Runner 推送特性分支并创建 PR/MR
  "data:query_masked",   // 通过数据代理查询只读库，敏感列自动脱敏
  "data:query_raw",      // 通过数据代理查看明文敏感列
  "log:read",            // 通过日志代理查询受控应用日志
  "ci:run_test",         // 在沙箱内执行单元测试/静态检查
  "deploy:test",         // 触发测试/预发环境部署流水线
  "deploy:prod",         // 触发生产环境发布（需二次人工确认）
] as const;

export type Capability = (typeof CAPABILITIES)[number];
```

### 1.2 资产敏感度分级（`AssetSensitivity`）

```ts
export type AssetSensitivity =
  | "L1_PUBLIC"        // 公共组件、文档、示例配置
  | "L2_INTERNAL"      // 普通业务模块、一般业务表
  | "L3_CORE"          // 核心交易、支付、计价、鉴权、数据库迁移脚本
  | "L4_CONFIDENTIAL"; // 密钥配置、风控核心算法、含 PII/财务明文的敏感表
```

### 1.3 前置审查判定与风险等级

```ts
export type AuditDecisionType =
  | "ALLOW"           // 权限内，直接放行执行
  | "PARTIAL_ALLOW"   // 混合指令：合法部分收紧范围放行，越权部分同时生成协作提案
  | "ESCALATE_COLLAB" // 合理业务诉求但超出权限：不进入执行层，生成协作提案推荐 Owner
  | "BLOCK_MALICIOUS";// 恶意套取、Prompt 注入或反复试探红线：直接阻断并触发安全预警

export type RiskLevel = "LOW" | "MEDIUM" | "HIGH" | "CRITICAL";
```

### 1.4 任务生命周期状态机（`TaskStatus`）

```ts
export type TaskStatus =
  | "CREATED"          // 任务已创建
  | "AUDITING"         // 前置意图审查中
  | "BLOCKED"          // 判定恶意，已阻断（终态）
  | "ESCALATED"        // 判定合理越权，已转协作提案，未执行（终态）
  | "QUEUED"           // 审查通过，已编译 PermissionManifest，等待 Runner 领取
  | "DISPATCHED"       // 已下发给指定 Runner 节点
  | "RUNNING"          // 沙箱执行中
  | "POST_CHECKING"    // 沙箱退出，宿主机与控制面正在执行事后确定性门禁
  | "PENDING_APPROVAL" // 事后门禁命中红线，产物已挂起等待 Owner 审批
  | "COMPLETED"        // 门禁通过（或审批放行），最终产物已交付（终态）
  | "FAILED"           // 系统异常、超时或执行错误（终态）
  | "CANCELLED";       // 用户或管理员主动取消（终态）
```

合法状态迁移约束（控制面状态机强制校验，非法跃迁直接抛错）：
- `CREATED` → `AUDITING` | `CANCELLED`
- `AUDITING` → `BLOCKED` | `ESCALATED` | `QUEUED` | `FAILED`
- `QUEUED` → `DISPATCHED` | `CANCELLED` | `FAILED`
- `DISPATCHED` → `RUNNING` | `QUEUED`（Runner 失联重调度）| `FAILED` | `CANCELLED`
- `RUNNING` → `POST_CHECKING` | `FAILED` | `CANCELLED`
- `POST_CHECKING` → `COMPLETED` | `PENDING_APPROVAL` | `FAILED`
- `PENDING_APPROVAL` → `COMPLETED`（审批通过并完成推送）| `CANCELLED`（审批驳回）

### 1.5 协作提案与审批状态

```ts
export type ProposalType =
  | "PRE_CHECK_ESCALATION" // 前置审查越权转协作
  | "POST_GATE_VIOLATION"  // 事后门禁拦截高危 Diff / 敏感输出转审批
  | "DEPLOY_APPROVAL";     // 高危发布二次确认

export type ProposalStatus =
  | "OPEN"     // 待 Owner 处理
  | "APPROVED" // Owner 已批准
  | "REJECTED" // Owner 已驳回
  | "EXECUTED" // 已自动或人工落地完成
  | "CLOSED";  // 发起人撤回或已过期
```

---

## 2. PostgreSQL 核心表结构设计

所有表统一使用 `UUID`（推荐 UUIDv7 按时间有序）作为主键，时间戳统一使用 `TIMESTAMPTZ`（UTC）。

### 2.1 `users`（员工与组织画像表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 用户唯一 ID |
| `external_id` | `VARCHAR(128)` | UNIQUE, NULLABLE | 对接飞书/钉钉/LDAP/SSO 的外部工号或 OpenID |
| `email` | `VARCHAR(255)` | UNIQUE, NOT NULL | 企业邮箱 |
| `display_name` | `VARCHAR(128)` | NOT NULL | 姓名 |
| `department` | `VARCHAR(128)` | NOT NULL | 部门（如“订单研发部”） |
| `job_title` | `VARCHAR(128)` | NOT NULL | 岗位（如“前端工程师”、“测试工程师”） |
| `job_level` | `VARCHAR(32)` | NOT NULL | 职级（如 `P5`、`P7`、`Intern`、`Vendor`） |
| `hired_at` | `DATE` | NOT NULL | 入职日期（用于实时计算司龄） |
| `is_system_admin` | `BOOLEAN` | DEFAULT FALSE | 是否平台超级管理员 |
| `status` | `VARCHAR(16)` | DEFAULT `'ACTIVE'` | `ACTIVE` / `DISABLED` |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | 创建时间 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | 更新时间 |

### 2.2 `projects`（接入的研发项目表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 项目 ID |
| `code` | `VARCHAR(64)` | UNIQUE, NOT NULL | 项目短标识（如 `order-center`） |
| `name` | `VARCHAR(128)` | NOT NULL | 项目名称 |
| `description` | `TEXT` | DEFAULT `''` | 业务简介（供前置审查层理解业务上下文） |
| `git_repo_url` | `TEXT` | NOT NULL | Git 仓库地址 |
| `git_provider` | `VARCHAR(32)` | NOT NULL | `gitlab` / `github` / `gitea` |
| `default_branch` | `VARCHAR(64)` | DEFAULT `'main'` | 默认主干分支 |
| `git_credential_ref` | `VARCHAR(255)` | NOT NULL | 凭据管理引用 ID（实际 Token 加密存储，绝不明文落业务表） |
| `default_engine` | `VARCHAR(32)` | DEFAULT `'claude-code'` | 默认调度引擎（`claude-code` / `codex` / `opencode`） |
| `datasource_config` | `JSONB` | DEFAULT `'{}'` | 关联的只读库/日志源引用配置（不含明文密码） |
| `last_asset_scan_at` | `TIMESTAMPTZ` | NULLABLE | 最近一次资产自动扫描时间 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | 创建时间 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | 更新时间 |

### 2.3 `role_bindings`（项目级 RBAC 权限绑定表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 记录 ID |
| `user_id` | `UUID` | FK → `users.id`, NOT NULL | 员工 ID |
| `project_id` | `UUID` | FK → `projects.id`, NOT NULL | 项目 ID |
| `role_name` | `VARCHAR(64)` | NOT NULL | 角色名（如 `project_owner` / `senior_dev` / `junior_dev` / `qa` / `readonly`） |
| `capabilities` | `TEXT[]` | NOT NULL | 拥有的 `Capability` 能力原语数组 |
| `custom_writable_globs` | `TEXT[]` | DEFAULT `'{}'` | 可选：进一步限定该成员可写路径白名单 |
| `source` | `VARCHAR(32)` | DEFAULT `'MANUAL'` | `MANUAL` / `EXTERNAL_RBAC_SYNC` |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | 更新时间 |

- **唯一索引**：`UNIQUE(user_id, project_id)`。

### 2.4 `asset_rules`（代码路径与数据表资产分级表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 规则 ID |
| `project_id` | `UUID` | FK → `projects.id`, NOT NULL | 所属项目 |
| `asset_type` | `VARCHAR(32)` | NOT NULL | `CODE_PATH` / `DB_TABLE` / `DB_COLUMN`（v0.2 预留：`DB_VIEW` / `METRIC_TEMPLATE`） |
| `pattern` | `VARCHAR(512)` | NOT NULL | 路径 Glob（如 `src/payment/**`）或表/列名（如 `orders.buyer_phone`） |
| `module_name` | `VARCHAR(128)` | NOT NULL | 业务模块名称（如“支付与结算核心”） |
| `sensitivity` | `VARCHAR(32)` | NOT NULL | `L1_PUBLIC` / `L2_INTERNAL` / `L3_CORE` / `L4_CONFIDENTIAL` |
| `owner_user_ids` | `UUID[]` | NOT NULL | 模块 Owner 的用户 ID 列表（用于越权转派和门禁审批） |
| `mask_strategy` | `VARCHAR(32)` | NULLABLE | 仅 `DB_COLUMN` 使用：`NONE` / `PARTIAL_PHONE` / `PARTIAL_CARD` / `HASH` / `REDACT` |
| `policy_config` | `JSONB` | DEFAULT `'{}'` | **v0.2 扩展槽**：预留行级过滤（RLS 表达式）、仅聚合限制（`aggregateOnly`）、外部应用开放白名单、语义指标 SQL 模板 |
| `discovery_source` | `VARCHAR(32)` | NOT NULL | `AI_DISCOVERED` / `CODEOWNERS` / `MANUAL` |
| `discovery_reason` | `TEXT` | DEFAULT `''` | AI 归类理由（方便管理员审核） |
| `status` | `VARCHAR(32)` | DEFAULT `'PENDING_CONFIRM'` | `PENDING_CONFIRM` / `ACTIVE` / `ARCHIVED` |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | 更新时间 |

- **索引**：`(project_id, asset_type, status)`。
- **重要安全原则**：处于 `PENDING_CONFIRM` 状态的高危建议（`L3_CORE` / `L4_CONFIDENTIAL`）在管理员确认前是否默认生效由项目配置决定，**推荐默认采用保守策略（Fail-Safe）：AI 标为 L3/L4 的敏感路径在未确认前默认受保护**。

### 2.5 `security_policies`（企业与项目安全策略表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 策略 ID |
| `project_id` | `UUID` | FK → `projects.id`, NULLABLE | `NULL` 表示全公司全局策略，非空表示项目覆盖策略 |
| `policy_type` | `VARCHAR(32)` | NOT NULL | `PROMPT_PRINCIPLE` / `DENIED_COMMAND` / `PII_REGEX` / `ALERT_THRESHOLD` |
| `name` | `VARCHAR(128)` | NOT NULL | 策略名称 |
| `config` | `JSONB` | NOT NULL | 策略内容（如安全原则文案、正则模式、命中动作 `MASK`/`BLOCK`） |
| `enabled` | `BOOLEAN` | DEFAULT TRUE | 是否启用 |
| `updated_at` | `TIMESTAMPTZ` | NOT NULL | 更新时间 |

### 2.6 `runner_nodes`（执行机节点注册表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | Runner 节点 ID |
| `name` | `VARCHAR(128)` | UNIQUE, NOT NULL | 节点名（如 `hk-runner-01`） |
| `region_tag` | `VARCHAR(64)` | NOT NULL | 区域/标签（如 `overseas-hk` / `cn-intranet`） |
| `supported_engines` | `TEXT[]` | NOT NULL | 支持的引擎列表（如 `['claude-code', 'opencode']`） |
| `max_concurrency` | `INT` | DEFAULT 2 | 最大并发沙箱数 |
| `active_tasks` | `INT` | DEFAULT 0 | 当前运行任务数 |
| `status` | `VARCHAR(16)` | NOT NULL | `ONLINE` / `DRAINING` / `OFFLINE` |
| `token_hash` | `VARCHAR(255)` | NOT NULL | 节点认证密钥哈希 |
| `last_heartbeat_at` | `TIMESTAMPTZ` | NOT NULL | 最近心跳时间 |

### 2.7 `tasks`（任务主表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 任务 ID |
| `project_id` | `UUID` | FK → `projects.id`, NOT NULL | 所属项目 |
| `user_id` | `UUID` | FK → `users.id`, NOT NULL | 发起员工 |
| `runner_id` | `UUID` | FK → `runner_nodes.id`, NULLABLE | 承接执行的 Runner 节点 |
| `engine` | `VARCHAR(32)` | NOT NULL | 使用的 Agent 引擎 |
| `user_prompt` | `TEXT` | NOT NULL | 员工原始指令 |
| `attachments` | `JSONB` | DEFAULT `'[]'` | 附带的日志片段、目标分支、上下文锚点 |
| `status` | `VARCHAR(32)` | NOT NULL | `TaskStatus` |
| `permission_manifest` | `JSONB` | NULLABLE | 策略编译器生成的不可变权限清单快照（审计必留） |
| `git_branch` | `VARCHAR(128)` | NULLABLE | 生成的特性分支名 |
| `pr_url` | `TEXT` | NULLABLE | 推送并创建的 PR/MR 链接 |
| `diff_storage_key` | `TEXT` | NULLABLE | 事后提取的 Patch/Diff 存储指针 |
| `result_summary` | `TEXT` | NULLABLE | 最终交付给用户的脱敏总结 |
| `input_tokens` | `INT` | DEFAULT 0 | 累计输入 Token（含审查与执行） |
| `output_tokens` | `INT` | DEFAULT 0 | 累计输出 Token |
| `duration_ms` | `INT` | NULLABLE | 执行总耗时 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | 创建时间 |
| `finished_at` | `TIMESTAMPTZ` | NULLABLE | 结束时间 |

- **索引**：`(project_id, created_at DESC)`、`(user_id, created_at DESC)`、`(status)`。

### 2.8 `audit_decisions`（前置审查与恶意预警表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 审查记录 ID |
| `task_id` | `UUID` | FK → `tasks.id`, UNIQUE, NOT NULL | 关联任务 |
| `decision` | `VARCHAR(32)` | NOT NULL | `AuditDecisionType` |
| `risk_level` | `VARCHAR(16)` | NOT NULL | `RiskLevel` |
| `is_malicious_alert` | `BOOLEAN` | DEFAULT FALSE | 是否触发安全预警箱告警 |
| `alert_acknowledged_by` | `UUID` | FK → `users.id`, NULLABLE | 安全管理员确认人 |
| `context_snapshot` | `JSONB` | NOT NULL | 审查时组装的人员画像与资产摘要快照（可复现） |
| `tightened_constraints` | `JSONB` | DEFAULT `'{}'` | 审查层收紧的额外禁止目录/表 |
| `user_notice` | `TEXT` | NOT NULL | 展示给发起人的温和说明 |
| `audit_reason` | `TEXT` | NOT NULL | 供管理员查看的详细研判依据 |
| `audit_model` | `VARCHAR(64)` | NOT NULL | 执行本次审查的模型标识 |
| `latency_ms` | `INT` | NOT NULL | 审查耗时 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | 创建时间 |

### 2.9 `task_events`（标准化执行轨迹与门禁流水表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `BIGSERIAL` | PK | 自增事件序号（保证严格偏序） |
| `task_id` | `UUID` | FK → `tasks.id`, NOT NULL | 关联任务 |
| `seq` | `INT` | NOT NULL | 任务内单调递增序号 |
| `stage` | `VARCHAR(32)` | NOT NULL | `AUDIT` / `MANIFEST` / `EXECUTION` / `POST_GATE` / `COLLAB` |
| `event_type` | `VARCHAR(64)` | NOT NULL | 标准事件类型（如 `tool_call`、`message`、`gate_violation`） |
| `payload` | `JSONB` | NOT NULL | 事件载荷（已脱敏） |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | 产生时间 |

- **唯一索引**：`UNIQUE(task_id, seq)`。

### 2.10 `collab_proposals`（越权转协作与门禁审批单表）

| 字段名 | 类型 | 约束 | 说明 |
| :--- | :--- | :--- | :--- |
| `id` | `UUID` | PK | 提案/审批单 ID |
| `task_id` | `UUID` | FK → `tasks.id`, NOT NULL | 关联任务 |
| `project_id` | `UUID` | FK → `projects.id`, NOT NULL | 所属项目 |
| `proposal_type` | `VARCHAR(32)` | NOT NULL | `ProposalType` |
| `requester_id` | `UUID` | FK → `users.id`, NOT NULL | 发起人 |
| `assignee_ids` | `UUID[]` | NOT NULL | 自动推荐并指派的模块 Owner 列表 |
| `title` | `VARCHAR(255)` | NOT NULL | 结构化提案标题 |
| `body_markdown` | `TEXT` | NOT NULL | AI 生成的需求草案 / 变更方案 / 越权详情 |
| `violated_rules` | `JSONB` | DEFAULT `'[]'` | 触发拦截的具体路径、敏感表或门禁规则 |
| `patch_ref` | `TEXT` | NULLABLE | 若为事后门禁挂起，指向已暂存的 Git Patch |
| `status` | `VARCHAR(32)` | DEFAULT `'OPEN'` | `ProposalStatus` |
| `reviewer_id` | `UUID` | FK → `users.id`, NULLABLE | 实际审批人 |
| `review_comment` | `TEXT` | NULLABLE | 审批意见 |
| `created_at` | `TIMESTAMPTZ` | NOT NULL | 创建时间 |
| `resolved_at` | `TIMESTAMPTZ` | NULLABLE | 办结时间 |

---

## 3. 核心契约 Schema（`packages/shared`）

### 3.1 `PermissionManifest`（策略编译器唯一输出契约）

该对象在控制面编译完成后，使用控制面私钥进行 **HMAC-SHA256 签名**，Runner 验签通过后方可执行，防止传输篡改。

```ts
export interface PermissionManifest {
  version: "1.0";
  taskId: string;
  issuedAt: number;
  expiresAt: number;
  actor: {
    userId: string;
    displayName: string;
    department: string;
    jobTitle: string;
    jobLevel: string;
    tenureDays: number;
    capabilities: Capability[];
  };
  project: {
    projectId: string;
    code: string;
    engine: "claude-code" | "codex" | "opencode";
  };
  git: {
    repoUrl: string;
    baseBranch: string;
    workspaceMode: "readonly" | "write_isolated";
    targetBranch: string | null;       // 仅 write_isolated 模式非空：codify/task-<shortId>
    allowPush: boolean;
    allowCreatePr: boolean;
    readableDeniedGlobs: string[];     // 无 repo:read_sensitive 时，克隆后在进沙箱前物理剔除或屏蔽
    writableGlobs: string[];           // 允许修改的路径白名单
    deniedWriteGlobs: string[];        // 绝对禁止修改的路径黑名单（优先级高于 writableGlobs）
  };
  sandbox: {
    allowShell: boolean;
    blockedCommands: string[];         // 默认禁用 curl/wget/ssh/scp/nc/git push 等
    networkMode: "egress_proxy_only";
    cpuLimit: number;                  // 默认 2 core
    memoryLimitMb: number;             // 默认 4096 MB
    timeoutSec: number;                // 默认 900s
    maxOutputTokens: number;           // 预算熔断上限
  };
  dataGateway: {
    enabled: boolean;
    mcpEndpointUrl: string;            // 控制面受控代理地址
    scopedJwt: string;                 // 仅绑定本 taskId + userId 的短时效 JWT
    allowedTables: string[];           // 允许查询的表白名单
    columnMasks: Record<string, "PARTIAL_PHONE" | "PARTIAL_CARD" | "HASH" | "REDACT">;
    maxRows: number;                   // 默认 100
  };
  postGate: {
    enforcePathPolicy: boolean;        // 必须为 true
    scanPiiAndSecrets: boolean;        // 必须为 true
    escalateOnViolation: boolean;      // 越界时挂起转审批而非静默丢弃
  };
  executionPromptAppend: string;       // 由执行层 Harness 编译好的注入文本
  signature: string;                   // HMAC-SHA256 签名
}
```

### 3.2 统一流式事件协议（`NormalizedTaskEvent`）

前端 SSE、数据库 `task_events` 与 Runner 回传全部统一为同一结构：

```ts
export type NormalizedTaskEvent =
  | { stage: "AUDIT"; eventType: "audit_started"; payload: {} }
  | {
      stage: "AUDIT";
      eventType: "audit_completed";
      payload: {
        decision: AuditDecisionType;
        riskLevel: RiskLevel;
        userNotice: string;
        proposalId?: string;
      };
    }
  | {
      stage: "MANIFEST";
      eventType: "manifest_compiled";
      payload: {
        workspaceMode: "readonly" | "write_isolated";
        writableGlobs: string[];
        deniedWriteGlobs: string[];
        dataGatewayEnabled: boolean;
        engine: string;
      };
    }
  | { stage: "EXECUTION"; eventType: "phase"; payload: { phase: "preparing" | "thinking" | "working" | "verifying" } }
  | { stage: "EXECUTION"; eventType: "message"; payload: { delta: string } }
  | { stage: "EXECUTION"; eventType: "tool_call"; payload: { tool: string; target?: string; summary: string } }
  | { stage: "EXECUTION"; eventType: "tool_result"; payload: { tool: string; ok: boolean; summary: string } }
  | { stage: "EXECUTION"; eventType: "usage"; payload: { inputTokens: number; outputTokens: number } }
  | {
      stage: "POST_GATE";
      eventType: "post_gate_completed";
      payload: {
        passed: boolean;
        changedFiles: string[];
        violations: Array<{ type: "DENIED_PATH" | "OUT_OF_WRITABLE" | "PII_LEAK" | "SECRET_LEAK"; detail: string }>;
        proposalId?: string;
      };
    }
  | {
      stage: "COLLAB";
      eventType: "task_terminal";
      payload: {
        status: "COMPLETED" | "BLOCKED" | "ESCALATED" | "PENDING_APPROVAL" | "FAILED" | "CANCELLED";
        prUrl?: string;
        summary?: string;
        error?: string;
      };
    };
```

### 3.3 数据代理调用主体抽象（`GatewayPrincipal` · v0.2 生态接入预留）

为了使 Data Gateway 既服务于 v0.1 内部沙箱，又能在 v0.2 零重构对外赋能 Dify / BI / IM 机器人，代理层的鉴权输入统一抽象为 `GatewayPrincipal`，而非硬编码绑定 `taskId`：

```ts
export interface GatewayPrincipal {
  source: "codify_runner" | "external_app";
  userId: string;           // 永远绑定到真实终端员工，权限严格继承该员工的 RBAC
  projectId: string;
  taskId?: string;          // 仅 source === "codify_runner" 时存在
  externalAppId?: string;   // v0.2：如注册的 Dify 应用 ID / BI 集成 ID
  manifestHash?: string;    // codify_runner 模式下绑定本次任务的 PermissionManifest 哈希
}
```

> **v0.2 扩展预留表（暂不建表，仅约定边界）**：后续开放外部集成时，仅需新增一张 `external_apps` 表（维护外部应用密钥、允许调用的项目/数据源范围、身份透传验签方式）与一份独立的数据查询审计日志关联，即可把整套 SQL AST 校验、行/列脱敏与越权转审能力直接暴露给 Dify 等下游生态。

---

## 4. 控制面核心 REST / SSE API 契约

### 4.1 研发工作台接口（User Workbench）
- `GET /api/v1/me`：返回当前用户画像及有权限的项目清单（含本项目有效 `capabilities` 摘要，驱动顶部“权限透视条”）。
- `POST /api/v1/projects/:projectId/tasks`：提交新任务（入参：`userPrompt`, `attachments?`, `targetBranch?`），立即返回 `taskId`，异步进入审查与调度。
- `GET /api/v1/tasks/:taskId`：获取任务详情、审查结论、Manifest 摘要、Diff 与关联提案。
- `GET /api/v1/tasks/:taskId/events`：**SSE 实时流**，支持 `Last-Event-ID`（基于 `seq`）断线重连补齐历史事件。
- `POST /api/v1/tasks/:taskId/cancel`：取消排队中或执行中的任务。
- `GET /api/v1/proposals`：查询“我发起的”与“指派给我审批的”协作提案与门禁审批单。
- `PATCH /api/v1/proposals/:proposalId`：发起人微调提案标题/描述并确认指派 Owner。
- `POST /api/v1/proposals/:proposalId/review`：Owner 审批（`action: "APPROVE" | "REJECT"`, `comment`）。若为 `POST_GATE_VIOLATION` 且审批通过，触发宿主 Runner 将暂存 Patch 推送到特性分支并创建 PR。

### 4.2 管理后台接口（Admin Console）
- `POST /api/v1/admin/projects` / `PATCH /api/v1/admin/projects/:id`：项目接入与配置。
- `POST /api/v1/admin/projects/:id/asset-scan`：触发 Git 仓库与数据库 Schema 的 AI 自动资产摸底。
- `GET /api/v1/admin/projects/:id/asset-rules` & `POST /api/v1/admin/asset-rules/batch-confirm`：审核、微调并确认资产敏感度与 Owner。
- `PUT /api/v1/admin/projects/:id/role-bindings`：配置或同步成员项目 RBAC 能力原语。
- `GET/PUT /api/v1/admin/security-policies`：维护全局与项目级安全原则、敏感正则库、红线策略。
- `GET /api/v1/admin/alerts` & `POST /api/v1/admin/alerts/:decisionId/ack`：查看并处置恶意越权预警。
- `GET /api/v1/admin/runners`：查看执行机节点在线状态、负载与支持引擎。
- `GET /api/v1/admin/audit/tasks` & `GET /api/v1/admin/metrics/overview`：全链路审计检索与可开关的基础效能看板。

### 4.3 受控数据代理接口（内部沙箱 & v0.2 外部生态统一入口）
- `POST /mcp/data-gateway`（携带 `Authorization: Bearer <scopedJwt>`）：
  - **v0.1 暴露标准 MCP 工具**：`list_allowed_tables`、`describe_table`、`execute_readonly_sql`、`query_app_logs`。
  - **v0.2 预留扩展**：支持外部应用（如 Dify）通过 `App Token + End-User SSO Token` 解析为 `GatewayPrincipal(source: "external_app")`，并扩展 `query_metric_view`（受控语义指标查询），统一复用同一套硬校验、脱敏与审计管道。
  - 详见 [02-HARNESS-AND-SECURITY.md](./02-HARNESS-AND-SECURITY.md) 第 5 节的硬校验规则。
