import { createHash, createVerify } from 'node:crypto'

// Chromium components/crx_file/crx3.proto. Only length-delimited fields are used.
function fields(buffer: Buffer) {
  let pos = 0
  function integer() {
    let value = 0
    for (let shift = 0; shift <= 28 && pos < buffer.length; shift += 7) {
      const byte = buffer[pos++]
      value += (byte & 127) * 2 ** shift
      if (byte < 128) return value
    }
    throw new Error('CRX3 头部无效')
  }
  const result = new Map<number, Buffer[]>()
  while (pos < buffer.length) {
    const tag = integer()
    const size = integer()
    if (tag % 8 !== 2 || pos + size > buffer.length) throw new Error('CRX3 字段无效')
    const key = Math.floor(tag / 8)
    const list = result.get(key) ?? []
    if (list.length >= 16 || result.size > 32) throw new Error('CRX3 字段过多')
    list.push(buffer.subarray(pos, pos + size))
    result.set(key, list)
    pos += size
  }
  return result
}

function single(data: Map<number, Buffer[]>, key: number) {
  const values = data.get(key)
  if (values?.length !== 1) throw new Error('CRX3 签名信息无效')
  return values[0]
}

const digest = (key: Buffer) => createHash('sha256').update(key).digest()
export function extensionId(key: Buffer) {
  return digest(key).subarray(0, 16).toString('hex').replace(/./g, c => String.fromCharCode(97 + parseInt(c, 16)))
}

// Chromium components/crx_file/crx_verifier.cc, production Web Store publisher.
const publisher = '61f7f2a6bfcf74cd0bc1fe2497cc9b04254c658f79f2145392867ea8366367cf'

export function verifyCrx(file: Buffer, storeId?: string) {
  if (file.length < 12 || file.toString('latin1', 0, 4) !== 'Cr24' || file.readUInt32LE(4) !== 3) {
    throw new Error('仅支持 CRX3 格式，请检查安装包或商店链接')
  }
  const size = file.readUInt32LE(8)
  if (size > 1_048_576 || size + 12 >= file.length) throw new Error('CRX3 头部长度无效')
  const header = fields(file.subarray(12, size + 12))
  const archive = file.subarray(size + 12)
  const signed = single(header, 10000)
  const id = single(fields(signed), 1)
  const length = Buffer.alloc(4)
  length.writeUInt32LE(signed.length)
  let developer: Buffer | undefined
  let published = false
  for (const proof of [...header.get(2) ?? [], ...header.get(3) ?? []]) {
    const parts = fields(proof)
    const key = single(parts, 1)
    const hash = digest(key)
    const isDeveloper = hash.subarray(0, 16).equals(id)
    const isPublisher = hash.toString('hex') === publisher
    if (!isDeveloper && !isPublisher) continue
    const verifier = createVerify('sha256')
    verifier.update('CRX3 SignedData\0').update(length).update(signed).update(archive)
    if (!verifier.verify({ key, format: 'der', type: 'spki' }, single(parts, 2))) {
      throw new Error('CRX3 签名验证失败')
    }
    if (isDeveloper) developer = key
    if (isPublisher) published = true
  }
  if (!developer || (storeId && (!published || extensionId(developer) !== storeId))) {
    throw new Error('扩展 ID 或商店签名验证失败')
  }
  return { archive, key: developer }
}
