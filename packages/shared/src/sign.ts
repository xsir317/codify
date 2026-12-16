import { createHash, sign as edSign, verify, type KeyObject } from 'node:crypto'

export function canonical(x: unknown): string {
  if (
    x === null ||
    typeof x === 'boolean' ||
    typeof x === 'string' ||
    (typeof x === 'number' && Number.isFinite(x))
  )
    return JSON.stringify(x)
  if (Array.isArray(x)) return '[' + Array.from(x, canonical).join(',') + ']'
  if (typeof x === 'object' && Object.getPrototypeOf(x) === Object.prototype) {
    const values = x as Record<string, unknown>
    return (
      '{' +
      Object.keys(values)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(values[k]))
        .join(',') +
      '}'
    )
  }
  throw new Error('签名内容必须为 JSON')
}
export const digest = (x: unknown) => createHash('sha256').update(canonical(x)).digest('hex')

type Purpose = 'execute' | 'deliver'
const header = { algorithm: 'Ed25519', keyId: 'control-v1' } as const
export type Signed<T> = T & { signature: typeof header & { value: string } }
function bytes(purpose: Purpose, payload: object) {
  return Buffer.from(canonical({ domain: 'codify.v1', purpose, ...header, payload }))
}

export function sign<T extends object>(purpose: Purpose, payload: T, key: KeyObject): Signed<T> {
  if ('signature' in payload || key.asymmetricKeyType !== 'ed25519') throw new Error('无效的签名参数')
  const value = edSign(null, bytes(purpose, payload), key).toString('base64url')
  return { ...payload, signature: { ...header, value } }
}

export function validSignature(purpose: Purpose, source: unknown, key: KeyObject): boolean {
  try {
    const { signature, ...payload } = source as Signed<object>
    if (
      !signature ||
      signature.keyId !== header.keyId ||
      signature.algorithm !== header.algorithm ||
      Object.keys(signature).length !== 3 ||
      key.asymmetricKeyType !== 'ed25519'
    )
      return false
    const signatureBytes = Buffer.from(signature.value, 'base64url')
    return (
      signatureBytes.toString('base64url') === signature.value &&
      verify(null, bytes(purpose, payload), key, signatureBytes)
    )
  } catch {
    return false
  }
}
