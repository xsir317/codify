# 01 · 领域模型、数据与接口契约

**v0.1 目标契约。** M4、M5 已在[本机演示](../LOCAL-DEMO.md)用合成样本验证。下文表名和接口描述逻辑职责，运行中的名称以[工作台接口](../../apps/control-plane/src/threads.ts)、[交付接口](../../apps/control-plane/src/releases.ts)与[共享类型](../../packages/shared/src/threads.ts)为准。

**本机实现与存量兼容。** `threads` 保存整段任务、消息及关闭状态。每轮需要真实执行的工作继续使用 `tasks`、修订、尝试、事件及预警。纯讨论不派单。候选 ID 取已核验的尝试 ID，补丁按当前权限投影。脱敏后的页面预览仅渲染登记字段。存量任务用原 ID 关联到首轮，旧链接和本地 PR 仍可核对。模拟环境变更、回执和额外验收分别由 `mock_effects`、`mock_releases` 和 `brand_checkpoints` 记录。

| 本机接口（前缀 `/api`） | 用途 |
| --- | --- |
| `GET /threads`、`POST /threads`、`GET /threads/:id` | 本人近期对话、创建、恢复。创建时提交 `project`、`text`、`clientMessageId`。`sourceId` 可关联本人同项目已关闭或会话已过期的对话。列表和详情中的 `session` 只返回状态、过期日期和提醒标记 |
| `POST /threads/:id/messages`、`/close`、`/recheck` | 消息带客户端 UUID 和会话版本，重复提交不重复执行。关闭和重评也校验版本，重评还要核对候选 ID |
| `GET/POST /threads/:id/releases` | 查询各操作、缺失条件和模拟回执。提交携带 `action` 和服务端计算的 `binding`。发布和回滚还须本人确认 |
| `GET /threads/:id/releases/:deliveryId/test` | 核对实际部署代次，仅返回当前获准的模拟测试效果 |
| `GET /checkpoints`、`POST /threads/:id/checkpoints/brand` | 指定人员查看联名项目待办并核对本次部署，不能读取原对话和补丁 |
| `/tasks/:id` 及其子路径 | 保留按轮次执行的范围确认、修订、补证、停止和本地 PR 流程。交付必须针对本对话当前候选。旧单次样本在「演示与测试」 |

## 1. 谁在决定什么

米娅昨天把活动页 V1 提交测试，今天先追问库存含义，再要求调整文案。此时 V1 可以仍在共享测试环境，V2 刚在工作区生成，线上运行的可能是另一个任务的版本。一次答复、本轮工作、候选版本、环境中的实际版本和使用者是否关闭任务，需要分别记录。

| 对象 | 回答的问题 | 身份与范围 |
| --- | --- | --- |
| `Task` | 谁在跟进哪件事，是否仍然开放 | 归属项目和发起人。贯穿讨论、返工、多次交付和观察，只有发起人主动关闭 |
| `Message` | 谁说了什么，当时在谈哪一版 | 保存来源、顺序、内容与可见引用。提问、建议和事实回执分开 |
| `Run` | 某次明确委托推进到哪一步 | 每轮调查、修改或交付有独立进度。普通讨论可以只有消息 |
| `TaskRevision` / `Attempt` | 核对过哪个目标与基线，具体执行过几次 | 修订固定本次工作要求，执行尝试绑定指定修订。未派单可没有尝试 |
| `CandidateVersion` | 可审阅的代码具体是哪一份 | 由宿主核实基线与实际变更后产生。V1、V2 在每项任务内编号，内容不可覆盖 |
| `AccessDecision` / `PermissionManifest` | 能否做，实际委托哪些能力 | 授权决定覆盖请求的各个子目标。只有可执行部分生成清单 |
| `ProjectContextSnapshot` | 评审时了解哪些项目事实 | 绑定项目、服务、环境、时点和允许用途，保留每个值的来源及可见范围 |
| `Review` / `RiskHold` | 哪个阶段、哪个具体动作需要继续、补证或暂停 | 一次评审可影响当前或后续步骤。暂停由控制面记录，不能由模型改写 |
| `TechnicalDecision` | 谁在看到本次预警后手动做了什么决定 | 绑定自然人、当前裁决权限和具体暂停。不可委托给 Agent |
| `Handoff` | 需要谁另行接手 | 接手人用自己的授权建立关联任务或登记外部处理结果 |
| `ProjectWorkflow` | 这个项目允许哪些下一步 | 定义流程版本、动作顺序、所需能力与检查，不能赋权或豁免技术评审 |
| `Delivery` | 谁把哪个版本交到哪里，实际结果如何 | 一项确定动作一份记录。PR 与模拟提测、上线、回滚的结果分开 |
| `EnvironmentState` | 项目的模拟环境现在指向什么 | 按项目和环境保存当前版本、代次及来源回执。企业实际生产状态不在模拟环境内 |

### 1.1 标识与角色

- 示例 TypeScript 使用字符串标识。建议持久化使用 UUID，时间戳使用 UTC，在接口中传带时区的 ISO 8601 字符串。统计自然日另记业务时区。金额保留币种、口径和单位，使用十进制定点值。
- 项目属于一个企业。会话确定企业和实际主体。每次操作核对企业、项目、目标对象之间的归属。即使首版一套部署只服务一家企业，也要隔离项目与角色。
- 工作 Agent、评审服务、指标提供方和 Runner 使用各自的受限身份。Runner 在同一进程内分模块准备工作区和交付，分阶段取得权限。审计同时保留人、服务和委托关系。项目管理员、技术责任人、仓库负责人和测试人员的权限分别授予。
- 引擎标识 `engine` 来自企业批准的适配器登记表，取值示例为 `opencode`、`claude-code`、`codex`。工作与评审各有配置、身份和版本，可使用同一家供应商。独立性来自职责和权限的分离。
- `taskId` 贯穿整件事。`messageId` 标识一条消息，`runId` 标识一轮受控工作。一次追加说明不一定改变工作范围。修订 `revisionId` 关联发起人明确提交的要求，同版重新执行只换 `attemptId`。
- 原生工作会话绑定整件事。按本机命名取 `threads.id`（`threadId`），不能误取一轮执行的 `tasks.id`。`agentSessionRef` 是内部绑定引用，与网页登录、Runner 的 WSS `sessionId`、引擎返回的原生 ID 分开。浏览器无需提供或持有原生 ID。
- `candidateId` 标识不可变候选，不能用“最新”、分支名或列表下标代替。`deliveryId` 标识一次交付，重复核对同一动作保留原标识。展示 V2 时同时注明所属任务。
- `expectedRevision` 是被操作记录的并发版本号。`generation` 是环境每次实际切换后递增的代次。二者与需求修订和 V2 均无换算关系。关联和有效暂停由服务端还原，客户端省略标识不会解除限制。

### 1.2 权限、风险和交付枚举

```ts
type AccessDecision = "ALLOW" | "PARTIAL_ALLOW" | "ESCALATE_COLLAB" | "DENY"
type ReviewStage = "PLAN" | "CHANGE"
type RiskDecision = "PROCEED" | "VERIFY" | "PAUSE"
type TechnicalDecision = "APPROVE" | "REVISE" | "REJECT"
type HandoffStatus = "DRAFT" | "SENT" | "ACCEPTED" | "DECLINED" | "DONE" | "WITHDRAWN"
type TaskStatus = "OPEN" | "CLOSED"
type RunStatus =
  | "CREATED" | "REVIEWING" | "QUEUED" | "DISPATCHED" | "RUNNING" | "CHECKING"
  | "AWAITING_SCOPE" | "AWAITING_REVISION" | "WAITING_EVIDENCE" | "PAUSED" | "READY" | "DELIVERING"
  | "COMPLETED" | "ESCALATED" | "BLOCKED" | "FAILED" | "CANCELLED"
type TargetAction = "EXECUTE" | "DELIVER"
type DeliveryKind = "REPORT" | "PREVIEW" | "PATCH" | "PR"
  | "DEPLOY_TEST" | "PUBLISH" | "ROLLBACK"
type DeliveryStatus = "PENDING" | "SUCCEEDED" | "FAILED" | "UNKNOWN" | "CANCELLED"
```

`PLAN` 关注获准计划，`CHANGE` 依据实际产物和验证证据判断。`EXECUTE` 对应授权内的隔离调查、开发或检查。`DELIVER` 还要指定交付种类、版本、目标和影响范围。例如技术暂停可以限制模拟上线，同时允许独立的安全预览。M5 只有模拟环境动作，不合并主干，不触发真实部署、放量、回滚或生产工具。

### 1.3 能力与资产

建议首版以少量明确能力配合资源范围表达授权，显示名称可本地化。角色是一组授予记录，任何组合都不能覆盖明确拒绝项。

| 能力示例 | 限定范围与用途 |
| --- | --- |
| `task:create`、`task:observe` | 发起任务，或观摩显式开放的任务进度。无默认的完整对话查看权 |
| `repo:read`、`repo:write_draft` | 按模块、路径、仓库和基线区分可读、可在隔离副本写草稿 |
| `repo:read_history` | 仅与整仓读取权限同时具备时可为工作区提供真实历史。与可写范围、交付权限分开 |
| `ci:run_test`、`tool:invoke` | 在项目开发环境运行测试和研发工具。查询开发测试数据与写入专属测试范围分别授权，运行测试本身不授予数据访问权 |
| `artifact:view`、`git:create_pr` | 查看获准种类和范围的产物，或由 Runner 的交付模块推送特性分支并创建 PR |
| `mock:deploy_test`、`mock:publish`、`mock:rollback` | 分别授予项目指定模拟环境的提测、发布、回滚能力。任一能力都不能代替其他能力、签发真实部署或裁决风险 |
| `evidence:submit` | 提交验证材料，补证本身不能解除技术暂停 |
| `review:decide` | 由企业授予个人，允许在指定项目和服务内手动裁决。默认处理他人任务 |
| `review:decide_own` | 企业明确授予少数人的附加例外。仅与同范围的 `review:decide` 同时有效时可处理本人发起的任务 |
| `context:maintain`、`context:read`、`audit:read`、`project:manage` | 分开管理项目、维护资料、读取获准指标或审计信息 |
| `review:metrics_read` | 仅评审服务按策略读取获准汇总指标，不出现在工作清单中 |

两项裁决权限均不可委托。由服务身份、委托会话或工作工具发起的调用，不能凭所代表的人具有裁决权而批准。授权源中的通用委托标记不能覆盖这条约束。权限名称和具体授权存储方式为建议。

资产可为模块、代码路径、接口、工具、服务、指标、环境或交付目标。保留 `L1_PUBLIC`、`L2_INTERNAL`、`L3_CORE`、`L4_CONFIDENTIAL` 敏感度标签帮助管理员维护规则。标签本身不赋权。核心区读写要按资产分别确认，不允许用项目内“资深开发”标签推断。授权来源、委托上限、有效期、受影响服务责任人及可公开程度分别登记。新增未确认资产不自动并入可读或可写范围。

目录树与 `CODEOWNERS` 可生成路径和维护人草稿。企业确认归属后再显式配置授权，维护人不自动成为技术裁决人。

## 2. 任务、交接与交付的生命周期

**任务与消息（M4）。** 发起人选项目，发送第一条自然语言消息，创建 `OPEN` 任务。可以先讨论，不必预选任务类型、基线或交付目标。模拟工作 Agent 只对登记样例给出可复现答复。识别不了时说明限制并请用户澄清，不把猜测当作操作依据。

| 对话中的意图 | 记录与动作 | 不产生的效果 |
| --- | --- | --- |
| 「如果加缓存呢？先聊聊」 | 追加问题和答复，仅用当前获准的已有上下文 | 无需启动执行、生成补丁或更换已测版本 |
| 「查一下什么时候引入的，别改」 | 查仓库需创建只读 Run，生成本轮请求修订和授权。引用指定基线或获准候选 | 不改变当前候选，不因读不到历史而猜测 |
| 「在上一版上只改文案」 | 确定父候选、范围及约束，创建修改 Run。即使无人退回，发起人也可要求再次修改 | 旧检查与旧批准不会自动适用于新内容 |
| 「这版上线」「撤回来」 | 解析为和按钮相同的动作提议。版本、目标或含义不清先询问。发布与回滚必须展示具体目标并由本人确认 | 文本、Agent 答复或聊天记录都不构成正式回执或人工裁决 |

**跨轮恢复。** 构造上下文时按本次身份、用途与权限读取仍可见的消息、最新已确认范围、保留约束、撤回或否定的选项、候选及证据引用、待处理事项。摘要附来源和覆盖到的消息序号，冲突或缺失时澄清。外部反馈注明来源和适用版本，不能冒充检查通过。权限变化后重新裁剪，不能从摘要或链接取回已无权读取的内容。评审意见交给发起人，不自动作为工作 Agent 的新指令。

**工作会话。** 首次调用时创建，后续按[适配器契约](03-ADAPTER-AND-RUNNER.md#71-工作-agent-会话适配)恢复。新轮次、候选变更、提测和取消本轮都不自动改变绑定。旧绑定的迟到消息不能推进新工作。本机在读取范围发生变化后隔离旧会话，下一条获准的用户消息从空白上下文开始，原任务限制仍生效。后续支持主动切换引擎时，先核对未完请求，再按当前授权交接仍有效的上下文。

**会话状态与任务状态分开。** 按[回收策略](../decisions/2026-12-17-agent-sessions.md#工作会话的生命周期)管理 `ACTIVE`（活跃）、`DORMANT`（休眠）和 `EXPIRED`（已过期）。空闲满 7 天的提醒不另设状态。以最近一次用户实际调用工作 Agent 结束的时间为起点。查看历史、重复提交、后台轮询和等待测试不刷新时间。没有原生绑定的任务不启动这套计时。

到期判定与新请求受理按任务串行核对。执行中或结果未知时先核对，不能误删正在使用的会话。已到期的绑定即使尚未清理也不能再用。所有会触发工作 Agent 的入口（含修订、范围确认和重试）都要检查过期状态，防止旧页面绕过。过期任务仍可为 `OPEN`，可回看、核对遗留操作、按原条件处理已有成果和主动关闭。

**并发与等待。** 等待跨轮反馈的任务不占用常驻沙箱。会话有效时可在原对话追问、查看历史、提出替代方案。一个任务同时最多一个活跃工作区执行尝试。新命令与正在修改或交付的对象冲突时，提示等待或停止并核对，不静默覆盖、不在旧基线上自动排队执行。后来的只读结果不取代正在等待的修订、交付或预警。原生问题答复和本轮追加指令绑定正在处理的请求，[交互契约](06-WORK-AGENT-ADAPTER.md#6-中途交互和异常)要求逐次核验。显式安排的下轮消息在重新受理前不进入原生历史，也不会创建 `QUEUED` 执行。

**关闭与继续。** 取消本轮只停止这次工作，`Task` 保持 `OPEN`。发起人可在查清问题、放弃方案或观察满意时主动关闭，无需 PR 或发布记录。若有执行中、派单待撤销或交付结果未知的动作，先停止或等完成，核对实际效果再关闭。关闭时终止未生效的后续指令，保留暂停、拒绝、已发送交接、已发生的效果与证据。不会代收件人撤销或结束其工作。

关闭后原任务只读，停用原生会话绑定，不能用旧页面继续派单、批准或发布。关联交接的独立进展仍可按权限查看。

**新开关联对话。** 发起人可以关联同项目内本人已关闭的任务，也可以直接关联工作会话已过期的开放任务。原任务状态不变。新任务保留查看原任务的入口，延续适用的限制，重验身份、权限、基线及风险，不继承凭据、提测资格或旧批准。过期后由用户重新描述需求，新工作会话不自动注入旧消息或摘要。过期来源及其后续关联任务首次取代码时核实 `main` 的最新提交并固定其 SHA，不带旧 `parentCandidate`、补丁或分支。此后续改按 2.4 处理。

### 2.1 单轮流程的状态迁移

将原单轮演示的任务状态用于 `RunStatus`。控制面按记录版本串行核验迁移。承接已核验候选的交付 Run 引用其来源修订，通过授权和评审后可以直接检查交付条件，不要求重复修改文件。原工作 Run 结束后仍可基于同一候选发起不同的合法动作。

| 当前状态 | 允许的下一步 | 条件 |
| --- | --- | --- |
| `CREATED` | `REVIEWING` | 固定请求和计划版本，加载当前授权 |
| `REVIEWING` | `AWAITING_SCOPE`、`ESCALATED`、`BLOCKED`、`WAITING_EVIDENCE`、`PAUSED`、`QUEUED`、`CHECKING` | 核对授权与方案。需要工作区才排队，已具备产物可直接核验 |
| `AWAITING_SCOPE` | `REVIEWING`、`ESCALATED` | 不派单。发起人明确独立目标或依赖落实后重新核对。全部工作交给他人时结束本轮流程，交接另确认 |
| `QUEUED` | `DISPATCHED`、`REVIEWING`、`PAUSED` | 新尝试派单、条件变化后重审或命中有效暂停 |
| `DISPATCHED` | `RUNNING`、`QUEUED`、`WAITING_EVIDENCE`、`PAUSED` | 启动确认或停止派单。仅在确认旧尝试从未启动且已撤销时直接重排 |
| `RUNNING` | `CHECKING`、`WAITING_EVIDENCE`、`PAUSED` | 收到完整产物和证据，或需先停止受影响的尝试，等待补证或裁决 |
| `CHECKING` | `WAITING_EVIDENCE`、`PAUSED`、`BLOCKED`、`READY`、`REVIEWING`、`COMPLETED` | 核对产物、检查与适用的 `CHANGE` 结论。只读已答复或本轮只需形成候选可结束 |
| `WAITING_EVIDENCE` | `REVIEWING`、`CHECKING`、`PAUSED` | 按保存的阶段补证重评，发现重大风险时转技术复核 |
| `PAUSED` | `REVIEWING`、`CHECKING`、`AWAITING_REVISION`、`BLOCKED` | 等待有权人。批准后核对原步骤，退回后等待发起人决定，拒绝后终止。仍有其他有效暂停时不放行 |
| `AWAITING_REVISION` | `REVIEWING`、`PAUSED`、`CANCELLED` | 仅发起人可提交修订、携证请求复核或取消。任何评审意见都不自动触发工作 Agent |
| `READY` | `DELIVERING`、`CHECKING`、`REVIEWING`、`PAUSED`、`COMPLETED` | 达到本轮条件可结束。已明确请求的交付还要重验版本、授权和本人确认 |
| `DELIVERING` | `COMPLETED`、`WAITING_EVIDENCE`、`PAUSED`、`BLOCKED` | 交付事实核对完成，或执行下一步前发现需要补证、暂停或阻断 |

- `PARTIAL_ALLOW` 时，记录用户确认的获准子目标和计划版本。若拆分可能改变交付含义，展示依赖提醒，建议先落实受限部分。等待说明时进入 `AWAITING_SCOPE`，不派单。用户已说明可独立完成的部分可进入方案评审。交接草稿是否发送单独确认。
- `COMPLETED`、`ESCALATED`、`BLOCKED`、`FAILED`、`CANCELLED` 是本轮流程的终态。技术否决和硬性拒绝用不同原因码。`ESCALATED` 只表示原请求不执行，草稿是否已发送看 `HandoffStatus`。部分放行任务和协作请求各走各的进度。
- 不可恢复且效果已知的异常进入 `FAILED`。允许取消时先撤销尚未生效的动作，核对已发生的效果后进入 `CANCELLED`。交付结果不明时留在 `DELIVERING` 并标为待核对，不自动重推。已发生的部分效果需单独披露。
- 所有尚未生效的动作都受当前授权、有效暂停和必要证据约束。紧急撤权或暂停优先制止动作，确认当前尝试停止后再迁移状态。授权失效的非终态可转 `BLOCKED`。旧结果不得复活已取消、失效或被替代的尝试。
- 补证或裁决后若需再次运行，回到 `REVIEWING`，核准后签发新的 `attemptId`。已有合格产物只需复核时回到 `CHECKING`。同一交付部分完成后继续，复用原 `deliveryId`，只对未完成的步骤签发新指令。
- `VERIFY`、`PAUSE` 仅改变受影响的 Run 和动作，不阻断讨论。回到审核或检查阶段时核对仍有效的暂停，不能因补证、重派或新模型结论消除已有暂停。评审调用失败有单独故障记录，不伪造三种业务结论之一。

### 2.2 从自动化转到人工裁决

1. **先停后报。** 核验 `PAUSE` 后，持久化 `RiskHold`，绑定项目、受影响服务、发起人、方案或产物摘要、目标动作、影响范围、环境、证据和版本。阻止相应派单、继续执行或交付，生成待办并通知有权人员。通知失败不改变暂停。没有待办领取人时由企业补齐，管理员和供应方均不能自动代批。
2. **只接受人对本次预警的明确操作。** 用户进入裁决界面查看当前版本的影响、依据和未知项，手动选择处置。服务端校验交互主体、对应预警和版本、服务范围及当前权限。裁决人等于任务发起人时还要检查 `review:decide_own`。不能靠正文声称“本人同意”、预填的通用授权、工具请求或传入用户 ID 证明本人已操作。具体的人机确认方式待接入企业身份系统时验证。
3. **裁决留痕。** 记录暂停标识与版本、实际人员、授权来源和版本、是否使用本人任务例外、决定、理由、范围及时点。重复请求幂等，同一暂停的每个版本只接受一次有效裁决。多项风险逐项核对，某人的决定只能覆盖其有权处理的部分。

| 人工决定 | 后续行为 |
| --- | --- |
| `APPROVE` | 只解除指定版本和范围的这项暂停。回到相应阶段核对当前授权、其他暂停与交付条件。相同证据下已裁决的同一风险不重复索要批准。记录批准本身不推送代码 |
| `REVISE` | 记录给任务发起人的技术意见，进入 `AWAITING_REVISION`。保持原限制，不给 Agent 发送指令，不创建执行尝试 |
| `REJECT` | 拒绝原方案，受阻 Run 记 `BLOCKED`。保留原因与关联记录，禁止用旧版本或新尝试继续交付被拒方案 |

**退回后的四种选择。** 发起人可以采纳意见或换个方案，两者都须本人明确提交修订说明。等待修订的 Run 增加新的 `revisionId`，关联原预警并回到 `REVIEWING`，不复活旧尝试。发起人也可为原方案补证并显式请求复核，更新裁决待办版本并回到 `PAUSED`，不产生代码修订。决定放弃时可取消本轮，保留历史。

**避免暂停挡住修订。** 原方案仍受限。修订后允许授权内的独立工作，原受阻步骤仍需人工确认。若暂停的是 `EXECUTE`，新方案经 `PLAN` 后在执行前回到 `PAUSED`。若暂停的是 `DELIVER`，可先修改和验证，修订版经 `CHANGE` 后在交付前回到 `PAUSED`。有权人看到同一预警下的新版本待办再裁决。重评为 `PROCEED` 不自动解除暂停。

**范围限于本任务和明确关联的修订。** 补证、模型改判、超时、重连、重试和更换引擎均不构成人工决定。批准不扩大到新范围。独立新任务照常核对权限与风险，首版不自动检索其他任务的暂停或拒绝记录。

### 2.3 协作与交付

交接请求由发起人确认后从 `DRAFT` 进入 `SENT`，接收人可接手或退回，发起人可在对方接手前撤回。接收人用自己的身份和权限发起关联任务，或记录有效外部结果后结案。向原发起人反馈可见进展，不能转让凭据或复用越界补丁。

交付记录以目标、版本和结果为准。若推送特性分支后创建 PR 失败，保留已推送事实，核对后只补未完成步骤。企业后续的合并、测试或发布不改写该次交付结果。企业提供的观测经核实后可作为后续评审依据。模拟动作的回执单独标记，不能充当真实环境证据。

### 2.4 从修订到候选版本（M4）

1. **固定输入。** 修改时记录发起人本轮要求、已确认约束、基线提交和可选父候选。续改先核对读取及写入范围，再从固定基线和已核验的父版本恢复工作内容。缺材料、基线变动或权限收窄导致无法安全恢复时，说明缺口并重新确认，不悄悄从空白或最新分支开始。
2. **核对实际变化。** 宿主比较相对父版的本轮差异，以及相对固定基线的累计差异。确认来源、完整性与范围后，内容有变化才生成不可变的 `CandidateVersion`。只读、空修改、重新检查和重复回执都不递增 V 编号。越界或不可信产物隔离。形成候选前失败、停止或结果迟到，均不得替换当前版本。
3. **记录验证。** 可自动验证的行为保留 TDD 证据，包括预期失败、修复后通过、回归范围与退出结果。样式改动可记录预览与人工待看项。区分通过、失败、未运行和无法验证。必要检查未满足可展示获准差异与原因，不能交付。工作 Agent 的文字总结不等于实际运行证据。
4. **按版判断。** 新候选从开发中开始。门槛核对当前版本、累计差异、目标动作、影响范围及当下授权。V1 的提测与评审记录保留在 V1。V2 不复用 V1 的放行。若仅补充证据或调整目标人群而内容未改，不造空版本，但受影响的判断及操作确认须重验。原交付暂停沿关联修订继续有效。

例如调查请求 R1 查清现状，R2 第一次修改产生 V1。随后讨论三轮都没有新改动，V1 仍是当前候选。再次委托修改时才出现 R3，基于 V1 的改动形成 V2，V1 的测试记录仍可查看。

### 2.5 项目流程与模拟交付（M5）

项目选择一个带版本的有序流程。默认活动页走「模拟提测 → 模拟上线」，普通项目不设测试部门会签。可在两步之间插入一个项目指定人员确认的检查点，例如品牌验收。该确认绑定检查点、流程版本和候选，退回后可解释或修订。PR 型项目沿用特性分支与 PR，不要求模拟上线。回滚只针对已有的线上记录，按需单独发起。

M5 先用固定配置样例，只引用登记的能力、目标和通过依据。项目成员不能通过消息增删环节，配置本身不授予执行权。提测、上线和回滚由控制面的隔离模拟适配器处理，仅改变本机模拟环境记录。无真实凭据、脚本执行、外部网络调用或 Runner 推送指令。各处明确标为模拟。

**先定位，再确认。** 按钮与自然语言共用同一处理。收到明确的提测要求时可直接核验。要求发布或回滚时，先返回确认内容，绑定本人、项目、动作、候选与摘要、流程版本、目标和相关环境代次。若缺步骤，指出下一步，不代为补做。收到确认及实际生效前均核对当前权限、项目规则、候选、必要证据、风险与环境。条件已变则拒绝旧确认，不能将原意套到新版。技术裁决不替代操作确认。

| 动作 | 操作前核对 | 仅在成功回执后记录 |
| --- | --- | --- |
| `PR` | 当前候选、分支、基线和 PR 正文，按 [03](03-ADAPTER-AND-RUNNER.md) 分两步重验 | 本机分支和模拟 PR 引用。不据此推断提测或发布 |
| `DEPLOY_TEST` | 当前候选、模拟提测权、必要检查、适用评审及共享环境代次。覆盖其他版本先说明影响 | 测试环境指向该候选。本版测试入口关联这次提测记录，不认定人工验收通过 |
| `PUBLISH` | 当前候选与实际测试版本及代次一致，满足配置的检查点、权限和评审。本人核对测试效果、当前线上与目标后一次确认 | 对应测试记录、确认人、替换前后版本和新线上代次。自验不代替必要补证或裁决 |
| `ROLLBACK` | 核对当前线上来源及代次。默认选择同项目同环境先前成功发布、仍可用且有权恢复的上一不同版本。展示影响并单独确认，独立检查风险与回滚权 | 新增回滚记录，模拟线上指向目标。保留所有发布、测试、当前工作草稿及原记录，不自动逆转数据或重新发布 |

**共用环境。** 按项目和环境各维护一个当前指向。每次成功部署或回滚递增 `generation`，即使同一内容再次部署，也不能用旧页面验收。重复投递同一动作不递增。发布同时核对测试与线上。发现变化立即停止，展示当前可见事实，测试版本被覆盖时要求重新提测。没有可用且获准的历史版本时不提供回滚，不能将仅提测过的草稿当成恢复目标。

**效果核对。** `PENDING` 只表示已受理，收到对应目标与版本的成功回执才记 `SUCCEEDED`。明确失败记 `FAILED`，确认未生效的取消记 `CANCELLED`。回执丢失或无法证明效果时记 `UNKNOWN`，按原 `deliveryId` 查询适配器的实际记录，阻止同目标的冲突操作。仅查询不会重放动作。已发生则补记原结果，即使后来又被替换也不覆盖更新的代次。确认未发生才可重验条件后重试。旧授权、旧确认或更新前的候选不能复用。

**工作台进展是按当前候选计算的视图。** 纯讨论或只读且无候选时显示无改动。新候选显示「开发中 · 未测试」。只有共享测试环境与当前版本完整匹配才进入「测试中」。在模拟线上显示「已上线」。若同时在两处，优先显示线上进展，分别列出两处版本。被覆盖、回滚或结果未知时明确标出实际变化或待核对，不用历史最高阶段代替现状。权限、必要检查、暂停和用户是否关闭另列，不能从进展文字推导可执行操作。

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
  runId: string
  revisionId: string
  stage: ReviewStage
  action: TargetAction
  deliveryKind?: DeliveryKind
  candidateId?: string
  workflowVersion?: string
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
- 对 `DELIVER` 必填交付种类。PR 及模拟环境操作还须绑定项目流程版本和具体候选。回滚同时绑定恢复目标和当前线上来源，按两者之间的实际变动评估。早期方案预警可先绑定计划与受限动作，出现实际候选后另作核验。测试环境的批准不能转作上线批准。
- `scopeHash` 绑定原授权范围及允许用途。负责人、实际受影响资产、证据有效性与策略由服务端核验。一次 AI 调用可以建议多项发现，控制面按目标动作与范围分别记录结论。
- `VERIFY` 需列明要补什么、影响哪个动作。`PAUSE` 需给出可核实的依据、影响及责任服务。`publicSummary` 是展示前仍须校验的候选摘要。内部依据和对外展示分别保存，禁止泄露受限数字或凭据。
- 无效响应、超时和失败记评审尝试，不生成有效结论。相同目标与证据的重试幂等。新证据建立新记录，并引用被替代的评审。

模型给出的 `ReviewCandidateOutput` 仅为候选。控制面依据本次项目快照、实际变更和验证记录核对 `factRefs` 的归属、版本和适用性，区分事实与推断，再保存 `ReviewResult`。真实的日活引用仍不能证明峰值并发。关键变更未覆盖时不能静默通过。候选输出结构、跨文件审查与大 Diff 的具体处理方式留到评审阶段验证。

### 3.3 执行权限清单

以下路径字段是候选表达。先验证基本模块可见范围、允许修改和交付的部分。M1 使用目录级边界与独立差异核验，更细的通配符支持程度由试点决定，不能把仅在交付时检查的限制描述为执行期已隔离。

```ts
interface PermissionManifest {
  version: string
  taskId: string
  runId: string
  revisionId: string
  attemptId: string
  projectId: string
  actorId: string
  engine: string
  agentSessionRef?: string // 真实引擎接入时由控制面预分配并签入，原生 ID 可稍后取得
  baseCommitSha: string
  parentCandidate?: { id: string, digest: string }
  scopeHash: string
  policyVersion: string
  issuedAt: string
  expiresAt: string
  git: {
    historyMode: "full" | "snapshot"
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

`historyMode` 与 `workspaceMode` 独立。整仓可读、企业允许委托读取历史且无禁读部分时优先 `full`，否则 `snapshot` 只提供获准文件。两种模式都以宿主保存的不可变基线为准。续改或检查既有候选时必填 `parentCandidate`。节点不识别新版清单、父版本摘要不符或要求的历史不可用时停止并说明原因。

清单只存可委托的权限与引用，排除两项人工裁决能力，不放密钥、令牌、完整项目画像、发起人原始附件或评审 MCP。开发测试资源按本轮获准的项目、目标环境、数据范围和用途解析，复用容器或接续会话都不能续用旧授权。控制面按版本固定的规范化编码签名，签名输入绑定用途、算法、密钥标识和除签名值外的全部字段，Runner 使用登记的公钥验签。本机使用 Ed25519，生产密钥托管和轮换方案待选型。M1 对清单和一次性交付指令分别验签，其他调度消息核验认证会话、目标绑定与时效，详见 [03 · 执行面](03-ADAPTER-AND-RUNNER.md)。

`readonly` 或无可写范围时禁止推送和 PR。`allowCreatePr` 仅表明本次允许申请交付，只有此时才填指定特性分支。实际交付另签一次性指令。工作区路径按[授权编译规则](02-HARNESS-AND-SECURITY.md)匹配，空允许列表代表无权限。

### 3.4 事件协议

```ts
interface NormalizedTaskEvent {
  requestId?: string
  attemptId?: string
  taskId: string
  runId?: string
  revisionId?: string
  candidateId?: string
  deliveryId?: string
  seq: number
  stage: "TASK" | "MESSAGE" | "ACCESS" | "REVIEW" | "EXECUTION" | "CHECK" | "HANDOFF" | "DELIVERY"
  eventType: string
  payload: Record<string, unknown>
  occurredAt: string
}
```

控制面在持久化时分配任务内递增的 `seq`。纯对话、创建与关闭不要求有修订。运行事件必带 `runId` 和相关修订，执行事件另带 `attemptId`，交付事件带 `deliveryId` 和适用的候选标识。[工作 AI 事件](06-WORK-AGENT-ADAPTER.md#5-统一返回事件)按 `(requestId, eventSeq)` 去重，纯讨论也能核对。Runner 执行事件用 `(attemptId, localSeq)` 独立去重。下列为建议事件，`payload` 按类型白名单校验，不接受任意日志对象。

| 阶段 | 事件示例 | 可发布字段示例 |
| --- | --- | --- |
| `TASK`、`MESSAGE` | `task_opened`、`message_added`、`run_finished`、`task_closed` | 消息引用、来源、本轮结果或发起人关闭时间 |
| `ACCESS` | `access_decided`、`scope_changed`、`scope_confirmed`、`revision_submitted` | 授权结果、获准目标摘要、交接引用 |
| `REVIEW` | `review_completed`、`hold_opened`、`hold_notified`、`hold_viewed`、`hold_decided`、`evidence_needed` | 阶段、受影响动作、结论、可见理由、待办引用 |
| `EXECUTION` | `attempt_started`、`progress`、`attempt_finished` | 阶段、工具类别、结果码、耗时、经检查的进展摘要 |
| `CHECK` | `artifact_checked`、`candidate_created` | 通过或隔离、允许说明的原因码、候选及可审阅的变更引用 |
| `HANDOFF` | `handoff_changed` | 提案标识、状态、可见的关联结果 |
| `DELIVERY` | `delivery_changed`、`environment_changed` | 动作种类、是否模拟、结果、获准的环境状态与代次 |

SSE 的 `id` 采用任务 `seq`。读者按当前权限取得过滤后的序列，因过滤出现缺号不表示丢包。`Last-Event-ID` 只作本任务游标。游标过旧则重新授权并加载快照，撤权立即关闭受影响订阅。某轮结束不终止打开的对话。共享环境被其他任务更新时，相关视图刷新代次与可用动作，不泄露其他任务的私有信息。

## 4. 建议持久化结构

以下按职责列出逻辑对象，允许在满足一致性约束时合并存储。实体默认有 `id`、租户范围、创建时间和来源身份，可修改记录带并发版本。项目数据使用包含租户和项目的外键或等价约束。`*_ref` 指向同一授权域的受控对象。

| 对象 | 关键字段与关系 | 一致性要求 |
| --- | --- | --- |
| `users`、`projects` | 外部主体标识、状态。仓库引用、默认基线、允许引擎、授权来源与策略版本 | 企业内外部身份唯一。停用即时影响后续访问 |
| `role_bindings`、`asset_rules` | 主体、能力、可委托标记、对象范围、拒绝项、来源版本、有效期。资产类型、分类与负责人 | 一人可有多个范围，不用单个角色覆盖。候选归属与已确认归属分开 |
| `security_policies`、`runner_nodes` | 版本、内容摘要、启用时间。节点身份引用、适配器版本、容量、租约、心跳 | 历史规则可追溯。节点登记能力与实际允许范围取交集 |
| `asset_imports` | 项目、仓库、固定提交、导入人、草稿版本、目录及归属冲突、确认结果 | 只读草稿无授权效果，重复确认不重复应用 |
| `tasks` | 发起人、安全标题、开放状态、最近活动时间、当前候选、显式来源任务、关闭人及时间 | 关闭与轮次终态独立。只有发起人能关闭，写入时重验状态 |
| `messages` | 任务、序号、作者与来源、正文引用、可见范围、关联消息、轮次或版本 | 原文与对外摘要分开。客户端消息标识去重，修改已发要求通过追加消息完成 |
| `agent_sessions` | 绑定引用、所属对话、引擎会话 ID、历史可见范围摘要、最近使用时间、停用原因、停用及清理时间。主体和项目从 `threads` 核对。状态和预计过期时间按需计算 | 每任务最多一个有效绑定。停用后保留审计关联。真实接入时另记引擎、隔离存储位置和同步进度 |
| `mock_agent_sessions` | 本地适配器的独立记录，按会话 ID、绑定和对话核对，保存轮数及上一条消息引用 | 不复制消息正文。清理只针对匹配记录，不级联删除网页历史、产物和交付记录 |
| `runs`、`task_revisions`、`task_attempts` | 轮次的触发消息或操作、进度、当前修订。修订含父修订、父候选、基线、目标、指令与原预警关联。尝试记录节点、清单及终止原因 | 每任务最多一个活动工作区尝试。交付轮引用来源修订，不伪造新的工作区尝试。旧尝试不能推进新版本 |
| `candidate_versions` | 所属任务、序号、来源轮次/修订/尝试、父候选、基线、累计补丁引用和摘要、产物摘要 | `(task_id, ordinal)` 唯一。按来源尝试去重，核对预期父候选后才推进当前指向 |
| `access_decisions` | 任务、目标摘要、主体、判定、范围确认、策略版本和原因 | 按版本追加，不覆盖原授权 |
| `metric_sources`、`project_metrics` | 来源、权限与用途、定义版本、来源事件标识、度量和时效 | 同来源事件重复导入幂等，冲突保留各版本 |
| `context_snapshots`、`metric_reads` | 评审、指标版本、约束版本、采纳理由与摘要。查询主体、用途、范围、结果码 | 快照不可就地改写，失败与拒绝也记录，不留原始查询凭据 |
| `reviews`、`risk_holds`、`technical_decisions` | 目标、证据、模型与策略版本、结论。暂停关联服务、范围、预警送达与查看情况。人工裁决人、权限版本、本人任务例外、动作、理由、时效 | 每次有效裁决核对当前暂停版本。并发处理只接受一次，旧记录保留 |
| `handoffs` | 原任务、发起人、接手人、目的、内容引用、状态、关联结果 | 草稿私有，确认发送时检查内容与接收者 |
| `artifacts`、`evidence` | 类型、对象摘要、版本、环境、来源、检查状态、访问策略、保留期限 | 隔离材料不可用作正常交付。验证材料绑定对应版本 |
| `project_workflows`、`checkpoint_results` | 项目、流程版本、有序动作与权限、可选检查点。确认人、目标候选、结果和时间 | 变更流程后重新核对下一步。检查点不能代替技术裁决 |
| `deliveries` | 任务、轮次、来源修订与尝试、动作、是否模拟、流程版本、候选、目标、预期环境代次、前置交付引用、本人确认、状态及回执 | `deliveryId` 唯一。发布关联提测记录，回滚关联当前与目标发布记录。只允许一次预期效果，未知时先核对 |
| `mock_environments`、`mock_receipts` | 项目、环境、当前候选、代次、来源交付。回执记录动作、交付标识、前后版本与代次、结果和时间 | 每项目每环境一个当前指向。模拟适配器按交付标识去重，在同一事务核验代次、切换并保存回执。回复丢失仍可查 |
| `task_events`、`audit_log` | 阶段、序号、事件类型和摘要。主体、动作、对象、依据引用、结果码和时间 | `(task_id, seq)` 唯一。决策与事件在同一事务落库，受控审计与可展示事件分开 |

按项目与更新时间查询任务，按任务、修订和受阻动作核对暂停与裁决。原始材料与可见摘要分开保管。过期材料按企业规则清理，留下必要的决策元数据及清理记录，不凭摘要恢复已删除内容。

**M1 至 M3 数据衔接。** 迁移时保留任务与引用标识，原 `tasks.status` 映射到首个 Run，原任务默认开放，不能从历史的 `COMPLETED` 猜测用户已关闭。关联原修订、尝试、事件、预警、交接与交付，保留已显示的版本编号和来源。没有可核验产物时只展示原记录，不补造候选、消息、测试或上线回执。原签名按原协议核验，不重写历史载荷。活跃派单和未决交付先核对，不因迁移再次执行。验证存量任务可读、恢复幂等，再切换新写入。

## 5. 建议 HTTP 接口

以下为建议路径，省略前缀。本机现有 `/api` 路由和请求字段见[控制面实现](../../apps/control-plane/src/api.ts)，新增契约应兼容或显式迁移。主体取自认证上下文，参数中的用户标识不能充当调用者。写请求携带幂等键，修改已有对象携带预期版本。相同键同一意图重传只返回有权查看的原记录，相同键不同正文或提交过期版本返回冲突。未认证返回 401，无权操作返回 403，不应透露存在性的资源统一返回 404。异步请求返回 202 与可跟踪标识，不能以“收到”表示“已经完成”。

**本机工作 AI 接口。** 通过 `GET /api/agent-options` 获取当前项目默认选项，管理员通过 `GET/POST /api/admin/projects/:project/agent-settings` 查询与保存配置。`POST /api/agent-files` 登记材料，`GET /api/agent-files/:id` 核对授权后获取文件。`POST /api/threads` 和 `POST /api/threads/:id/messages` 可附 `fileIds`、`modelId`、`effortId`。`POST /api/threads/:id/agent-actions` 另核对 `version`、`requestId`、`operationId` 和操作参数，支持 `answer`、`steer`、`queue`、`withdraw`、`stop`、`forceStop`。见[请求处理](../../apps/control-plane/src/threads.ts)和[中途交互](../../apps/control-plane/src/agent-actions.ts)。

| 路径 | 输入和效果 |
| --- | --- |
| `GET /me` | 返回可见项目、角色与当前可委托能力摘要。仅本人可操作的技术裁决权限另列 |
| `GET /projects/:projectId/tasks` | 按项目、开放状态和最近活动分页列出可见任务与限制 |
| `POST /projects/:projectId/tasks` | 首条消息和可选附件引用、显式关联来源及[项目允许的模型与思考强度](06-WORK-AGENT-ADAPTER.md#31-项目级模型与思考强度)。由项目配置选取工作 AI，客户端不指定引擎或原生会话。按第 2 节核对来源归属、关闭或过期状态。原子创建任务和消息，无需填写场景编号或交付目标 |
| `GET /tasks/:taskId`、`GET /tasks/:taskId/events` | 分别返回当前授权快照和 SSE 事件。快照含任务状态、工作会话状态及预计过期时间、当前有效交互能力、本轮及待办、当前候选、测试和线上指向、下一步与受限原因 |
| `GET /tasks/:taskId/messages`、`POST /tasks/:taskId/messages` | 分页回看或向开放且会话未过期的任务追加 `clientMessageId, text` 与获准的附件引用。普通消息可选传 `modelId` 和 `effortId`，按当前项目重新核准。回答、插话及显式安排下轮需额外指明操作与目标，服务端验证归属和版本。返回消息标识，按意图区分答复、待澄清、受控 Run 或待确认动作 |
| `GET /tasks/:taskId/candidates/:candidateId` | 按权限返回该版来源、累计差异、相对前版差异、检查、未测项、评审与交付历史 |
| `POST /tasks/:taskId/scope` | 对指定 `runId` 的 `AWAITING_SCOPE`，发起人说明本版独立目标或等待依赖。确认范围不发送交接草稿 |
| `POST /tasks/:taskId/revisions` | 发起人显式修订，绑定目标轮次、父修订、适用的父候选、本人指令与预期版本。与对话中的修改委托共用同一处理。服务端核对关联限制，技术意见不能代替委托 |
| `POST /tasks/:taskId/cancel`、`POST /tasks/:taskId/close` | 前者指定 `runId` 取消本轮。后者由本人关闭整件事，存在未核对动作时返回原因和核对入口 |
| `GET /artifacts/:artifactId` | 按当前身份执行产物访问策略，不能凭 URL 越权 |
| `GET /handoffs`、`PATCH /handoffs/:id`、`POST /handoffs/:id/actions` | 列出待办与已发请求，编辑草稿，确认发送、接手、退回、撤回或登记结果 |
| `GET /reviews/:id`、`POST /reviews/:id/evidence` | 返回获准的评审依据。保留材料与来源。`VERIFY` 可补证重评。退回后由发起人明确请求复核时重新生成原方案的人工待办，单纯上传证据不派单也不放行 |
| `GET /holds`、`GET /holds/:id` | 查看获准的待办列表和本次预警详情，包括证据、受阻动作、当前版本和裁决历史。送达、已读与裁决分别记录，读取不解除暂停 |
| `POST /holds/:id/decisions` | 仅有权人员可在查看当前预警后亲自裁决。校验 `decision, targetDigest, evidenceRefs, reason, expectedRevision` 与范围，执行 2.2 的身份检查。拒绝代理调用，不能直接推送 |
| `POST /tasks/:taskId/deliveries` | 按交付种类提交指定候选、流程版本、目标、预期代次及适用的前置记录。与对话提议共用服务端核对。涉及确认时绑定本人、动作与所见版本，全部条件满足才执行 |
| `GET /tasks/:taskId/deliveries/:deliveryId`、`POST /tasks/:taskId/deliveries/:deliveryId/recover` | 查看结果。恢复时明确选择核对或重试，按第 2.5 节的结果约束执行 |
| `POST /tasks/:taskId/checkpoints/:stepId` | 项目配置了额外环节时，由指定人员对本版提交结果。默认自验随发布本人确认，无单独 QA 步骤 |
| `GET /projects/:projectId/workflow` | 返回获准的项目流程、模拟标记和可用动作。M5 使用预设样例，暂不引入流程编辑接口 |
| `GET /tasks/:taskId/deliveries/:deliveryId/test` | 打开可复制的模拟测试链接时核对查看权、项目、版本及代次。已被覆盖则只提示变更，不呈现其他任务页面 |
| `GET /projects/:projectId/metrics` | 按指标级别的权限列出已配置口径、最近同步状态和允许查看的值，不触发 MCP 查询 |
| `POST /admin/projects`、`PATCH /admin/projects/:id` | 设置项目画像、引擎、服务归属和授权来源，导入的目录与归属草稿待人确认 |
| `POST /admin/projects/:id/asset-imports` | 核验 `project:manage` 和登记的仓库范围，绑定固定提交，交 Runner 读取浅层目录与 `CODEOWNERS`。返回 `importId` |
| `GET /admin/projects/:id/asset-imports/:importId` | 管理员查看控制面整理的待确认草稿、来源版本、冲突和未匹配项。缺少归属可人工补录 |
| `POST /admin/projects/:id/asset-imports/:importId/confirm` | 复核管理权限、草稿与目标项目版本，应用人工确认的路径和归属。旧草稿冲突时重新预览。成员授权及裁决权另配 |
| `PUT /admin/projects/:id/role-bindings`、`PUT /admin/projects/:id/asset-rules`、`PUT /admin/projects/:id/policies` | 按版本更新授权与规则，触发受影响任务的重新核验 |
| `PUT /admin/projects/:id/metric-sources`、`POST /projects/:projectId/metrics` | 维护受信来源、可见性与时效。经授权的人员或来源按定义版本提交汇总值 |
| `GET /admin/runners`、`GET /admin/audit` | 返回获准范围内的节点信息和脱敏审计记录 |

首版的项目指标 MCP 查询仅由独立评审服务通过受控连接调用，工具定义见 [02](02-HARNESS-AND-SECURITY.md)。平台不得给普通任务提供可任选数据源、企业、人员或指标的通用代理接口。Runner 通道和证据传递见 [03](03-ADAPTER-AND-RUNNER.md)。用户流程见 [04](04-UI-AND-WORKFLOWS.md)。
