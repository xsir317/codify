export const issues = {
  guide: {
    title: '样本手册中的检查命令已过时',
    detail: '旧命令不可用。模拟 Agent 使用项目登记的测试入口完成检查，建议更新手册。',
  },
  invalid: {
    title: '导出依赖声明与锁文件不匹配',
    detail: '无法验证 ExcelJS 版本。请维护人员核对主干中的依赖清单和锁文件，导出检查暂未完成。',
  },
  unavailable: {
    title: '锁定的导出依赖安装失败',
    detail: '模拟安装源未提供锁定版本。请维护人员核对来源和开发环境，导出检查暂未完成。',
  },
}
export type Issue = keyof typeof issues
export interface Suggestion {
  issue: Issue
  environmentVersion: number
  count: number
  seenAt: string
  disposition: 'open' | 'resolved' | 'dismissed'
}
