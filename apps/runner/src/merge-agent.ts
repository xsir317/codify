// Offline Agent for the registered samples only. A slot belongs to one side
// or neither. Even disjoint character edits within a single slot need a person.
type Fields = Map<string, string>
function combine(base: Fields, ours: Fields, main: Fields, choice?: 'ours' | 'main') {
  const result = new Map<string, string>()
  let selected = false
  for (const key of new Set([...base.keys(), ...ours.keys(), ...main.keys()])) {
    const before = base.get(key),
      left = ours.get(key),
      right = main.get(key)
    const conflict = left !== right && left !== before && right !== before
    if (conflict && (!choice || selected)) return
    if (conflict) selected = true
    const value = conflict ? (choice === 'ours' ? left : right) : left !== before ? left : right
    if (value !== undefined) result.set(key, value)
  }
  return result
}

const page = 'activity/page/index.html'
const css = 'activity/page/style.css'
function elements(source: string) {
  const match =
    /^<main>(<h1>[^<>\r\n]{1,100}<\/h1>)(<button(?: class="[a-z0-9 _-]{1,60}"| style="[a-z0-9# :;%._-]{1,120}")?>[^<>\r\n]{1,80}<\/button>)(<p>[^<>\r\n]{1,50}<time data-stock-time>--:--<\/time><\/p>)?<\/main>(\r?\n)?$/i.exec(
      source,
    )
  if (!match) return
  return new Map([
    ['heading', match[1]!],
    ['button', match[2]!],
    ['stamp', match[3] ?? ''],
    ['newline', match[4] ?? ''],
  ])
}

// Filter out shorthand/longhand aliases and duplicate declarations. Only
// the first button rule in this demo can be merged by property.
const properties = new Set([
  'color',
  'background',
  'border',
  'border-radius',
  'padding',
  'margin',
  'width',
  'height',
  'font-size',
  'font-weight',
  'line-height',
  'letter-spacing',
  'cursor',
  'opacity',
  'text-align',
])
function button(source: string) {
  const match = /^button \{([^{}]+)\}(\r?\n[\s\S]*)?$/.exec(source)
  if (!match) return
  const fields: Fields = new Map()
  for (const part of match[1]!.trim().replace(/;$/, '').split(';')) {
    const pair = /^([a-z-]+):\s*([A-Za-z0-9#.% -]+)$/.exec(part.trim())
    if (!pair || !properties.has(pair[1]!) || fields.has(pair[1]!)) return
    fields.set(pair[1]!, pair[2]!)
  }
  return { fields, tail: match[2] ?? '' }
}

export function resolveSimple(
  path: string,
  base: string,
  ours: string,
  main: string,
  choice?: 'ours' | 'main',
): string | undefined {
  if (path === page) {
    const a = elements(base),
      b = elements(ours),
      c = elements(main)
    if (!a || !b || !c) return
    const merged = combine(a, b, c, choice)
    if (merged)
      return (
        '<main>' +
        merged.get('heading') +
        merged.get('button') +
        merged.get('stamp') +
        '</main>' +
        merged.get('newline')
      )
  }
  if (path === css) {
    const a = button(base),
      b = button(ours),
      c = button(main)
    if (!a || !b || !c || a.tail !== b.tail || a.tail !== c.tail) return
    const merged = combine(a.fields, b.fields, c.fields, choice)
    if (merged?.size)
      return (
        'button { ' +
        Array.from(merged, ([key, value]) => key + ': ' + value + ';').join(' ') +
        ' }' +
        a.tail
      )
  }
}

const colors = new Map([
  ['white', '白色'],
  ['black', '黑色'],
  ['red', '红色'],
  ['green', '绿色'],
  ['blue', '蓝色'],
  ['purple', '紫色'],
  ['orange', '橙色'],
])
const regions = new Map([
  ['NZ', '新西兰'],
  ['PT', '葡萄牙'],
  ['CN', '中国'],
  ['JP', '日本'],
  ['US', '美国'],
])
const unknown = '无法可靠判断这版的影响，请核对差异。'

function stockSummary(source: string) {
  const body = source.trim().replace(/\s+/g, ' ')
  const direct =
    /^export function showStock\(request, schedule\) \{ request\(\) schedule\((?:request|\(\) => request\(\)), ([1-9]\d{0,7})\) \}$/.exec(
      body,
    )
  if (direct) return '每 ' + Number(direct[1]) / 1000 + ' 秒请求一次库存接口。'
  const cached =
    /^export function showStock\(request, schedule\) \{ let cached const refresh = \(\) => \{ cached = request\(\) \} refresh\(\) schedule\(refresh, ([1-9]\d{0,7})\) return \(\) => cached \}$/.exec(
      body,
    )
  if (cached) return '每 ' + Number(cached[1]) / 1000 + ' 秒更新库存缓存。'
  const local =
    /^export function showStock\(current, schedule\) \{ schedule\(\(\) => current, ([1-9]\d{0,7})\) \}$/.exec(
      body,
    )
  if (local) return '每 ' + Number(local[1]) / 1000 + ' 秒刷新本地显示，不请求库存接口。'
}

function describe(path: string, base: string, source: string) {
  if (path === 'activity/stock.mjs') return stockSummary(source) ?? unknown
  if (path === 'pricing/discount.mjs') {
    const rate = /^export const discount = (0(?:\.\d{1,2})?|1);?$/.exec(source.trim())
    if (rate) return '按原价的 ' + Math.round(Number(rate[1]) * 100) + '% 计价。'
  }
  if (path === 'activity/audience.json') {
    const list =
      /^\{\s*"regions"\s*:\s*\[\s*("\*"|"[A-Z]{2}"(?:\s*,\s*"[A-Z]{2}"){0,7})\s*\]\s*\}$/.exec(
        source.trim(),
      )?.[1]
    if (list === '"*"') return '向全球用户开放活动。'
    if (list)
      return (
        '仅向' +
        list
          .match(/[A-Z]{2}/g)!
          .map((code) => regions.get(code) ?? code)
          .join('、') +
        '开放活动。'
      )
  }
  if (path === css) {
    const value = button(source)?.fields.get('color')
    const color =
      value && (colors.get(value) ?? (/^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value) ? value : undefined))
    if (color && value !== button(base)?.fields.get('color')) return '按钮文字使用' + color + '。'
  }
  if (path === page) {
    const before = elements(base),
      after = elements(source)
    if (before && after) {
      if (before.get('heading') !== after.get('heading')) return '更改活动标题，请核对具体文案。'
      if (before.get('button') !== after.get('button')) return '更改库存按钮，请核对文案与样式。'
      if (before.get('stamp') !== after.get('stamp')) return '更改库存更新时间提示，请核对文案。'
    }
  }
  return unknown
}

export function describeConflict(path: string, base: string, ours: string, main: string) {
  return { ours: describe(path, base, ours), main: describe(path, base, main) }
}
