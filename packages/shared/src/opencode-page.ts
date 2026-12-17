export const openCodePagePath = 'activity/page/index.html'
export const openCodeInitialPage = '<main><h1>冬日活动</h1><button>查看库存</button></main>\n'
export type OpenCodeEdit = { before: string; after: string }

// The local trial accepts plain copy, never arbitrary HTML or a path supplied by the model.
const label = /^[\p{Script=Han}A-Za-z0-9 ，。！？、：；“”‘’（）【】·.,!?:()_-]+$/u
export function parseOpenCodePage(text: string) {
  if (typeof text !== 'string' || text.length > 256) return
  const match = /^<main><h1>([^<]{1,40})<\/h1><button>([^<]{1,24})<\/button><\/main>\n?$/u.exec(text)
  if (!match) return
  const title = match[1]!
  const buttonLabel = match[2]!
  if (![title, buttonLabel].every((value) => value.trim() === value && label.test(value))) return
  return { title, buttonLabel }
}

export function validateOpenCodeEdit(edit: OpenCodeEdit) {
  const old = parseOpenCodePage(edit?.before)
  const page = parseOpenCodePage(edit?.after)
  if (
    !old ||
    !page ||
    Object.keys(edit).length !== 2 ||
    !edit.before.endsWith('\n') ||
    !edit.after.endsWith('\n') ||
    (old.title === page.title) === (old.buttonLabel === page.buttonLabel)
  )
    throw new Error('只允许在原静态页面修改一处标题或按钮文案。')
  return page
}

// Existing simulated timestamp pages can be previewed but aren't eligible for native editing.
export function parseSamplePage(text: string) {
  const page = parseOpenCodePage(text)
  if (page)
    return {
      title: page.title,
      ...(page.buttonLabel !== '查看库存' && { buttonLabel: page.buttonLabel }),
    }
  const match =
    /^<main><h1>(冬日活动|冬日限时特惠)<\/h1><button>查看库存<\/button><p>(上次更新时间|上次获取库存) <time data-stock-time>--:--<\/time><\/p><\/main>\n?$/.exec(
      text,
    )
  if (match) return { title: match[1]!, timestampLabel: match[2]! }
}
