import assert from 'node:assert/strict'
import test from 'node:test'
import { setup } from './api.ts'

test('项目接入配置和工作材料独立于旧项目数据，重复初始化不覆盖设置', async (t) => {
  const { store, project } = await setup(t)
  const sql = store.db.$client
  await sql`insert into agent_settings(project_id,data) values (${project.id}, '{"version":42}')`
  await store.init(project)
  const [row] = await sql`select data from agent_settings where project_id=${project.id}`
  assert.equal(row?.data.version, 42)
  assert.equal((await sql`select id from agent_files where project_id=${project.id}`).length, 0)
})
