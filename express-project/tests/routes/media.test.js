const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')
const request = require('supertest')

const app = require('../../app')
const config = require('../../config/config')

const originalUploadDir = config.upload.local.uploadDir
let tempRoot

test.beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xsl-media-route-'))
  config.upload.local.uploadDir = tempRoot
})

test.afterEach(() => {
  config.upload.local.uploadDir = originalUploadDir
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function storeMedia(content, ext) {
  const hash = crypto.createHash('sha256').update(content).digest('hex')
  const dir = path.join(tempRoot, hash.slice(0, 2), hash.slice(2, 4), hash)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${hash}${ext}`), content)
  return hash
}

function binaryParser(res, callback) {
  const chunks = []
  res.on('data', (chunk) => chunks.push(chunk))
  res.on('end', () => callback(null, Buffer.concat(chunks)))
}

test('GET /api/media/:hash 返回本地媒体内容并带长期缓存与 nosniff', async () => {
  const content = Buffer.from('fake-image-content')
  const hash = storeMedia(content, '.jpg')

  const res = await request(app)
    .get(`/api/media/${hash}`)
    .buffer(true)
    .parse(binaryParser)

  assert.equal(res.status, 200)
  assert.equal(res.headers['x-content-type-options'], 'nosniff')
  assert.match(res.headers['content-type'], /^image\/jpeg/)
  assert.match(res.headers['cache-control'], /immutable/)
  assert.match(res.headers['cache-control'], /max-age=31536000/)
  assert.deepEqual(res.body, content)
})

test('GET /api/media/:hash 支持 Range 分段请求', async () => {
  const content = Buffer.from('0123456789abcdef')
  const hash = storeMedia(content, '.jpg')

  const res = await request(app)
    .get(`/api/media/${hash}`)
    .set('Range', 'bytes=4-9')
    .buffer(true)
    .parse(binaryParser)

  assert.equal(res.status, 206)
  assert.equal(res.headers['content-range'], `bytes 4-9/${content.length}`)
  assert.deepEqual(res.body, Buffer.from('456789'))
})

test('GET /api/media/:hash 对非法哈希返回 400，对不存在的文件返回 404', async () => {
  const invalid = await request(app).get('/api/media/not-a-hash')
  assert.equal(invalid.status, 400)
  assert.deepEqual(invalid.body, { code: 400, message: '文件访问失败' })

  const uppercase = await request(app).get(`/api/media/${'A'.repeat(64)}`)
  assert.equal(uppercase.status, 400)
  assert.equal(uppercase.body.code, 400)

  const missing = await request(app).get(`/api/media/${'b'.repeat(64)}`)
  assert.equal(missing.status, 404)
  assert.deepEqual(missing.body, { code: 404, message: '文件访问失败' })
})

test('GET /api/media/:hash 目录存在但没有白名单扩展名时返回 404', async () => {
  const hash = storeMedia('plain text', '.txt')
  const res = await request(app).get(`/api/media/${hash}`)
  assert.equal(res.status, 404)
  assert.deepEqual(res.body, { code: 404, message: '文件访问失败' })
})
