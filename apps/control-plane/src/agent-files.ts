import { createHash, randomUUID } from 'node:crypto'
import { and, eq, gt, inArray, isNotNull, isNull, lte, or } from 'drizzle-orm'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import { z } from 'zod'
import {
  agentFileMime,
  type AgentFile,
  maxAgentFileBytes,
  maxAgentFiles,
} from '../../../packages/shared/src/agent-files.ts'
import type { Role } from '../../../packages/shared/src/model.ts'
import { ApiError } from './api-error.ts'
import { agentFiles, threads } from './schema.ts'
import type { Store, Transaction } from './store.ts'

const upload = z.strictObject({
  name: z.string().trim().min(1).max(120),
  mime: z.string().max(80),
  base64: z
    .string()
    .min(1)
    .max(Math.ceil(maxAgentFileBytes / 3) * 4),
})
const hash = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex')

function matchesMime(bytes: Buffer, mime: string) {
  // This local sample verifies image signatures without invoking an image decoder.
  if (mime === 'image/png')
    return (
      bytes.length > 44 &&
      bytes.subarray(0, 16).toString('hex') === '89504e470d0a1a0a0000000d49484452' &&
      bytes.subarray(-12).toString('hex') === '0000000049454e44ae426082'
    )
  if (mime === 'image/jpeg')
    return (
      bytes.length > 10 &&
      bytes.subarray(0, 3).toString('hex') === 'ffd8ff' &&
      bytes.subarray(-2).toString('hex') === 'ffd9'
    )
  try {
    const text = new TextDecoder('utf8', { fatal: true }).decode(bytes)
    if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return false
    if (mime === 'application/json') JSON.parse(text)
    return true
  } catch {
    return false
  }
}

export function parseAgentUpload(value: unknown): AgentFile {
  const { name, mime, base64 } = upload.parse(value)
  if (/[\p{Cc}\p{Cf}\p{Cs}/\\:*?"<>|]/u.test(name) || agentFileMime(name) !== mime)
    throw new ApiError(400, '请检查文件名和文件类型。')
  const bytes = Buffer.from(base64, 'base64')
  if (
    bytes.length > maxAgentFileBytes ||
    bytes.toString('base64') !== base64 ||
    !matchesMime(bytes, mime)
  )
    throw new ApiError(400, '文件过大、编码无效或内容与格式不符。')
  return {
    id: randomUUID(),
    name,
    mime,
    bytes: bytes.length,
    digest: hash(bytes),
    kind: mime.startsWith('image/') ? 'image' : 'file',
  }
}

type Capabilities = { images: boolean; files: boolean }

export function verifiedContent(file: AgentFile, base64: string) {
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length !== file.bytes || hash(bytes) !== file.digest)
    throw new ApiError(409, '无法核验文件内容。')
  return bytes
}

export function checkFileBindings(files: AgentFile[], capabilities: Capabilities) {
  if (files.length > maxAgentFiles || new Set(files.map((f) => f.id)).size !== files.length)
    throw new ApiError(400, '附件重复或数量超限。')
  for (const file of files) {
    if (file.kind === 'artifact') throw new ApiError(400, '生成文件不能作为上传材料复用。')
    if (file.kind === 'image' && !capabilities.images)
      throw new ApiError(409, '当前模型不支持图片，请切换模型或移除图片。')
    if (file.kind === 'file' && !capabilities.files)
      throw new ApiError(409, '当前模型不支持文件，请切换模型或移除文件。')
  }
}

// Drafts may precede their thread. Only the sender can claim them, once, within an hour.
const cutoff = () => new Date(Date.now() - 3600000)
const missing = () => new ApiError(404, '附件或产物已失效，请重新核对。')
const scope = ({ projectId, actorId, version }: Role) => ({ projectId, actorId, roleVersion: version })
const owned = (role: Role) =>
  and(
    eq(agentFiles.projectId, role.projectId),
    eq(agentFiles.actorId, role.actorId),
    eq(agentFiles.roleVersion, role.version),
  )

async function checkThread(tx: Transaction, role: Role, threadId: string) {
  if (!role.active || !role.canCreate) throw missing()
  const [row] = await tx
    .select({ id: threads.id })
    .from(threads)
    .where(
      and(
        eq(threads.id, threadId),
        eq(threads.projectId, role.projectId),
        eq(threads.actorId, role.actorId),
      ),
    )
  if (!row) throw missing()
}

export async function bindAgentFiles(
  tx: Transaction,
  role: Role,
  threadId: string,
  ids: string[],
  capabilities: Capabilities,
) {
  if (!ids.length) return []
  z.array(z.uuid()).max(maxAgentFiles).parse(ids)
  await checkThread(tx, role, threadId)
  const rows = await tx
    .select()
    .from(agentFiles)
    .where(
      and(
        owned(role),
        inArray(agentFiles.id, ids),
        or(
          eq(agentFiles.threadId, threadId),
          and(isNull(agentFiles.threadId), gt(agentFiles.createdAt, cutoff())),
        ),
      ),
    )
    .orderBy(agentFiles.id)
    .for('update')
  const files = ids.map((id) => {
    const row = rows.find((r) => r.id === id)
    if (!row || row.data.id !== id) throw missing()
    verifiedContent(row.data, row.content)
    return row.data
  })
  checkFileBindings(files, capabilities)
  await tx
    .update(agentFiles)
    .set({ threadId })
    .where(and(owned(role), inArray(agentFiles.id, ids), isNull(agentFiles.threadId)))
  return files
}

export async function visibleAgentFiles(tx: Transaction, role: Role, threadId: string) {
  if (!role.active || !role.canCreate) return []
  const rows = await tx
    .select({ data: agentFiles.data })
    .from(agentFiles)
    .where(and(owned(role), eq(agentFiles.threadId, threadId)))
  return rows.map((row) => row.data)
}

export async function readAgentMaterial(tx: Transaction, role: Role, threadId: string, id: string) {
  if (!role.active || !role.canCreate) throw missing()
  const [row] = await tx
    .select()
    .from(agentFiles)
    .where(and(owned(role), eq(agentFiles.threadId, threadId), eq(agentFiles.id, id)))
  if (!row || row.data.kind === 'artifact') throw missing()
  return verifiedContent(row.data, row.content)
}

export async function createAgentArtifact(tx: Transaction, role: Role, threadId: string) {
  await checkThread(tx, role, threadId)
  // Generated demo output never interpolates untrusted input or customer data.
  const content = Buffer.from('\uFEFF地区,活动访问量（模拟）\r\nNZ,128\r\nPT,96\r\n').toString('base64')
  const data: AgentFile = {
    ...parseAgentUpload({ name: '活动访问量（模拟）.csv', mime: 'text/csv', base64: content }),
    kind: 'artifact',
  }
  await tx.insert(agentFiles).values({ ...scope(role), threadId, id: data.id, data, content })
  return data
}

export function registerAgentFiles(
  app: FastifyInstance,
  store: Store,
  member: (req: FastifyRequest) => Promise<Role>,
) {
  const path = '/api/agent-files'
  app.post<{ Body: z.infer<typeof upload> }>(
    path,
    { bodyLimit: 3 * 1024 * 1024 },
    async (req, reply) => {
      const role = await member(req)
      if (!role.canCreate) throw new ApiError(403, '无权上传工作材料。')
      const data = parseAgentUpload(req.body)
      await store.db.transaction(async (tx) => {
        await tx
          .delete(agentFiles)
          .where(
            and(
              eq(agentFiles.projectId, role.projectId),
              eq(agentFiles.actorId, role.actorId),
              isNull(agentFiles.threadId),
              lte(agentFiles.createdAt, cutoff()),
            ),
          )
        await tx
          .insert(agentFiles)
          .values({ ...scope(role), id: data.id, data, content: req.body.base64 })
      })
      return reply.code(201).send(data)
    },
  )
  app.get(path + '/:id', async (req, reply) => {
    const role = await member(req)
    if (!role.canCreate) throw missing()
    const { id } = z.object({ id: z.uuid() }).parse(req.params)
    const { download } = z.object({ download: z.literal('1').optional() }).parse(req.query)
    const [row] = await store.db
      .select()
      .from(agentFiles)
      .where(
        and(
          owned(role),
          eq(agentFiles.id, id),
          or(isNotNull(agentFiles.threadId), gt(agentFiles.createdAt, cutoff())),
        ),
      )
    if (!row) throw missing()
    const { data } = row
    const save = download || data.kind === 'artifact'
    const name = encodeURIComponent(data.name).replace(/'/g, '%27')
    reply.header('Content-Security-Policy', "default-src 'none'; sandbox")
    reply.header('Content-Disposition', (save ? 'attachment' : 'inline') + "; filename*=UTF-8''" + name)
    return reply
      .type(save || data.kind === 'image' ? data.mime : 'text/plain; charset=utf-8')
      .send(verifiedContent(data, row.content))
  })
}
