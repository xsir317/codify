import type { CreateRequest } from '../../../packages/shared/src/model.ts'
import type { ThreadTurn } from '../../../packages/shared/src/threads.ts'

interface Interpretation {
  main?: 'inspect' | 'sync' | 'ours' | 'main' | 'defer'
  kind?: CreateRequest['kind']
  reply?: string
  intent?: ThreadTurn['intent']
}

// The sample recognizes whole utterances only. A substring in a quotation,
// a longer compound instruction or feedback never authorizes a side effect.
const actions: [RegExp, ThreadTurn['intent']][] = [
  [/^(?:提测|提交测试|提交到测试(?:环境)?|发布到测试(?:环境)?|发测试)$/, 'DEPLOY_TEST'],
  [/^(?:上线|发布|发布上线|发布到线上|发布到生产环境)$/, 'PUBLISH'],
  [/^(?:回滚|线上回滚|回滚线上|回滚到上一版)$/, 'ROLLBACK'],
  [/^(?:创建|提交|发起|开)(?:模拟)?PR$/i, 'PR'],
]
const edits: [RegExp, CreateRequest['kind']][] = [
  [
    /^(?:还是|决定)?(?:先|就)?(?:只)?(?:在活动页)?(?:新增|添加|加上|加|增加|显示|展示|改成显示)(?:一个)?(?:库存)?(?:上次|最后一次|最近一次)(?:库存)?(?:更新|取数|获取库存)(?:的)?时间(?:别改频率|不改频率|别改请求频率|不改请求频率|不改变请求频率)?(?:做给我看)?$/,
    'timestamp',
  ],
  [/^(?:把|将)?(?:时间)?标签(?:改成|改为|换成|换为)上次获取库存(?:(?:其余|其他)不动)?$/, 'label'],
  [
    /^(?:再)?(?:调整|改|修改|优化|适配)(?:一下)?(?:小屏|窄屏|手机|移动端)(?:排版|布局|样式|显示)?$/,
    'compact',
  ],
  [
    /^(?:修复|解决|处理)(?:一下)?连续点击(?:按钮)?(?:时)?(?:会)?(?:出现|产生|导致|发出)(?:的)?重复请求(?:的问题)?$/,
    'dedupe',
  ],
  [/^(?:调整|修改|改)(?:一下)?(?:活动页)?按钮(?:的)?样式$/, 'style'],
  [/^(?:调整|修改|改)(?:一下)?活动(?:页)?文案$/, 'copy'],
  [/^(?:修改|改|调整)按钮(?:样式)?和计价(?:规则)?$/, 'mixed'],
  [/^(?:修改|改|调整)计价规则$/, 'price'],
  [/^(?:写入|修改)线上数据$/, 'production'],
  [/^(?:改成|设置为)?全球每秒回源$/, 'poll'],
  [/^(?:开放|开启)?全球活动$/, 'global'],
  [/^(?:开放|开启)?小范围活动$/, 'regional'],
  [/^(?:展示|显示)实时库存$/, 'realtime'],
  [/^刷新本地数据$/, 'local'],
  [/^(?:改为|改成)?缓存60秒$/, 'cache'],
  [/^(?:调整|修改)库存字段$/, 'compat'],
]
export function interpret(text: string): Interpretation {
  const line = text.trim().replace(/[\s，,。！!、]/gu, '')
  const main = line.replace(/^(?:请)?(?:帮我|帮忙)?/, '')
  if (main === '冲突处保留本任务方案') return { main: 'ours' }
  if (main === '冲突处采用主干方案') return { main: 'main' }
  if (main === '暂缓合并') return { main: 'defer' }
  if (
    /^(?:查看|看看|检查|对比)?(?:一下)?(?:最新)?(?:main|主干)(?:最近)?(?:变化|更新|有什么变化|改了什么|有什么更新|有没有更新|改了什么导出依赖加好了吗)[？?]?$/i.test(
      main,
    )
  )
    return { main: 'inspect' }
  if (
    /^(?:同步|拉取|拉|rebase|更新)(?:一下)?(?:到)?(?:最新)?(?:的)?(?:主干|main|代码)(?:的)?(?:最新)?(?:代码|变动|变化)?(?:保留我改的页面|保留我的改动|继续开发)?$/i.test(
      main,
    )
  )
    return { main: 'sync' }
  if (/下单|结算/.test(line))
    return { reply: '本次只能核实页面样本。下单时是否再次校验库存，需要后端提供依据。' }
  if (/客服/.test(line))
    return {
      reply:
        '给客服的说明建议写成「页面展示的库存可能有延迟，请以下单时的提示为准。」下单校验方式尚待后端确认。',
    }
  if (/取数.*(什么时候|何时|几点)|什么时候.*取数/.test(line))
    return { reply: '样本没有运行时数据，无法核实上次成功取数时间。' }
  if (
    /库存/.test(line) &&
    /排查|慢|怎么不动|不更新|查一下|查别改/.test(line) &&
    !/如果|假设|会怎样|他说/.test(line)
  )
    return { kind: 'diagnose' }
  if (/^(?:撤回|撤销)(?:一下)?$/.test(line))
    return { reply: '你是想撤销本轮修改，还是回滚模拟线上版本？请先说明目标。' }
  if (/15秒|缩短缓存|缓存缩短/.test(line))
    return {
      reply:
        '缩短缓存可能增加回源负载，需要结合现有缓存和请求量评估。也可以只显示上次取数时间，保持原频率。本轮仅讨论。',
    }
  if (/后台|测试反馈|测试问|测试说/.test(line))
    return {
      reply:
        '请核对反馈对应的测试版本和操作步骤。展示时间应反映最近一次成功取数，切回前台本身不代表取数成功。反馈不改变验收状态。',
    }
  if (/^(?:按刚才的改|好|就这样|在它上面接着改)$/.test(line))
    return { reply: '请明确要改的版本和方案，例如「只加上次更新时间，别改频率」。' }
  const command = line.replace(/^(?:请)?(?:帮我|帮忙)?/, '')
  for (const [rule, intent] of actions)
    if (rule.test(command.replace(/^(?:把)?(?:这版|当前版本|当前版)/, '')))
      return { intent, reply: '请核对当前版本、权限和流程条件。' }
  const edit = command.replace(/[「『]上次获取库存[」』]/, '上次获取库存')
  for (const [rule, kind] of edits) if (rule.test(edit)) return { kind }
  return {
    reply:
      '当前使用模拟 Agent，尚不能确定这句话的目标。请具体说明要排查的问题或要改的内容，本轮没有执行操作。',
  }
}
