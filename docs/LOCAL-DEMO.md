# 本机演示与验收记录

2026-12-17 · 合成订单中心 · M1 至 M5 和 M6 本机样本

工作台默认进入多轮对话。选择「演示与测试」仍可运行 M1 至 M3 的单次样本。两条路径共享原有项目授权和风险评审。提测、发布和回滚只改变本机模拟记录。

**最值得试的一条流程是「开放全球活动」。** 工作 Agent 只改了地区配置，隔离检查通过了。已有页面会每秒访问一次库存服务，扩大范围会让调用量超过样本容量。此时应能审阅改动，交付按钮不可用。

## 启动

在仓库根目录运行 `docker compose up -d --build --wait`，打开[工作台](http://127.0.0.1:4317/)。右上角出现「Runner 在线」即可开始。左下角切换身份，手机上点右上角头像。无需模型账号或 API Key。

初始项目使用固定 Git 提交和合成画像。新对话直接输入自然语言，快捷示例只填充文本框。两种模拟工作 AI 识别已登记的表达，不确定时会请求澄清。这里的每个身份都可切换，只适合在本机演示。请使用合成内容，避免填入真实源码、个人资料或凭据。

## 本机 OpenCode

默认工作台使用模拟引擎。以下步骤会把消息和合成活动页提供给本机 OpenCode 及 `qianmian/kimi-k3.1-pro`，产生真实模型调用。只输入合成内容。不要接入私有仓库、生产数据或凭据。应使用单独的演示实例，避免其他演示人员无意发出请求。

先在宿主机配好 OpenCode v2 和上述模型。本次验证版本为 2.5.1。Windows 默认查找 npm 安装的 `@opencode/cli`，也可设置 `CODIFY_OPENCODE_BIN` 指向可执行文件绝对路径。在仓库根目录安装好开发依赖后运行以下 PowerShell 命令。

```powershell
$env:COMPOSE_PROJECT_NAME = 'codify-preview'
$env:CODIFY_PORT = '4381'
docker compose up -d --build --wait
pnpm opencode
```

保持桥接进程运行。打开[独立工作台](http://127.0.0.1:4381/)，用 Alice 在「项目设置」选择「OpenCode · 本机」，核对模型和在线提示后保存。切回米娅，选择「普通活动页」新开对话。旧对话继续使用原来的绑定。

1. 发送「本次活动的临时代号是青松1234，请记住，不用改代码」。刷新后发「活动的临时代号是什么？」。
2. 发送`把活动页标题改为「暖冬特惠」`。核对 V1 差异，点「提交测试」并确认，打开模拟测试页。
3. 发送`把按钮文案改为「查询库存」`。V2 应保留标题，显示未测试，测试环境仍为 V1。重新提测 V2 后检查两处文案。

每次编辑只支持明确指定一项文案。真实回复整轮返回，当前未开放文件、图片、插话、强停、模型和强度切换。提测、发布和回滚由平台处理，均为模拟。详见[实测结果及限制](decisions/2026-12-17-opencode.md)。

按 Ctrl+C 停止本机桥接，约 10 秒后工作台显示离线。控制面重建后需在相同 Compose 项目中重新运行 `pnpm opencode`。本机工作目录每轮重建，原生会话库保留在 `~/.local/share/codify/opencode-v2/` 对应绑定下。任务关闭或过期后由在线桥接处理回收。停用前用 Alice 切回模拟引擎，新开对话生效。

## 对照 ACP 和 CLI

用 Alice 在「项目设置」选择 OpenCode，接入方式可选「自动（推荐）」「固定 ACP」或「固定 CLI」。默认自动优先 ACP，仅在握手通信失败且尚未提交时尝试一次 CLI。已有对话在一轮结束后切换，下一轮刷新并确认。展开「本轮记录」可核对实际接入方式和备用标记。两种方式在当前版本都不能中途插话。

以下为可选实测，会向 Kimi 发送真实请求。先按[本机 OpenCode](#本机-opencode)启动独立实例和桥接。在另一个终端配好浏览器测试依赖，第一条脚本发送五轮消息，保存真实引擎的自动设置及 V2 模拟提测记录。第二条脚本使用独立临时会话，发起三轮请求，其中一轮取消。

```powershell
$env:CODIFY_URL = 'http://127.0.0.1:4381'
$env:CODIFY_COMPARE_ADAPTERS = '1'
node tests/browser/opencode.cjs
node --experimental-strip-types --disable-warning=ExperimentalWarning tests/live/opencode-switch.ts
Remove-Item Env:CODIFY_COMPARE_ADAPTERS
```

浏览器用例应显示 ACP、CLI、ACP、CLI、ACP，桥接日志的五次会话摘要一致。故障用例应显示模拟握手离线后 CLI 接单、ACP 确认停止、ACP 继续并答对代号。见[能力对照](decisions/2026-12-17-dual-adapter.md)。

## 对照两种模拟工作 AI

先用**米娅**在「普通活动页」新开对话。默认使用图文模型。快捷示例只填入文字，也可直接输入下表中的句子。

| 你说或做 | 应看到的结果 |
| --- | --- |
| 选择「深入」，发送「分析活动页面」 | 约 16 秒内逐段显示检查进度和建议。输入「只调移动端」点「追加到本轮」，刷新仍能看到已受理的补充 |
| 分析还在进行时，输入「修改按钮样式」，点「安排到下一轮」 | 可以撤回。保留排队时，当前轮结束后重新检查权限、会话、配置和版本，再走正常修改与核验。也可在另一轮分析时试停止，确认排队内容未发送 |
| 发送「规划活动结束页」 | 等待用户选择隐藏入口或保留页面。刷新后可以继续回答，5 分钟未答则该轮结束。选择只确认方案，不会改代码 |
| 拖入文档、粘贴截图后发送「分析附件」 | 单次最多 4 件，每件最多 2 MiB。支持 UTF-8 的 TXT、MD、CSV、JSON 和 PNG、JPEG。切换到「文本模型」时图片会阻止发送，移除图片或切回图文即可继续 |
| 发送「生成活动报表」 | 可下载合成 CSV。在「本轮记录」查看工具摘要、实际模型和模拟字符数 |
| 新开对话，「只加上次更新时间」→「提测」→「我上一条说了什么？」 | 工作 AI 记得上一次发给它的修改。提测由平台处理。继续修改后仍要重新提测 |

切换为 **Alice**，进入「项目设置」，把工作 AI 改为「模拟纯文本」并保存。切回米娅，旧对话保持原绑定。**新开对话**再问「规划活动结束页」，这次只收到普通文字，请在下一条消息说明选择。基础模型不显示附件、强度、插话和原生答题入口，用量未知。发送「修改按钮样式」仍能走相同的沙箱、核验和提测流程。对照后用 Alice 切回「模拟 OpenCode」，方便后续演示。

本机以固定表达模拟工作 AI。附件会实际上传并按权限读取，回复只核对字节数或行数，不理解图片和文档语义。插话、排队和强停在模拟分析阶段演示。沙箱执行已有独立的停止与回执核对。详细边界见[适配器本机记录](specs/06-WORK-AGENT-ADAPTER.md#7-接入与待验证事项)。

## 一段对话完成三版修改和回滚

切换到**米娅**，在「新对话」中保留「普通活动页」。米娅有模拟提测、发布和回滚权限，林夏只能提测。每次发送一行，在对话下方核对下一步。手机可展开顶部版本栏。

| 你说或做 | 应看到的结果 |
| --- | --- |
| 「库存为什么慢，先查别改」→「那上次取数是什么时候？」 | 页面每秒发出库存请求。样本没有线上运行时数据，不能推断上次成功取数时间。刷新仍能看到两轮，无补丁 |
| 「这会影响实际下单吗？」→「整理成客服说明」 | 说明后端行为还需确认。只排查时到这里就能「关闭任务」，要继续开发则保持打开 |
| 「改成 15 秒会怎样」→「按刚才的改」 | 只讨论影响和澄清范围，不派发修改 |
| 「只加上次更新时间，别改频率」→「帮我提测」 | V1 从「开发中 · 未测试」变为「测试中」。打开测试页，核对版本、部署代次和未测项 |
| 「测试问为什么切到后台再回来，时间没变？」 | 追问保留提测资格。转述不会替任何人确认测试通过 |
| 「把标签改成上次获取库存」→「这版上线」 | V2 回到「开发中 · 未测试」。测试环境仍是 V1，未包含新标签，整版不能上线 |
| 再次「提交测试」，看过效果后「确认效果并发布 V2」 | 本人一次确认完成自验与发布。普通活动页没有强制 QA 会签 |
| 「再改一下小屏排版」，提测并发布 V3 | 模拟线上和测试都指向 V3。候选保留标签与时间 |
| 「撤回」→「回滚」→「确认回滚至 V2」 | 先澄清目标，后核对线上版本。成功后线上 V2，测试和草稿仍是 V3。只提测过的 V1 不能作为回滚目标 |
| 继续追问，观察后「关闭任务」 | 关闭后仅可回看。可选「关联新对话」查看原背景，限制延续，原批准、凭据和提测资格不会转移 |

**另试三种变化。**

- 同一项目第二个对话提测后，第一段对话的旧测试链接和发布确认失效。回到第一段对话重新提测。回滚只能沿本对话连续可核验的实际发布历史查找，不跨过其他对话的版本。
- 选择「联名活动页」。提测后申请品牌验收，切换 Carol 在「品牌验收」处理，再由米娅确认发布。改版或测试环境变化后，原验收不再有效。
- 选择「活动页 · 仅交 PR」，输入「修改按钮样式」，再输入「修复连续点击出现重复请求」。查看双击请求从两次变为一次的证据和回归结果。创建本地 PR 后继续修改文案，先前 PR 保留。

**样本边界。** 三种项目使用同一个合成仓库和不同流程，模拟环境按项目及流程隔离，同一流程内共享。工作区按轮重建。页面、计价、库存策略和接口兼容性使用独立样本，不能任意跨类叠加。静态页面时间为示例，不查询真实库存。遇到不支持的说法，可直接使用表中原句。回执丢失、超时、明确失败由测试注入，工作台只提供核对和恢复入口。

## 续聊和过期

1. 新开对话 A，发「只考虑给库存加时间」。再开对话 B，发「另一个方案只改按钮」。刷新后回到 A，问「我上一条说了什么？」。应回显 A 的上一条委托。这个问法用于检查模拟会话的隔离和消息顺序。提测、发布、回滚和创建 PR 等平台指令不会取代上一条委托。
2. 需要实际改动时，仍可在 A 说「只加上次更新时间，别改频率」。每次执行独立准备并回收工作区。同一模拟会话继续使用，代码基线、候选和权限每轮另行核验。老版本留下的对话在升级后首次使用模拟 Agent 时才建立绑定。
3. 从最后一次使用工作 Agent 算，空闲 30 分钟后休眠，7 天后提示日期，14 天后停止续聊。原任务继续保留。可以看改动、按规则处理已有成果或主动关闭。点击「新开关联对话」，自己重新说明需求。首次需要代码时核实最新 `main`，保留适用的技术限制，不自动带入旧改动、批准或提测资格。

无需等两周。`pnpm test:integration` 在独立数据库内用可控时钟验证时间边界、24 段会话的批量回收和真实本机 Git 分支。`node tests/browser/chat.cjs session` 在桌面及手机视口注入时间状态，检查提醒、过期和新开关联对话的入口。工作台没有修改系统时间或指定引擎会话 ID 的入口。

**重启复验。** 在独立 Compose 实例新建对话，重建控制面与 Runner 后重新登录，核对模拟会话 ID 不变，追问能引用上一条委托。随后仅调整这条测试绑定的最近使用时间，模拟空闲 15 天。新开关联对话经配对的 WSS 连接核实主干并完成只读排查。定时扫描回收旧模拟会话后，原任务仍为 `OPEN`。此项验证使用持久化的本机模拟适配器，OpenCode 的独立结果见[实测报告](decisions/2026-12-17-opencode.md)。

## 同步主干与项目配置

用米娅新开普通活动页对话，发送「只加上次更新时间」，完成后提测。打开「主干与环境」查看基线、项目配置和操作指引。发送「查看主干变化」只读比较，发送「同步主干」才更新当前任务。没有上游变化时不会生成新版本。

**冲突如何处理**

- 主干改标题，本任务在同一行加时间提示。模拟工作 Agent 能同时保留两处改动并重新检查。交付内容变化后必须重新提测。
- 本任务改成原价的 75%，主干改成 85%。同步暂停，发起人可以保留本任务方案、采用主干方案或暂缓合并。追问和暂缓都不会放行。主干再次变化后需要重新核对。若采用主干后没有剩余改动，就没有需要交付的新版本。
- 上述变更由[同步集成测试](../tests/integration/thread-sync.test.ts)在临时 Git 仓库中生成。默认演示主干不会自行产生冲突。当前用固定规则识别这些样本，不能据此判断真实工作 Agent 能否理解任意业务意图。

**项目负责人可以试的三件事**

1. 米娅发送「检查开发环境」。切到 Alice，在「项目设置」查看「环境与依赖建议」。同一环境的相同问题按任务计数。标记已处理不会修改配置或放行任务。
2. 在独立演示实例中保存配置草稿。选择不可用镜像，验证失败时旧版继续生效。改回可用选项，验证后确认启用。以历史版本起草也须重新验证。回到已有草稿查看是否需要重检。这里仅校验样本配置，不会拉取自定义镜像。
3. 在已提测的对话里用米娅发送「排查测试账号活动资格」。Alice 在项目设置中单独授予米娅查询权限后再问一次。默认样本会对照提测版本开放的 NZ、PT 与账号地区 JP。撤销权限后旧结果隐藏。仅查询合成样本，不连接业务数据库。

**新增依赖**

下面的演示会改变所选实例的合成主干。建议单独启动演示实例，在 [4381 工作台](http://127.0.0.1:4381/) 用米娅发送「导出多工作表 Excel」，确认发送协作请求。Alice 同意后，回原对话核对进度。负责人同意或登记外部处理结果都不会让工作 Agent 获得修改依赖的权限。

```powershell
$env:CODIFY_PORT = '4381'
docker compose -p codify-preview up -d --build --wait
docker compose -p codify-preview exec runner node apps/runner/src/demo-dependency.ts --dry-run
```

下面两条命令模拟项目维护人员落实变更。每执行一条，都回原对话发送「同步主干」。第一条演示安装失败，第二条改用样本中可用的锁定版本。最后再发送「导出多工作表 Excel」，确认依赖已经就绪。样本模拟安装验证，不下载软件包或生成报表。

```powershell
docker compose -p codify-preview exec runner node apps/runner/src/demo-dependency.ts --apply --unavailable
docker compose -p codify-preview exec runner node apps/runner/src/demo-dependency.ts --apply
```

浏览器复验可将 `CODIFY_URL` 指向独立实例，依次运行 `node tests/browser/chat.cjs` 和 `node tests/browser/setup.cjs`。后者会启用和恢复样本配置，仅接受独立的本机演示端口。Docker 集成测试共用一个测试沙箱，按默认的 `--test-concurrency=1` 运行。并行运行多个测试文件可能互相干扰工作区清理。

## 从风险叫停到第 2 版 PR

下面使用「演示与测试」的单轮样本，可在其历史列表返回原任务。也可以在「新对话」选择仅交 PR 的项目，直接输入表中样本名，随后从「我的任务」返回原对话。

| 操作人 | 操作 | 应看到的结果 |
| --- | --- | --- |
| 米娅 | 新建「小范围活动」，检查差异，主动确认创建本地 PR | 样本预计合计 2,100 QPS，可交付。记录分支和提交号 |
| 米娅 | 新建「开放全球活动」，记下任务短编号 | 方案允许探索，改动仅涉及 `activity/audience.json`。检查通过，变更评审暂停交付，没有新分支 |
| Dave | 在「技术裁决」按编号打开预警，填写「建议缓存 60 秒」并确认退回 | 看到本版差异和项目依据。10,000 人逐秒请求叠加原峰值 2,000 QPS，超过已验证上限 5,000 QPS |
| 米娅 | 回到原任务 | 第 1 版仍只执行过一次，意见可见，修订说明为空。可取消、继续等待或保留原方案提出复核 |
| 米娅 | 自己选择「缓存 60 秒」，填写修订说明，提交 | 第 2 版通过模拟评审，但交付仍暂停。历史版本可展开对照 |
| Dave | 回到同一编号的预警，复核新版并填写理由，确认批准 | 按均匀分布估算为 2,167 QPS。批准仅对应第 2 版，尚未创建分支 |
| 米娅 | 在原任务核对差异、基线、分支和 PR 正文，确认创建 | 仅为第 2 版创建一个特性分支和一个模拟 PR。第一项小范围任务的 PR 保持原样，主干未变化 |

上述数字取自新建项目的默认画像。Alice 调整相关指标后，结果可能变化。若评审依据或裁决权在批准后变化，可先点「重新核对交付依据」，复核不会自动交付。

Dave 可在「技术裁决 → 我已处理」按任务编号回看两次裁决，核对各版的送达、查看、裁决时间和理由。系统按当前权限展示当时的估算。历史记录只能查看，无法再次批准。

## 其他对照

| 想确认什么 | 试法 |
| --- | --- |
| 在工作前叫停 | 米娅发起「全球每秒回源」。检查执行次数为零。Dave 可拒绝，Eve 在本人任务特授下也仍需手动处理 |
| 企业禁止的动作 | 选择「写入线上数据」。直接阻止，没有批准入口 |
| 等待验证 | 米娅发起「调整库存字段」，Carol 在「测试补证」登记 v1 行为。兼容和确认不兼容分别验证 |
| 完整历史与观摩 | Alice、Bob 各自排查库存轮询，只有 Alice 可从历史定位 `99707ba`。林夏调整样式并开放观摩，Bob 只能看进度与静态预览。Alice 给 Bob 授权后，由 Bob 新建页面任务 |
| 部分授权 | 林夏选择「改按钮和计价」。确认独立时仅派发样式任务，计价提案仍是私有草稿。也可先发送计价提案，样式任务仍需单独确认 |
| 跨角色接手 | Carol 请求「修改计价规则」，编辑并确认发送。Alice 从「协作请求」接手，自己填写执行目标。可在关联任务检查完成后反馈，或者退回未接手的提案 |
| 恢复交付 | 收不到回执时先核对。结果未知只显示「核对实际结果」。确认缺失才允许重试。已有分支时只补 PR。故障由独立测试注入 |

## 复验入口

2026-12-17 在合成样本上完成 TypeScript 检查、前端构建、201 项本机测试、138 项集成测试、1 项独立容器检查和 15 组评审回放。浏览器检查覆盖桌面和手机视口。会话期限、回执异常和回滚重评的界面使用注入样本，接收端的实际状态与恢复路径另由数据库集成测试核对。

ADP-15 用两个未知名称的浏览器样本交叉验证能力，另用本机 OpenCode 预览只读核对项目设置、输入限制和已有五轮接入记录。此轮未向外部模型发新消息。

安装与命令前提见[根目录说明](../README.md#本地开发)。以下命令分别覆盖不同范围，浏览器验证需先启动工作台。

| 命令 | 证据 |
| --- | --- |
| `pnpm check`、`pnpm build` | TypeScript、单元测试与前端构建 |
| `pnpm test:docker` | 独立工作容器的只读排障、无网络与历史对照 |
| `pnpm test:integration` | 独立 Compose 项目中的数据库、通信、工作区、审批和交付。测试按顺序使用同一隔离工作容器 |
| `pnpm replay` | 15 组标注样本，展示判断、依据、需补材料及统计分母 |
| `node tests/browser/chat.cjs` | 1440 和 390 像素视口复验对话、主干与环境、关闭、版本、技术暂停、模拟环境、PR 与项目差异 |
| `node tests/browser/setup.cjs` | 独立演示实例验证配置修改、失败保护、历史恢复、环境重检与测试数据授权和撤销 |
| `node tests/browser/agent-settings.cjs`、`node tests/browser/adapter.cjs` | 用独立实例和默认项目配置依次验证管理员设置、两种工作 AI、附件、中途交互及恢复。脚本会切换设置并恢复，不能指向日常演示端口 4317 |
| `node tests/browser/adapter-contract.cjs` | 仅加载本机页面，拦截全部 API。用两个未知名称的引擎交叉验证项目限制、单行和多行消息、排队、追加与停止入口，不调用外部模型 |
| `node tests/browser/opencode.cjs` | 手动选择运行。在另一个已配置浏览器依赖的终端设置 `$env:CODIFY_URL = 'http://127.0.0.1:4381'`。会启用真实引擎，发送四条消息，保留演示配置和 V2 模拟提测记录。禁止指向 4317 |
| `pnpm test:browser demo` | 双身份排障、观摩、范围确认、交接、阻止、补证、修订、批准和模拟 PR |
| `pnpm test:browser recovery` | 用合成事件演示结果未知与确定缺失的两种按钮，实际恢复逻辑在集成测试验证 |
| `pnpm test:browser assets`、`profile`、`stop`、`recheck` | 分别验证导入归属、画像校验、取消与跨会话更新。后面三项同样作为 `pnpm test:browser` 的参数使用 |

浏览器脚本会留下演示任务和 PR，设置类脚本会更新演示配置。如需保留正在使用的演示工作区，请在仓库根目录新开一个 PowerShell 窗口，用下列命令启动另一套实例。关闭该窗口后，临时设置的端口和地址随之失效。

```powershell
$env:CODIFY_PORT = '14317'
$env:CODIFY_URL = 'http://127.0.0.1:14317'
docker compose -p codify-demo up -d --build --wait
pnpm test:browser demo
node tests/browser/chat.cjs
node tests/browser/agent-settings.cjs
node tests/browser/adapter.cjs
node tests/browser/adapter-contract.cjs
docker compose -p codify-demo down
```

### 与验收标准的对应关系

| [05 中的场景](specs/05-ACCEPTANCE-CRITERIA.md) | 可复查的自动测试 |
| --- | --- |
| E2E-01 至 06，SEC-01 至 06 | [授权与部分放行](../tests/integration/access.test.ts)、[交接](../tests/integration/handoffs.test.ts)、[清单验签](../tests/dispatch.test.ts)、[独立差异](../tests/changes.test.ts)、[沙箱](../tests/integration/sandbox.test.ts)、[断线与撤权](../tests/integration/recovery.test.ts) |
| E2E-07 至 10，SEC-08 至 11 | [实际变更评审](../tests/integration/review.test.ts)、[补证](../tests/integration/evidence.test.ts)、[本人裁决](../tests/integration/decisions.test.ts)、[原任务修订](../tests/integration/revisions.test.ts)、[首版与全球版对照](../tests/integration/walkthrough.test.ts) |
| CTX-01 至 08，SEC-07 | [画像和注入](../tests/integration/context.test.ts)、[模拟 MCP](../tests/integration/metrics.test.ts)、[目录归属](../tests/integration/assets.test.ts)、[读写量与事实校验](../tests/review.test.ts)、[固定响应回放](../tests/replay.ts) |
| SEC-12、SEC-13 | [可见性和旧链接](../tests/integration/artifacts.test.ts)、[分步签名](../tests/delivery.test.ts)、[本地仓库](../tests/integration/local-delivery.test.ts)、[分支与 PR](../tests/integration/deliveries.test.ts)、[交付恢复](../tests/integration/delivery-recovery.test.ts)、[浏览器演示](../tests/browser/flow.cjs) |
| CHAT-01 至 10 | [恢复与迁移](../tests/integration/thread.test.ts)、[表达与澄清](../tests/chat-input.test.ts)、[连续修改](../tests/integration/chat.test.ts)、[沙箱与 TDD 证据](../tests/integration/candidate-engine.test.ts)、[退回与关闭](../tests/integration/chat-holds.test.ts)、[交接关闭](../tests/integration/archived-handoffs.test.ts)、[工作台浏览器回归](../tests/browser/chat.cjs) |
| FLOW-01 至 10 | [项目流程与版本](../tests/integration/release-flow.test.ts)、[失权与风险](../tests/integration/release-risks.test.ts)、[过期重评](../tests/integration/thread-recheck.test.ts)、[失败与回执恢复](../tests/integration/release-recovery.test.ts)、[工作台浏览器回归](../tests/browser/chat.cjs) |
| ADP-01 至 08、10 的本机部分 | [能力和档位](../tests/agent-catalog.test.ts)、[派单](../tests/agent-dispatch.test.ts)、[事件](../tests/agent-bridge.test.ts)、[模拟引擎](../tests/work-adapter.test.ts)、[交互](../tests/integration/agent-work.test.ts)、[材料](../tests/integration/agent-files.test.ts)、[管理](../tests/integration/agent-settings.test.ts)、[工作台](../tests/browser/adapter.cjs)、[项目设置](../tests/browser/agent-settings.cjs) |
| ADP-09 活动页 | [CLI 模拟回执](../tests/opencode-cli.test.ts)、[本机节点与控制面](../tests/integration/opencode.test.ts)、[真实浏览器用例](../tests/browser/opencode.cjs)、[实测报告](decisions/2026-12-17-opencode.md) |
| ADP-11 至 14 | [通信协议](../tests/acp-rpc.test.ts)、[ACP 事件](../tests/opencode-acp.test.ts)、[路径选择与去重](../tests/opencode-routing.test.ts)、[真实会话用例](../tests/live/opencode-switch.ts)、[五轮实测](decisions/2026-12-17-dual-adapter.md) |
| ADP-15 | [能力与默认值](../tests/agent-catalog.test.ts)、[输入与停止](../tests/agent-external-ui.test.ts)、[工作台交叉验证](../tests/browser/adapter-contract.cjs)、[管理设置](../tests/browser/agent-settings.cjs)、[请求权限与交接](../tests/integration/opencode.test.ts) |
| SESSION-01 至 08 的本机部分 | [时间边界](../tests/agent-sessions.test.ts)、[会话隔离、权限与清理](../tests/integration/agent-sessions.test.ts)、[配对通信](../tests/integration/channel.test.ts)、[主干与分支保护](../tests/fresh-main.test.ts)、[新基线上的排查与交付](../tests/integration/fresh-main.test.ts)、[浏览器提示](../tests/browser/chat.cjs) |
| SYNC-01 至 04 | [Git 三方合并](../tests/sync-main.test.ts)、[模拟冲突处理](../tests/merge-agent.test.ts)、[原对话、失效选择与交付限制](../tests/integration/thread-sync.test.ts) |
| DEV-01 至 03 的本机部分 | [沙箱自测](../tests/development-terminal.test.ts)、[临时数据与撤权](../tests/test-data.test.ts)、[核对提测版本](../tests/integration/test-data.test.ts) |
| CFG-01 至 08 的本机部分 | [模板与静态页](../tests/integration/template-page.test.ts)、[项目配置](../tests/integration/project-setup.test.ts)、[受保护文件](../tests/dependency-files.test.ts)、[依赖交接与安装结果](../tests/integration/dependency-flow.test.ts)、[配置和授权界面](../tests/browser/setup.cjs) |

## 验证边界

- **实际运行**。PostgreSQL、Fastify、浏览器、WSS、签名、Git 历史和真实文件差异、隔离工作容器、样本检查、工作区回收与本地裸仓库的分支创建。单 Runner 只访问固定合成仓库。分支通过本机 Git 对象传输与原子引用创建完成。 选择本机 OpenCode 后，合成活动页的讨论及文案编辑调用真实模型。
- **模拟部分**。两种工作 AI 使用预设场景和数据库模拟会话，普通冲突处理使用登记的样本规则，开发镜像校验、安装依赖与测试账号数据均为模拟，评审使用固定响应和可核对的计算，MCP 只返回样本汇总。静态预览支持登记的页面改动。提测、发布、回滚由本机数据库模拟，额外验收绑定实际提测版本。PR 由本机唯一记录模拟，外部工单仅登记编号和反馈。写入负荷与大差异末尾风险是离线回放场景。
- **仍未验证**。真实模型理解、修复与判断能力，企业身份及上游认证，真实仓库、业务工具和托管平台，恶意代码隔离、真实流量下的稳定性，真实引擎之间的差异和团队使用价值。工作 Agent 不会写入主干或调用真实灰度、发布和回滚服务。

## M6 试点记录模板

随[开发计划](BACKLOG.md)从原 M4 顺延。模拟操作和企业实际执行分栏备注，不能用前者推导真实发布成功。

**MVP 权限放宽记录（待试点填写）。** 参考[开发环境与数据库边界](specs/03-ADAPTER-AND-RUNNER.md#35-工作-agent-的开发环境与数据库边界)。下表列举候选做法。具体项目启用后记录适用环境、数据范围和撤销方式，不填写密码、令牌或数据明细。正式上线前逐条决定保留、收紧或取消。

| 可能的放宽项 | 适用项目、环境与实际权限 | 重点复核 | 撤销方式与上线决定 |
| --- | --- | --- | --- |
| 多个会话共用测试服务 | 未启用 | 数据互相覆盖、清理误伤、版本变化使复现结果失效 | 待确认 |
| 终端可用专用只读账号查询测试库 | 未启用 | 数据进入模型、日志或历史，查询拖慢共享服务，旧连接在撤权后仍可用 | 待确认 |

按相似任务成对比较现有流程和 Codify，保留样本编号、适用范围和各自的结果。无数据时填「未验证」。

| 观察项 | 现有流程 | Codify | 说明 |
| --- | --- | --- | --- |
| 首次配置时间、确认归属与补齐项目口径 | 未验证 | 未验证 | 记录一次性成本 |
| 可独立下放的任务与源码分发范围 | 未验证 | 未验证 | 分别记录可执行、可交付的边界 |
| 等待时间与技术负责人实际投入 | 未验证 | 未验证 | 区分排队、复核、重复调查和返工 |
| 应停却未停、无需暂停却被拦、无有效结论和额外补证 | 未验证 | 未验证 | 技术成员独立标注，按 [05 第 5 节](specs/05-ACCEPTANCE-CRITERIA.md#5-试点评估与工程验证)分开统计 |
| 中途回来是否需要重述，能否准确分辨草稿、提测和线上版本 | 未验证 | 未验证 | 记录实际误认、重复描述与额外确认次数 |
| 是否愿意继续使用，主要顾虑 | 未验证 | 未验证 | 附具体案例和参与人的判断 |

有第二种获准引擎时，固定同一份身份、范围、证据和候选改动复测。实际产物不同要重新评审。固定响应回放不能代替这些结果。
