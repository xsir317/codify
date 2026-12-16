# 01 · 领域模型、数据与接口契约

**v0.1 设计草案**。这里统一定义名词、建议枚举和数据约束，便于核对其余规格。后续实现前需确认企业授权源和发布系统接入深度。文中的类型、表与接口尚不存在。

## 1. 谁在决定什么

一项活动页任务可以同时处于“页面 PR 已交付”“资格规则请求待接手”“下一轮放量暂停”。这三个事实分别归属任务、协作请求和发布评审，互不覆盖。

| 对象 | 回答的问题 | 身份与范围 |
| --- | --- | --- |
| `Task` / `Attempt` | 委托了什么，哪个 Agent 在哪次执行中产出了什么 | 任务绑定项目、发起人、基线、约定交付物。每次执行有独立尝试标识 |
| `AccessDecision` / `PermissionManifest` | 能否做，实际委托哪些能力 | 授权决定覆盖请求的各个子目标。只有可执行部分生成清单 |
| `ProjectContextSnapshot` | 评审时了解哪些项目事实 | 绑定项目、服务、环境、时点和允许用途，保留每个值的来源及可见范围 |
| `Review` / `RiskHold` | 哪个阶段、哪个具体动作需要继续、补证或暂停 | 一次评审可影响当前或后续步骤。暂停由控制面记录，不能由模型改写 |
| `TechnicalDecision` | 谁基于哪些证据接受或拒绝了什么风险 | 只裁决指定暂停及其版本、对象和影响范围 |
| `Handoff` | 需要谁另行接手 | 接手人用自己的授权建立关联任务或登记外部处理结果 |
| `Delivery` / `Release` | 交付了什么，外部验收和上线到了哪一步 | 交付确认与发布事实分开。发布采用企业回执或有权人员登记的证据 |

### 1.1 标识与角色

- 示例 TypeScript 使用字符串标识。建议持久化使用 UUID，时间戳使用 UTC，在接口中传带时区的 ISO 8601 字符串。统计自然日另记业务时区。金额保留币种、口径和单位，使用十进制定点值。
- 项目属于一个企业。会话确定企业和实际主体。每次操作核对企业、项目、目标对象之间的归属。即使首版一套部署只服务一家企业，也要隔离项目与角色。
- 工作 Agent、评审服务、指标提供方、Runner、交付进程和外部发布系统分别有受限服务身份。审计同时保留人、服务和委托关系。项目管理员、技术责任人、仓库负责人和测试人员的权限分别授予。
- 引擎标识 `engine` 来自企业批准的适配器登记表，取值示例为 `opencode`、`claude-code`、`codex`。工作与评审各有配置、身份和版本，可使用同一家供应商。独立性来自职责和权限的分离。

### 1.2 权限、风险和发布枚举

```ts
type AccessDecision = "ALLOW" | "PARTIAL_ALLOW" | "ESCALATE_COLLAB" | "DENY"
type ReviewStage = "PLAN" | "CHANGE" | "ROLLOUT"
type RiskDecision = "PROCEED" | "VERIFY" | "PAUSE"
type TechnicalDecision = "APPROVE" | "REVISE" | "REJECT"
type HandoffStatus = "DRAFT" | "SENT" | "ACCEPTED" | "DECLINED" | "DONE" | "WITHDRAWN"
type TaskStatus =
  | "CREATED" | "REVIEWING" | "QUEUED" | "DISPATCHED" | "RUNNING" | "CHECKING"
  | "WAITING_EVIDENCE" | "PAUSED" | "READY" | "DELIVERING"
  | "COMPLETED" | "ESCALATED" | "BLOCKED" | "FAILED" | "CANCELLED"
type ReleaseStatus =
  | "PLANNED" | "TESTING" | "TESTED" | "CANARY" | "EXPANDING"
  | "RELEASED" | "STOPPED" | "ROLLED_BACK"
type TargetAction = "EXECUTE" | "DELIVER" | "TEST" | "CANARY" | "EXPAND"
type DeliveryKind = "REPORT" | "PREVIEW" | "PATCH" | "PR"
```

`TargetAction` 是评审针对的动作，不能替代授权。`TEST` 指进入企业测试流程，区别于沙箱内的单元检查。`PLAN` 评估方案，`CHANGE` 检查实际产物，`ROLLOUT` 判断测试后进入灰度或下一轮放量的条件。审核过程中可以另存某个未来动作的限制。例如在 `CHANGE` 发现全量风险，允许先交付测试用的产物，同时保留针对 `EXPAND` 的暂停。

### 1.3 能力与资产

建议首版以少量明确能力配合资源范围表达授权，显示名称可本地化。角色是一组授予记录，任何组合都不能覆盖明确拒绝项。

| 能力示例 | 限定范围与用途 |
| --- | --- |
| `task:create`、`task:observe` | 发起任务，或观摩显式开放的任务进度。无默认的完整对话查看权 |
| `repo:read`、`repo:write_draft` | 按模块、路径、仓库和基线区分可读、可在隔离副本写草稿 |
| `ci:run_test`、`tool:invoke` | 执行指定验证或已开放工具，限定输入对象、用途、环境、次数和累积规模 |
| `artifact:view`、`git:create_pr` | 查看获准种类和范围的产物，或由受控交付进程推送特性分支并创建 PR |
| `review:decide`、`evidence:submit` | 按负责的服务或验证项目作技术裁决、登记证据，仅授予相应人员 |
| `release:request`、`release:record` | 提请评估对应发布步骤或登记外部事实，不等于在企业系统中执行发布 |
| `context:maintain`、`context:read`、`audit:read`、`project:manage` | 分开管理项目、维护资料、读取获准指标或审计信息 |
| `review:metrics_read` | 仅评审服务按策略读取获准汇总指标，不出现在工作清单中 |

资产可为模块、代码路径、接口、工具、服务、指标、环境或发布目标。保留 `L1_PUBLIC`、`L2_INTERNAL`、`L3_CORE`、`L4_CONFIDENTIAL` 敏感度标签帮助管理员维护规则。标签本身不赋权。核心区读写要按资产分别确认，不允许用项目内“资深开发”标签推断。授权来源、委托上限、有效期、受影响服务责任人及可公开程度分别登记。新增未确认资产不自动并入可读或可写范围。

## 2. 任务、交接与发布的生命周期

### 2.1 任务状态迁移

任务以本次交付为终点。表内为正常与分支路径，异常和取消见下文。控制面按任务版本串行校验状态与条件，客户端不能直接写状态。

| 当前状态 | 允许的下一步 | 条件 |
| --- | --- | --- |
| `CREATED` | `REVIEWING` | 固定请求和计划版本，加载当前授权 |
| `REVIEWING` | `ESCALATED`、`BLOCKED`、`WAITING_EVIDENCE`、`PAUSED`、`QUEUED` | 纯转交、禁止、当前步骤待补证、当前步骤暂停，或获准的目标已通过所需评审 |
| `QUEUED` | `DISPATCHED`、`REVIEWING`、`PAUSED` | 新尝试派单、条件变化后重审或命中有效暂停 |
| `DISPATCHED` | `RUNNING`、`QUEUED`、`WAITING_EVIDENCE`、`PAUSED` | 启动确认或停止派单。仅在确认旧尝试从未启动且已撤销时直接重排 |
| `RUNNING` | `CHECKING`、`WAITING_EVIDENCE`、`PAUSED` | 收到完整产物和证据，或需先停止受影响的尝试，等待补证或裁决 |
| `CHECKING` | `WAITING_EVIDENCE`、`PAUSED`、`BLOCKED`、`READY`、`REVIEWING` | 硬性检查与 `CHANGE` 评审，分别处理证据、风险、禁止、通过或需新计划 |
| `WAITING_EVIDENCE` | `REVIEWING`、`CHECKING`、`PAUSED` | 按保存的阶段补证重评，发现重大风险时转技术复核 |
| `PAUSED` | `REVIEWING`、`CHECKING`、`BLOCKED` | 裁决后回到适用阶段核验，或明确驳回。执行中止后不得重启旧尝试 |
| `READY` | `DELIVERING`、`CHECKING`、`REVIEWING`、`PAUSED` | 交付前重验，版本或授权变化使旧结论失效 |
| `DELIVERING` | `COMPLETED`、`WAITING_EVIDENCE`、`PAUSED`、`BLOCKED` | 交付事实核对完成，或执行下一步前发现需要补证、暂停或阻断 |

- `COMPLETED`、`ESCALATED`、`BLOCKED`、`FAILED`、`CANCELLED` 是任务终态。技术否决和硬性拒绝用不同原因码。`ESCALATED` 只表示原任务不执行，草稿是否已发送看 `HandoffStatus`。部分放行任务和协作请求各走各的进度。
- 非终态发生不可恢复的系统异常时进入 `FAILED`。允许取消时先撤销尚未生效的动作，核对已发生的效果后进入 `CANCELLED`。外部交付结果不明时留在 `DELIVERING` 并标为待核对，不自动重推。已发生的部分效果需单独披露。
- 所有尚未生效的动作都受当前授权、有效暂停和必要证据约束。紧急撤权或暂停优先制止动作，确认当前尝试停止后再迁移状态。授权失效的非终态可转 `BLOCKED`。旧结果不得复活已取消、失效或被替代的尝试。
- 补证或裁决后若需再次运行，回到 `REVIEWING`，核准后签发新的 `attemptId`。已有合格产物只需复核时回到 `CHECKING`。同一交付部分完成后继续，复用原 `deliveryId`，只对未完成的步骤签发新指令。
- `VERIFY`、`PAUSE` 作用于指定步骤。只在当前任务确需等待时改变任务状态。后续发布限制跟随变更与发布目标，已交付任务不回退。评审调用失败有单独故障记录，不伪造三种业务结论之一。

### 2.2 技术裁决与协作请求

暂停记录关联项目、受影响服务、方案或产物版本、目标动作、环境、覆盖范围及证据。复核人必须有相应服务的当前授权。首版草案规定发起人不得自批，即使兼任负责人也需另一位有权人员复核。多服务逐项确认，无人负责时维持暂停并请求项目管理员补齐映射。具体代理和联合裁决规则待确认。

| 技术裁决 | 记录与效果 |
| --- | --- |
| `APPROVE` | 记录理由、复核人、可接受范围和有效期。仅消除本项暂停，重新核对其余条件。相同证据下已裁决的同一风险不重复索要批准 |
| `REVISE` | 保留原方案暂停，列出修改条件。新版本关联原记录，重新评审并由相应技术责任方确认 |
| `REJECT` | 原方案不得继续。当前受阻任务记 `BLOCKED`，已交付任务仅记录后续动作被拒。新方案应保留关联 |

提交反证、模型改变判断、撤单重提或替换 Agent 均不等于裁决。协作请求则由发起人确认后从 `DRAFT` 进入 `SENT`，可被接收、退回或在接收前撤回。接收人用自己的身份和权限发起关联任务，或记录有效外部结果后结案。向原发起人反馈可见的进展，不能转让凭据或复用越界补丁。

### 2.3 发布事实与下一步限制

建议路径为 `PLANNED → TESTING → TESTED → CANARY → EXPANDING → RELEASED`。可重复灰度或放量，记录每一轮的目标与实际范围。测试未通过时保留本轮失败证据，不记作 `TESTED`。换版本后重建验证关联。停止或回退分别记 `STOPPED` 或 `ROLLED_BACK`，保留之前状态。

外部系统的事实回执与下一步是否可放行分别记录。发布中的技术暂停不将 `CANARY` 改为 `STOPPED`。未经接入的外部动作只能跟踪。若外部已继续，保留真实进度与 Codify 的不同结论，通知责任人核对。迟到、重复或与版本不符的回执不覆盖最新进度。

## 3. 共享数据结构

### 3.1 项目上下文与时间口径

```ts
type MetricValue =
  | { kind: "POINT", value: string }
  | { kind: "RANGE", low: string, high: string }
  | { kind: "UNKNOWN", reason: string }

interface ProjectMetric {
  id: string
  key: string
  subjectRef: string
  environment: string
  definitionVersion: string
  unit: string
  currency?: string
  windowStart: string
  windowEnd: string
  timeZone: string
  observedAt: string
  validUntil: string
  value: MetricValue
  source: "MANUAL" | "PUSH" | "MCP" | "EVIDENCE" | "REQUEST"
  sourceRef: string
  basis: "MEASURED" | "ESTIMATED" | "DECLARED"
  quality: "USABLE" | "STALE" | "CONFLICT" | "MISSING" | "UNVERIFIED"
  qualityReason: string
  visibilityPolicyId: string
}

interface ProjectContextSnapshot {
  id: string
  projectId: string
  reviewId: string
  capturedAt: string
  policyVersion: string
  metrics: ProjectMetric[]
  constraintRefs: string[]
  missingKeys: string[]
  digest: string
}
```

数值用无千位分隔的十进制字符串，区间上下界含端点。窗口按左闭右开解释。`observedAt` 记录采集时间，`capturedAt` 为评审冻结快照时间。接入时另记接收时间。未知值不能伪造观测时间或来源，整项不可得只记入 `missingKeys` 和取证记录。来源与可信度分开，手工录入的实测值和工具返回的估算值均可描述。快照供获准内部用途使用，严禁整体返回给浏览器或工作 Agent。

| 指标键示例 | 口径要求 |
| --- | --- |
| `users.total`、`users.dau`、`users.mau` | 指定去重主体、项目和时区。累计、自然日、自然月或滚动窗口分别定义 |
| `payments.turnover` | 区间亦可。币种、主单位或最小单位、支付或结算口径、退款处理和周期必填 |
| `audience.peak_concurrent`、`audience.coverage` | 指定目标人群、峰值时段、分母和阶段。并发估计不可直接由 DAU 替代 |
| `service.read_qps`、`service.write_qps`、`service.verified_qps` | 同服务、同环境、同操作类型、请求组合与验证条件才可比较，注明当前、峰值或验证上限 |
| `service.latency_p95`、`service.error_rate` | 注明毫秒或比率、样本窗口、请求总数和灰度分组。不可直接用全站均值替代 |

资产、版本兼容约定、服务依赖、责任人和发布条件由 `constraintRefs` 引用对应版本。平台给每次评审单独冻结当时采纳与排除的事实。历史记录可以重建依据，不保证模型再次运行得到逐字相同的输出。

### 3.2 评审对象与结论

```ts
interface ReviewTarget {
  projectId: string
  taskId: string
  releaseId?: string
  stage: ReviewStage
  action: TargetAction
  environment: string
  subjectDigest: string
  scopeHash: string
  rolloutScopeRef?: string
  serviceRefs: string[]
}
interface ReviewResult {
  id: string
  target: ReviewTarget
  snapshotId: string
  policyVersion: string
  reviewerVersion: string
  decision: RiskDecision
  factRefs: string[]
  inference: string[]
  unknowns: string[]
  impact: string
  requiredChecks: string[]
  publicSummary: string
  createdAt: string
}
```

- `subjectDigest` 在方案阶段绑定获准子目标和计划版本，在实际变更阶段绑定产物、基线和检查结果，在发布阶段绑定待发布版本与对应验证证据。若创建发布记录前已发现放量风险，先按变更、服务、动作和适用范围保留限制，创建发布记录时继承。正式的 `ROLLOUT` 评审必须关联 `releaseId` 和不可变的 `rolloutScopeRef`。
- `scopeHash` 绑定原授权范围及允许用途。负责人、实际受影响资产、证据有效性与策略由服务端核验。一次 AI 调用可以建议多项发现，控制面按目标动作与范围分别记录结论。
- `VERIFY` 需列明要补什么、影响哪个动作。`PAUSE` 需给出可核实的依据、影响及责任服务。`publicSummary` 是发布前仍须校验的候选摘要。内部依据和对外展示分别保存，禁止泄露受限数字或凭据。
- 无效响应、超时和失败记评审尝试，不生成有效结论。相同目标与证据的重试幂等。新证据建立新记录，并引用被替代的评审。

### 3.3 执行权限清单

```ts
interface PermissionManifest {
  version: "1.0"
  taskId: string
  attemptId: string
  projectId: string
  actorId: string
  engine: string
  baseCommitSha: string
  scopeHash: string
  policyVersion: string
  issuedAt: string
  expiresAt: string
  git: {
    workspaceMode: "readonly" | "write_isolated"
    readableGlobs: string[]
    deniedReadGlobs: string[]
    writableGlobs: string[]
    deniedWriteGlobs: string[]
    allowCreatePr: boolean
    targetBranch: string | null
  }
  sandbox: {
    profileId: string
    egressPolicyId: string
    timeoutSec: number
    cpuLimit: number
    memoryLimitMb: number
    maxOutputBytes: number
    maxTokens: number
  }
  tools: Array<{ id: string, scopeRef: string, maxCalls: number }>
  signature: { keyId: string, algorithm: string, value: string }
}
```

清单只存权限与引用，不放密钥、令牌、完整项目画像、发起人原始附件或评审 MCP。控制面按版本固定的规范化编码签名，签名输入绑定用途、算法、密钥标识和除签名值外的全部字段，Runner 使用登记的公钥验签。具体算法与轮换方案待选型。清单摘要与派单指令分别校验，详见 [03 · 执行面](03-ADAPTER-AND-RUNNER.md)。

`readonly` 或无可写范围时禁止推送和 PR。`allowCreatePr` 仅表明本次允许申请交付，只有此时才填指定特性分支。实际交付另签一次性指令。工作区路径按[授权编译规则](02-HARNESS-AND-SECURITY.md)匹配，空允许列表代表无权限。

### 3.4 事件协议

```ts
interface NormalizedTaskEvent {
  taskId: string
  seq: number
  stage: "ACCESS" | "REVIEW" | "EXECUTION" | "CHECK" | "HANDOFF" | "DELIVERY" | "RELEASE"
  eventType: string
  payload: Record<string, unknown>
  occurredAt: string
}
```

控制面在持久化时分配任务内递增的 `seq`。Runner 事件用 `(attemptId, localSeq)` 独立去重。下列为建议的首批事件，`payload` 按类型白名单校验，不接受任意日志对象。

| 阶段 | 事件示例 | 可发布字段示例 |
| --- | --- | --- |
| `ACCESS` | `access_decided`、`scope_changed` | 授权结果、获准目标摘要、交接引用 |
| `REVIEW` | `review_completed`、`hold_opened`、`hold_decided`、`evidence_needed` | 阶段、受影响动作、结论、可见理由、待办引用 |
| `EXECUTION` | `attempt_started`、`progress`、`attempt_finished` | 获准的阶段码、工具类别、结果码、耗时 |
| `CHECK` | `artifact_checked` | 通过或隔离、允许说明的原因码 |
| `HANDOFF` | `handoff_changed` | 提案标识、状态、可见的关联结果 |
| `DELIVERY` | `delivery_changed`、`task_finished` | 实际交付类型、任务状态、可见的产物引用 |
| `RELEASE` | `release_recorded`、`release_conflict` | 外部阶段、观测时间、待核对标记 |

SSE 的 `id` 采用任务 `seq`。读者按当前权限取得过滤后的序列，因过滤出现缺号不表示丢包。`Last-Event-ID` 只作本任务游标。游标过旧则先重新授权并加载快照，撤权立即关闭受影响订阅。任务终态后可继续追加关联交接与发布消息。

## 4. 建议持久化结构

以下为 PostgreSQL 逻辑表草案。实体默认有 `id`、租户范围、创建时间和来源身份，可修改记录带 `revision` 用于乐观并发控制。项目数据使用包含租户和项目的外键或等价约束。`*_ref` 指向同一授权域的受控对象。实现时再确定物理拆分、迁移及索引。

| 对象 | 关键字段与关系 | 一致性要求 |
| --- | --- | --- |
| `users`、`projects` | 外部主体标识、状态。仓库引用、默认基线、允许引擎、授权来源与策略版本 | 企业内外部身份唯一。停用即时影响后续访问 |
| `role_bindings`、`asset_rules` | 主体、能力、可委托标记、对象范围、拒绝项、来源版本、有效期。资产类型、分类与负责人 | 一人可有多个范围，不用单个角色覆盖。候选归属与已确认归属分开 |
| `security_policies`、`runner_nodes` | 版本、内容摘要、启用时间。节点身份引用、适配器版本、容量、租约、心跳 | 历史规则可追溯。节点登记能力与实际允许范围取交集 |
| `tasks`、`task_attempts` | 发起人、请求引用、基线、目标、状态、关联任务、当前尝试。节点、清单、派单摘要、租约、终止原因 | 每任务最多一个活动尝试，旧尝试不能推进当前任务 |
| `access_decisions` | 任务、目标摘要、主体、判定、范围摘要、策略版本和原因 | 按版本追加，不覆盖原授权 |
| `metric_sources`、`project_metrics` | 来源、权限与用途、定义版本、来源事件标识、度量和时效 | 同来源事件重复导入幂等，冲突保留各版本 |
| `context_snapshots`、`metric_reads` | 评审、指标版本、约束版本、采纳理由与摘要。查询主体、用途、范围、结果码 | 快照不可就地改写，失败与拒绝也记录，不留原始查询凭据 |
| `reviews`、`risk_holds`、`technical_decisions` | 目标、证据、模型与策略版本、结论。暂停关联服务和范围。复核人、动作、理由、时效 | 每次有效裁决核对当前暂停版本。并发处理只接受一次，旧记录保留 |
| `handoffs` | 原任务、发起人、接手人、目的、内容引用、状态、关联结果 | 草稿私有，确认发送时检查内容与接收者 |
| `artifacts`、`evidence` | 类型、对象摘要、版本、环境、来源、检查状态、访问策略、保留期限 | 隔离材料不可用作正常交付。验证材料绑定对应版本 |
| `deliveries` | 任务、尝试、交付类型、目标版本、摘要、指令标识、远端事实和结果 | 同一交付只允许一次预期外部效果，未知时先核对 |
| `releases`、`release_receipts` | 变更摘要、企业发布标识、状态。来源事件、目标范围、观测时间、证据 | 可多轮。按来源事件去重，外部事实与平台暂停并存 |
| `task_events`、`audit_log` | 阶段、序号、事件类型和摘要。主体、动作、对象、依据引用、结果码和时间 | `(task_id, seq)` 唯一。决策与事件在同一事务落库，受控审计与可展示事件分开 |

按项目与更新时间查询任务，按服务和状态查询有效暂停，按目标摘要和范围检索现有决定。原始材料与可见摘要分开保管。过期材料按企业规则清理，留下必要的决策元数据及清理记录，不凭摘要恢复已删除内容。

## 5. 建议 HTTP 接口

统一前缀 `/api/v1`。主体取自认证上下文，参数中的用户标识不能充当调用者。写请求携带幂等键，修改已有对象携带预期版本。相同键不同正文或目标版本过期返回冲突。未认证返回 401，无权操作返回 403，不应透露存在性的资源统一返回 404。异步请求返回 202 与可跟踪标识，不能以“收到”表示“已经完成”。

| 路径 | 输入和效果 |
| --- | --- |
| `GET /me` | 返回可见项目、角色与当前可委托能力摘要 |
| `GET /projects/:projectId/tasks` | 按当前人员的可见范围分页列出任务及尚未解除的限制 |
| `POST /projects/:projectId/tasks` | `goal, attachmentRefs, baseRef, engine, deliveryKind`，可带受众估计和关联任务。创建任务后异步核对 |
| `GET /tasks/:taskId`、`GET /tasks/:taskId/events` | 分别返回当前可见快照和 SSE 事件，包含按目标区分的评审与发布摘要 |
| `POST /tasks/:taskId/cancel` | 校验当前状态、取消权和已产生效果 |
| `GET /artifacts/:artifactId` | 按当前身份执行产物访问策略，不能凭 URL 越权 |
| `GET /handoffs`、`PATCH /handoffs/:id`、`POST /handoffs/:id/actions` | 列出待办与已发请求，编辑草稿，确认发送、接手、退回、撤回或登记结果 |
| `GET /reviews/:id`、`POST /reviews/:id/evidence` | 返回获准的评审依据。提交验证材料或反馈误判，保留来源并按新证据重评 |
| `GET /holds`、`POST /holds/:id/decisions` | 只显示有权查看的暂停。提交 `decision, targetDigest, evidenceRefs, reason, expectedRevision` 与允许范围，不能直接推送 |
| `POST /tasks/:taskId/deliveries` | 对 `READY` 下的指定版本申请一次交付。校验完整条件，返回 `deliveryId` |
| `GET /projects/:projectId/metrics` | 按指标级别的权限列出已配置口径、最近同步状态和允许查看的值，不触发 MCP 查询 |
| `POST /projects/:projectId/releases`、`GET /releases/:id` | 关联已交付变更与企业发布记录，显示版本、当前阶段、下一步限制 |
| `POST /releases/:id/reviews`、`POST /releases/:id/receipts` | 分别提交拟灰度或放量范围供评估，登记有来源的企业事实。接口本身不执行发布 |
| `POST /admin/projects`、`PATCH /admin/projects/:id` | 设置项目接入、引擎、服务归属和授权来源 |
| `PUT /admin/projects/:id/role-bindings`、`PUT /admin/projects/:id/asset-rules`、`PUT /admin/projects/:id/policies` | 按版本更新授权与规则，触发受影响任务的重新核验 |
| `PUT /admin/projects/:id/metric-sources`、`POST /projects/:projectId/metrics` | 维护受信来源、可见性与时效。经授权的人员或来源按定义版本提交汇总值 |
| `GET /admin/runners`、`GET /admin/audit` | 返回获准范围内的节点信息和脱敏审计记录 |

MCP 查询由独立评审服务通过受控连接调用，工具定义见 [02](02-HARNESS-AND-SECURITY.md)。平台不得给普通任务提供可任选数据源、企业、人员或指标的通用代理接口。Runner 通道和证据传递见 [03](03-ADAPTER-AND-RUNNER.md)。用户流程见 [04](04-UI-AND-WORKFLOWS.md)。
