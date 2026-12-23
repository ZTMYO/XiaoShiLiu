const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const config = require('../../config/config')
const { getMediaDir, resolveMediaFile, parseSize } = require('../../utils/fileHelpers')

const originalUploadDir = config.upload.local.uploadDir
let tempRoot
let previousCwd

test.beforeEach(() => {
  previousCwd = process.cwd()
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xsl-file-helpers-'))
  config.upload.local.uploadDir = tempRoot
})

test.afterEach(() => {
  process.chdir(previousCwd)
  config.upload.local.uploadDir = originalUploadDir
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function hashOf(text) {
  return crypto.createHash('sha256').update(text).digest('hex')
}

function writeMedia(hash, ext, content = 'x') {
  const dir = getMediaDir(hash)
  fs.mkdirSync(dir, { recursive: true })
  const filePath = path.join(dir, `${hash}${ext}`)
  fs.writeFileSync(filePath, content)
  return filePath
}

test('getMediaDir 按内容寻址规则返回两级分片目录', () => {
  const hash = hashOf('media')
  assert.equal(getMediaDir(hash), path.join(tempRoot, hash.slice(0, 2), hash.slice(2, 4), hash))
})

test('parseSize 支持 b/kb/mb/gb 单位并向下取整', () => {
  assert.equal(parseSize('10'), 10)
  assert.equal(parseSize('10b'), 10)
  assert.equal(parseSize('10 B'), 10)
  assert.equal(parseSize('1kb'), 1024)
  assert.equal(parseSize('1.5 KB'), 1536)
  assert.equal(parseSize('2MB'), 2 * 1024 * 1024)
  assert.equal(parseSize('1 gb'), 1024 * 1024 * 1024)
  assert.equal(parseSize('1.9b'), 1)
  for (const value of ['', 'abc', '1tb', '1.5.5mb', '-1mb', '1mbx']) {
    assert.equal(parseSize(value), null)
  }
})

test('resolveMediaFile 忽略非法哈希并安全返回 null', async () => {
  assert.equal(await resolveMediaFile('a'.repeat(63)), null)
  assert.equal(await resolveMediaFile('A'.repeat(64)), null)
  assert.equal(await resolveMediaFile('../' + 'a'.repeat(61)), null)
  assert.equal(await resolveMediaFile(undefined), null)
  assert.equal(await resolveMediaFile(null), null)
})

test('resolveMediaFile 找不到目录或白名单扩展名时返回 null', async () => {
  const missingHash = hashOf('missing')
  assert.equal(await resolveMediaFile(missingHash), null)

  const hash = hashOf('txt only')
  const dir = getMediaDir(hash)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${hash}.txt`), 'not allowed')
  assert.equal(await resolveMediaFile(hash), null)
})

test('resolveMediaFile 找到白名单扩展名并按 EXTENSIONS 顺序选择', async () => {
  const imageHash = hashOf('image')
  const imagePath = writeMedia(imageHash, '.png')
  assert.equal(await resolveMediaFile(imageHash), imagePath)

  const multiHash = hashOf('multi')
  writeMedia(multiHash, '.png')
  const jpgPath = writeMedia(multiHash, '.jpg')
  assert.equal(await resolveMediaFile(multiHash), jpgPath)
})

test('getMediaDir 对相对 uploadDir 按当前工作目录解析', () => {
  config.upload.local.uploadDir = 'uploads'
  const hash = hashOf('cwd')
  process.chdir(tempRoot)
  assert.equal(
    getMediaDir(hash),
    path.join(tempRoot, 'uploads', hash.slice(0, 2), hash.slice(2, 4), hash)
  )
})
