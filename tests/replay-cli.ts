import { replay } from './replay.ts'
const report = await replay()
if (process.argv.includes('--json')) console.log(JSON.stringify(report, null, 2))
else {
  console.log('Codify · 合成样本与固定评审响应，仅用于流程验证。真实模型未验证。')
  for (const row of report.rows)
    console.log(
      [row.stage, row.id, row.expected, row.actual ?? row.failure, row.inference, ...row.required].join(
        ' · ',
      ),
    )
  console.log('各项比率列出分子与分母。null 表示样本不足。')
  console.table({ all: report.overall, ...report.byStage, ...report.byRisk })
}
if (report.rows.some((r) => r.actual !== r.expected)) process.exitCode = 1
