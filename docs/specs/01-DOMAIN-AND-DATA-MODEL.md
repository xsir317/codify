# 01 · 领域模型、数据与接口契约

**v0.1 设计草案**。这里统一定义名词、建议枚举和数据约束，便于核对其余规格。授权来源、本人任务的例外名单和接入条件由企业确认。文中的类型、表与接口尚不存在。

## 1. 谁在决定什么

一项活动页任务可能同时有“预览可审阅”“计价需求等待接手”“全球版 PR 暂停交付”三件事。产物、交接与具体动作的风险各自记录。一个步骤通过不能覆盖另一个步骤尚未解除的暂停。

| 对象 | 回答的问题 | 身份与范围 |
| --- | --- | --- |
| `Task` / `Attempt` | 委托了什么，哪个 Agent 在哪次执行中产出了什么 | 任务绑定项目、发起人、基线、约定交付物。每次执行有独立尝试标识 |
| `AccessDecision` / `PermissionManifest` | 能否做，实际委托哪些能力 | 授权决定覆盖请求的各个子目标。只有可执行部分生成清单 |
| `ProjectContextSnapshot` | 评审时了解哪些项目事实 | 绑定项目、服务、环境、时点和允许用途，保留每个值的来源及可见范围 |
| `Review` / `RiskHold` | 哪个阶段、哪个具体动作需要继续、补证或暂停 | 一次评审可影响当前或后续步骤。暂停由控制面记录，不能由模型改写 |
| `TechnicalDecision` | 谁在看到本次预警后手动做了什么决定 | 绑定自然人、当前裁决权限和具体暂停。不可委托给 Agent |
| `Handoff` | 需要谁另行接手 | 接手人用自己的授权建立关联任务或登记外部处理结果 |
| `Delivery` | 通过 Codify 实际交付了什么 | 核对报告、预览、受限补丁或特性分支 PR。平台外合并、验收、灰度和发布由企业负责 |

### 1.1 标识与角色

- 示例 TypeScript 使用字符串标识。建议持久化使用 UUID，时间戳使用 UTC，在接口中传带时区的 ISO 8601 字符串。统计自然日另记业务时区。金额保留币种、口径和单位，使用十进制定点值。
- 项目属于一个企业。会话确定企业和实际主体。每次操作核对企业、项目、目标对象之间的归属。即使首版一套部署只服务一家企业，也要隔离项目与角色。
- 工作 Agent、评审服务、指标提供方、Runner、交付进程分别有受限服务身份。审计同时保留人、服务和委托关系。项目管理员、技术责任人、仓库负责人和测试人员的权限分别授予。
- 引擎标识 `engine` 来自企业批准的适配器登记表，取值示例为 `opencode`、`claude-code`、`codex`。工作与评审各有配置、身份和版本，可使用同一家供应商。独立性来自职责和权限的分离。

### 1.2 权限、风险和交付枚举

```ts
type AccessDecision = "ALLOW" | "PARTIAL_ALLOW" | "ESCALATE_COLLAB" | "DENY"
type ReviewStage = "PLAN" | "CHANGE"
type RiskDecision = "PROCEED" | "VERIFY" | "PAUSE"
type TechnicalDecision = "APPROVE" | "REVISE" | "REJECT"
type HandoffStatus = "DRAFT" | "SENT" | "ACCEPTED" | "DECLINED" | "DONE" | "WITHDRAWN"
type TaskStatus =
  | "CREATED" | "REVIEWING" | "QUEUED" | "DISPATCHED" | "RUNNING" | "CHECKING"
  | "WAITING_EVIDENCE" | "PAUSED" | "READY" | "DELIVERING"
  | "COMPLETED" | "ESCALATED" | "BLOCKED" | "FAILED" | "CANCELLED"
type TargetAction = "EXECUTE" | "DELIVER"
type DeliveryKind = "REPORT" | "PREVIEW" | "PATCH" | "PR"
```

`PLAN` 关注已知的执行计划，`CHANGE` 依据实际产物和验证证据判断。`TargetAction` 限于平台经手的动作。`EXECUTE` 可定位到一次拟执行的工具调用，`DELIVER` 可定位到一项具体交付物及其目标。用版本和范围区分安全预览与高风险 PR。开放国家、目标并发等是代码影响范围的事实，首版不为企业的灰度或放量建立状态机。

### 1.3 能力与资产

建议首版以少量明确能力配合资源范围表达授权，显示名称可本地化。角色是一组授予记录，任何组合都不能覆盖明确拒绝项。

| 能力示例 | 限定范围与用途 |
| --- | --- |
| `task:create`、`task:observe` | 发起任务，或观摩显式开放的任务进度。无默认的完整对话查看权 |
| `repo:read`、`repo:write_draft` | 按模块、路径、仓库和基线区分可读、可在隔离副本写草稿 |
| `ci:run_test`、`tool:invoke` | 执行指定验证或已开放工具，限定输入对象、用途、环境、次数和累积规模 |
| `artifact:view`、`git:create_pr` | 查看获准种类和范围的产物，或由受控交付进程推送特性分支并创建 PR |
| `evidence:submit` | 提交验证材料，补证本身不能解除技术暂停 |
| `review:decide` | 由企业授予个人，允许在指定项目和服务内手动裁决。默认处理他人任务 |
| `review:decide_own` | 企业明确授予少数人的附加例外。仅与同范围的 `review:decide` 同时有效时可处理本人发起的任务 |
| `context:maintain`、`context:read`、`audit:read`、`project:manage` | 分开管理项目、维护资料、读取获准指标或审计信息 |
| `review:metrics_read` | 仅评审服务按策略读取获准汇总指标，不出现在工作清单中 |

两项裁决权限均不可委托。由服务身份、委托会话或工作工具发起的调用，不能凭所代表的人具有裁决权而批准。授权源中的通用委托标记不能覆盖这条约束。权限名称和具体授权存储方式为建议。

资产可为模块、代码路径、接口、工具、服务、指标、环境或交付目标。保留 `L1_PUBLIC`、`L2_INTERNAL`、`L3_CORE`、`L4_CONFIDENTIAL` 敏感度标签帮助管理员维护规则。标签本身不赋权。核心区读写要按资产分别确认，不允许用项目内“资深开发”标签推断。授权来源、委托上限、有效期、受影响服务责任人及可公开程度分别登记。新增未确认资产不自动并入可读或可写范围。

目录树与 `CODEOWNERS` 可生成路径和维护人草稿。企业确认归属后再显式配置授权，维护人不自动成为技术裁决人。

## 2. 任务、交接与交付的生命周期

### 2.1 任务状态迁移

任务以本次交付为终点。表内为正常与分支路径，异常和取消见下文。控制面按任务版本串行校验状态与条件，客户端不能直接写状态。

| 当前状态 | 允许的下一步 | 条件 |
| --- | --- | --- |
| `CREATED` | `REVIEWING` | 固定请求和计划版本，加载当前授权 |
| `REVIEWING` | `ESCALATED`、`BLOCKED`、`WAITING_EVIDENCE`、`PAUSED`、`QUEUED` | 不确定拆分范围时留在本态。确认后按纯转交、禁止、待补证、暂停或允许派单处理 |
| `QUEUED` | `DISPATCHED`、`REVIEWING`、`PAUSED` | 新尝试派单、条件变化后重审或命中有效暂停 |
| `DISPATCHED` | `RUNNING`、`QUEUED`、`WAITING_EVIDENCE`、`PAUSED` | 启动确认或停止派单。仅在确认旧尝试从未启动且已撤销时直接重排 |
| `RUNNING` | `CHECKING`、`WAITING_EVIDENCE`、`PAUSED` | 收到完整产物和证据，或需先停止受影响的尝试，等待补证或裁决 |
| `CHECKING` | `WAITING_EVIDENCE`、`PAUSED`、`BLOCKED`、`READY`、`REVIEWING` | 硬性检查与 `CHANGE` 评审，分别处理证据、风险、禁止、通过或需新计划 |
| `WAITING_EVIDENCE` | `REVIEWING`、`CHECKING`、`PAUSED` | 按保存的阶段补证重评，发现重大风险时转技术复核 |
| `PAUSED` | `REVIEWING`、`CHECKING`、`BLOCKED` | 裁决后回到适用阶段核验，或明确驳回。执行中止后不得重启旧尝试 |
| `READY` | `DELIVERING`、`CHECKING`、`REVIEWING`、`PAUSED` | 交付前重验，版本或授权变化使旧结论失效 |
| `DELIVERING` | `COMPLETED`、`WAITING_EVIDENCE`、`PAUSED`、`BLOCKED` | 交付事实核对完成，或执行下一步前发现需要补证、暂停或阻断 |

- `PARTIAL_ALLOW` 时，记录用户确认的获准子目标和计划版本。若拆分可能改变交付含义，展示依赖提醒，建议先落实受限部分。等待说明时留在 `REVIEWING`，不派单。用户已说明可独立完成的部分可进入方案评审。交接草稿是否发送单独确认。
- `COMPLETED`、`ESCALATED`、`BLOCKED`、`FAILED`、`CANCELLED` 是任务终态。技术否决和硬性拒绝用不同原因码。`ESCALATED` 只表示原任务不执行，草稿是否已发送看 `HandoffStatus`。部分放行任务和协作请求各走各的进度。
- 非终态发生不可恢复的系统异常时进入 `FAILED`。允许取消时先撤销尚未生效的动作，核对已发生的效果后进入 `CANCELLED`。外部交付结果不明时留在 `DELIVERING` 并标为待核对，不自动重推。已发生的部分效果需单独披露。
- 所有尚未生效的动作都受当前授权、有效暂停和必要证据约束。紧急撤权或暂停优先制止动作，确认当前尝试停止后再迁移状态。授权失效的非终态可转 `BLOCKED`。旧结果不得复活已取消、失效或被替代的尝试。
- 补证或裁决后若需再次运行，回到 `REVIEWING`，核准后签发新的 `attemptId`。已有合格产物只需复核时回到 `CHECKING`。同一交付部分完成后继续，复用原 `deliveryId`，只对未完成的步骤签发新指令。
- `VERIFY`、`PAUSE` 作用于指定步骤。只在当前任务确需等待时改变任务状态。回到审核或检查阶段时核对仍有效的暂停，不能因补证、重派或新模型结论消除已有暂停。评审调用失败有单独故障记录，不伪造三种业务结论之一。

### 2.2 从自动化转到人工裁决

1. **先停后报。** 核验 `PAUSE` 后，持久化 `RiskHold`，绑定项目、受影响服务、发起人、方案或产物摘要、目标动作、影响范围、环境、证据和版本。阻止相应派单、继续执行或交付，生成待办并通知有权人员。通知失败不改变暂停。没有待办领取人时由企业补齐，管理员和供应方均不能自动代批。
2. **只接受人对本次预警的明确操作。** 用户进入裁决界面查看当前版本的影响、依据和未知项，手动选择处置。服务端校验交互主体、对应预警和版本、服务范围及当前权限。裁决人等于任务发起人时还要检查 `review:decide_own`。不能靠正文声称“本人同意”、预填的通用授权、工具请求或传入用户 ID 证明本人已操作。具体的人机确认方式待接入企业身份系统时验证。
3. **裁决留痕。** 记录暂停标识与版本、实际人员、授权来源和版本、是否使用本人任务例外、决定、理由、范围及时点。重复请求幂等，同一暂停的每个版本只接受一次有效裁决。多项风险逐项核对，某人的决定只能覆盖其有权处理的部分。

| 人工决定 | 后续行为 |
| --- | --- |
| `APPROVE` | 只解除指定版本和范围的这项暂停。回到相应阶段核对当前授权、其他暂停与交付条件。相同证据下已裁决的同一风险不重复索要批准。记录批准本身不推送代码 |
| `REVISE` | 原方案保持受限，允许在授权内调整。修订版关联原暂停，重评后在同一裁决入口形成新版本待办。即使重评为 `PROCEED`，原受阻动作仍须有权人对修订版手动确认。旧版本的决定保留，不能再次使用 |
| `REJECT` | 拒绝原方案，受阻任务记 `BLOCKED`。保留原因与关联记录，不能通过换 Agent 或另发同一请求重试交付 |

提交反证、模型改判、超时、断线重连或取消重提均不构成人工决定。已有暂停独立于任务和执行尝试存续，避免仅通过新建任务清除风险。版本、范围、服务或关键证据变化时核对关联并重评，批准不得扩大到新范围。

### 2.3 协作与交付

交接请求由发起人确认后从 `DRAFT` 进入 `SENT`，接收人可接手或退回，发起人可在对方接手前撤回。接收人用自己的身份和权限发起关联任务，或记录有效外部结果后结案。向原发起人反馈可见进展，不能转让凭据或复用越界补丁。

交付记录以目标、版本和结果为准。若推送特性分支后创建 PR 失败，保留已推送事实，核对后只补未完成步骤。企业后续的合并、测试或发布不改变任务终态。企业提供的观测可作为新任务的评审依据，首版不收集完整发布回执。

## 3. 共享数据结构

### 3.1 项目上下文与时间口径

项目画像允许从业务简介、用户量级、重要服务、负责人及关键约束起步。长期背景可按变化更新，动态负载按本次需要补充。下列 `ProjectMetric` 是结构化指标的候选内部格式，来源、版本、可见策略等可由服务端依据配置补齐。未提供的信息保持未知，不要求管理员逐字段填写或逐日更新整份画像。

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

资产、版本兼容约定、服务依赖、责任人和代码中的开放范围由 `constraintRefs` 引用对应版本。平台给每次评审单独冻结当时采纳与排除的事实。历史记录可以重建依据，不保证模型再次运行得到逐字相同的输出。

### 3.2 评审对象与结论

```ts
interface ReviewTarget {
  projectId: string
  taskId: string
  stage: ReviewStage
  action: TargetAction
  environment: string
  subjectDigest: string
  scopeHash: string
  impactScopeRef: string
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

- `subjectDigest` 在方案阶段绑定获准目标和计划版本，在实际变更阶段绑定产物、基线和检查结果。`impactScopeRef` 引用本次动作、具体交付物及其影响范围，例如代码允许参与的国家。变更从少数国家扩大到全球时按新版本判断。
- `scopeHash` 绑定原授权范围及允许用途。负责人、实际受影响资产、证据有效性与策略由服务端核验。一次 AI 调用可以建议多项发现，控制面按目标动作与范围分别记录结论。
- `VERIFY` 需列明要补什么、影响哪个动作。`PAUSE` 需给出可核实的依据、影响及责任服务。`publicSummary` 是展示前仍须校验的候选摘要。内部依据和对外展示分别保存，禁止泄露受限数字或凭据。
- 无效响应、超时和失败记评审尝试，不生成有效结论。相同目标与证据的重试幂等。新证据建立新记录，并引用被替代的评审。

模型给出的 `ReviewCandidateOutput` 仅为候选。控制面依据本次项目快照、实际变更和验证记录核对 `factRefs` 的归属、版本和适用性，区分事实与推断，再保存 `ReviewResult`。真实的日活引用仍不能证明峰值并发。关键变更未覆盖时不能静默通过。候选输出结构、跨文件审查与大 Diff 的具体处理方式留到评审阶段验证。

### 3.3 执行权限清单

以下路径字段是候选表达。先验证基本模块可见范围、允许修改和交付的部分。具体文件系统隔离、Git 工作区和通配符支持程度由试点决定，不能把仅在交付时检查的限制描述为执行期已隔离。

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

清单只存可委托的权限与引用，排除两项人工裁决能力，不放密钥、令牌、完整项目画像、发起人原始附件或评审 MCP。控制面按版本固定的规范化编码签名，签名输入绑定用途、算法、密钥标识和除签名值外的全部字段，Runner 使用登记的公钥验签。具体算法与轮换方案待选型。清单摘要与派单指令分别校验，详见 [03 · 执行面](03-ADAPTER-AND-RUNNER.md)。

`readonly` 或无可写范围时禁止推送和 PR。`allowCreatePr` 仅表明本次允许申请交付，只有此时才填指定特性分支。实际交付另签一次性指令。工作区路径按[授权编译规则](02-HARNESS-AND-SECURITY.md)匹配，空允许列表代表无权限。

### 3.4 事件协议

```ts
interface NormalizedTaskEvent {
  taskId: string
  seq: number
  stage: "ACCESS" | "REVIEW" | "EXECUTION" | "CHECK" | "HANDOFF" | "DELIVERY"
  eventType: string
  payload: Record<string, unknown>
  occurredAt: string
}
```

控制面在持久化时分配任务内递增的 `seq`。Runner 事件用 `(attemptId, localSeq)` 独立去重。下列为建议的首批事件，`payload` 按类型白名单校验，不接受任意日志对象。

| 阶段 | 事件示例 | 可发布字段示例 |
| --- | --- | --- |
| `ACCESS` | `access_decided`、`scope_changed`、`scope_confirmed` | 授权结果、获准目标摘要、交接引用 |
| `REVIEW` | `review_completed`、`hold_opened`、`hold_notified`、`hold_viewed`、`hold_decided`、`evidence_needed` | 阶段、受影响动作、结论、可见理由、待办引用 |
| `EXECUTION` | `attempt_started`、`progress`、`attempt_finished` | 阶段、工具类别、结果码、耗时、经检查的进展摘要 |
| `CHECK` | `artifact_checked` | 通过或隔离、允许说明的原因码、可审阅的变更引用 |
| `HANDOFF` | `handoff_changed` | 提案标识、状态、可见的关联结果 |
| `DELIVERY` | `delivery_changed`、`task_finished` | 实际交付类型、任务状态、可见的产物引用 |

SSE 的 `id` 采用任务 `seq`。读者按当前权限取得过滤后的序列，因过滤出现缺号不表示丢包。`Last-Event-ID` 只作本任务游标。游标过旧则先重新授权并加载快照，撤权立即关闭受影响订阅。任务终态后可继续追加关联交接消息。

## 4. 建议持久化结构

以下是按职责列出的逻辑对象。M1 只需覆盖身份、范围、任务、执行与必要审计，之后逐步加入评审和交付。物理表数、DDL 和索引随验证收敛。实体默认有 `id`、租户范围、创建时间和来源身份，可修改记录带 `revision` 用于乐观并发控制。项目数据使用包含租户和项目的外键或等价约束。`*_ref` 指向同一授权域的受控对象。

| 对象 | 关键字段与关系 | 一致性要求 |
| --- | --- | --- |
| `users`、`projects` | 外部主体标识、状态。仓库引用、默认基线、允许引擎、授权来源与策略版本 | 企业内外部身份唯一。停用即时影响后续访问 |
| `role_bindings`、`asset_rules` | 主体、能力、可委托标记、对象范围、拒绝项、来源版本、有效期。资产类型、分类与负责人 | 一人可有多个范围，不用单个角色覆盖。候选归属与已确认归属分开 |
| `security_policies`、`runner_nodes` | 版本、内容摘要、启用时间。节点身份引用、适配器版本、容量、租约、心跳 | 历史规则可追溯。节点登记能力与实际允许范围取交集 |
| `tasks`、`task_attempts` | 发起人、请求引用、基线、目标、状态、关联任务、当前尝试。节点、清单、派单摘要、租约、终止原因 | 每任务最多一个活动尝试，旧尝试不能推进当前任务 |
| `access_decisions` | 任务、目标摘要、主体、判定、范围确认、策略版本和原因 | 按版本追加，不覆盖原授权 |
| `metric_sources`、`project_metrics` | 来源、权限与用途、定义版本、来源事件标识、度量和时效 | 同来源事件重复导入幂等，冲突保留各版本 |
| `context_snapshots`、`metric_reads` | 评审、指标版本、约束版本、采纳理由与摘要。查询主体、用途、范围、结果码 | 快照不可就地改写，失败与拒绝也记录，不留原始查询凭据 |
| `reviews`、`risk_holds`、`technical_decisions` | 目标、证据、模型与策略版本、结论。暂停关联服务、范围、预警送达与查看情况。人工裁决人、权限版本、本人任务例外、动作、理由、时效 | 每次有效裁决核对当前暂停版本。并发处理只接受一次，旧记录保留 |
| `handoffs` | 原任务、发起人、接手人、目的、内容引用、状态、关联结果 | 草稿私有，确认发送时检查内容与接收者 |
| `artifacts`、`evidence` | 类型、对象摘要、版本、环境、来源、检查状态、访问策略、保留期限 | 隔离材料不可用作正常交付。验证材料绑定对应版本 |
| `deliveries` | 任务、尝试、交付类型、目标版本、摘要、指令标识、远端事实和结果 | 同一交付只允许一次预期外部效果，未知时先核对 |
| `task_events`、`audit_log` | 阶段、序号、事件类型和摘要。主体、动作、对象、依据引用、结果码和时间 | `(task_id, seq)` 唯一。决策与事件在同一事务落库，受控审计与可展示事件分开 |

按项目与更新时间查询任务，按服务和状态查询有效暂停，按目标摘要和范围检索现有决定。原始材料与可见摘要分开保管。过期材料按企业规则清理，留下必要的决策元数据及清理记录，不凭摘要恢复已删除内容。

## 5. 建议 HTTP 接口

统一前缀 `/api/v1`。主体取自认证上下文，参数中的用户标识不能充当调用者。写请求携带幂等键，修改已有对象携带预期版本。相同键不同正文或目标版本过期返回冲突。未认证返回 401，无权操作返回 403，不应透露存在性的资源统一返回 404。异步请求返回 202 与可跟踪标识，不能以“收到”表示“已经完成”。

| 路径 | 输入和效果 |
| --- | --- |
| `GET /me` | 返回可见项目、角色与当前可委托能力摘要。仅本人可操作的技术裁决权限另列 |
| `GET /projects/:projectId/tasks` | 按当前人员的可见范围分页列出任务及尚未解除的限制 |
| `POST /projects/:projectId/tasks` | `goal, attachmentRefs, baseRef, engine, deliveryKind`，可带受众估计和关联任务。创建任务后异步核对 |
| `GET /tasks/:taskId`、`GET /tasks/:taskId/events` | 分别返回当前可见快照和 SSE 事件，包含按动作区分的评审、暂停和交付摘要 |
| `POST /tasks/:taskId/scope` | 记录当前计划版本、可独立执行的部分或等待依赖的选择。不得自动发送交接草稿 |
| `POST /tasks/:taskId/cancel` | 校验当前状态、取消权和已产生效果 |
| `GET /artifacts/:artifactId` | 按当前身份执行产物访问策略，不能凭 URL 越权 |
| `GET /handoffs`、`PATCH /handoffs/:id`、`POST /handoffs/:id/actions` | 列出待办与已发请求，编辑草稿，确认发送、接手、退回、撤回或登记结果 |
| `GET /reviews/:id`、`POST /reviews/:id/evidence` | 返回获准的评审依据。提交验证材料或反馈误判，保留来源并按新证据重评 |
| `GET /holds`、`GET /holds/:id` | 查看获准的待办列表和本次预警详情，包括证据、受阻动作、当前版本和裁决历史。送达、已读与裁决分别记录，读取不解除暂停 |
| `POST /holds/:id/decisions` | 仅有权人员可在查看当前预警后亲自裁决。校验 `decision, targetDigest, evidenceRefs, reason, expectedRevision` 与范围，执行 2.2 的身份检查。拒绝代理调用，不能直接推送 |
| `POST /tasks/:taskId/deliveries` | 对 `READY` 下的指定版本申请一次交付。校验完整条件，返回 `deliveryId` |
| `GET /projects/:projectId/metrics` | 按指标级别的权限列出已配置口径、最近同步状态和允许查看的值，不触发 MCP 查询 |
| `POST /admin/projects`、`PATCH /admin/projects/:id` | 设置项目画像、引擎、服务归属和授权来源，导入的目录与归属草稿待人确认 |
| `PUT /admin/projects/:id/role-bindings`、`PUT /admin/projects/:id/asset-rules`、`PUT /admin/projects/:id/policies` | 按版本更新授权与规则，触发受影响任务的重新核验 |
| `PUT /admin/projects/:id/metric-sources`、`POST /projects/:projectId/metrics` | 维护受信来源、可见性与时效。经授权的人员或来源按定义版本提交汇总值 |
| `GET /admin/runners`、`GET /admin/audit` | 返回获准范围内的节点信息和脱敏审计记录 |

MCP 查询由独立评审服务通过受控连接调用，工具定义见 [02](02-HARNESS-AND-SECURITY.md)。平台不得给普通任务提供可任选数据源、企业、人员或指标的通用代理接口。Runner 通道和证据传递见 [03](03-ADAPTER-AND-RUNNER.md)。用户流程见 [04](04-UI-AND-WORKFLOWS.md)。
