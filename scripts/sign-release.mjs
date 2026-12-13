import { createHash, sign } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { packageName, readManifest, targets, versionParts } from '../src/main/release.ts'

const [version, directory] = process.argv.slice(2)
versionParts(version)
const files = []
for (const target of Object.keys(targets)) {
  const name = packageName(version, target)
  const path = join(directory, name)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk)
  files.push({ name, size: (await stat(path)).size, sha256: hash.digest('hex') })
}

const payload = JSON.stringify({ version, files })
const signature = sign(null, Buffer.from(payload), process.env.UPDATE_SIGNING_KEY).toString('base64')
const manifest = JSON.stringify({ payload, signature })
// Fail the release if the signing secret doesn't match this build's embedded public key.
for (const target of Object.keys(targets)) readManifest(manifest, target)
await writeFile(join(directory, 'update.json'), manifest)
await writeFile(join(directory, 'SHA256SUMS'), files.map(f => `${f.sha256}  ${f.name}\n`).join(''))
