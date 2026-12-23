const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const crypto = require('node:crypto')

const config = require('../../config/config')
const {
  uploadToImageHost,
  saveImageToLocal,
  saveVideoToLocal,
  uploadImageToR2,
  uploadVideoToR2,
  uploadImageToOSS,
  uploadVideoToOSS,
  uploadImage,
  uploadVideo,
  uploadFile
} = require('../../utils/uploadHelper')

const originalUploadDir = config.upload.local.uploadDir
const originalImageStrategy = config.upload.image.strategy
const originalVideoStrategy = config.upload.video.strategy
const originals = {
  imagehost: config.upload.image.imagehost,
  imageR2: config.upload.image.r2,
  imageOss: config.upload.image.aliyun,
  videoR2: config.upload.video.r2,
  videoOss: config.upload.video.aliyun
}

let tempRoot

test.beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xsl-upload-helper-'))
  config.upload.local.uploadDir = tempRoot
})

test.afterEach(() => {
  config.upload.local.uploadDir = originalUploadDir
  config.upload.image.strategy = originalImageStrategy
  config.upload.video.strategy = originalVideoStrategy
  config.upload.image.imagehost = originals.imagehost
  config.upload.image.r2 = originals.imageR2
  config.upload.image.aliyun = originals.imageOss
  config.upload.video.r2 = originals.videoR2
  config.upload.video.aliyun = originals.videoOss
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function hashOf(buffer) {
  return crypto.createHash('sha256').update(buffer).digest('hex')
}

function storedPath(buffer, ext) {
  const hash = hashOf(buffer)
  return path.join(tempRoot, hash.slice(0, 2), hash.slice(2, 4), hash, `${hash}${ext}`)
}

function silenceConsoleError() {
  const original = console.error
  console.error = () => {}
  return () => {
    console.error = original
  }
}

test('saveImageToLocal 用内容 SHA-256 分片落盘并返回内容寻址 URL', async () => {
  const buffer = Buffer.from('fake-png-bytes')
  const result = await saveImageToLocal(buffer, 'photo.PNG', 'image/png')
  const hash = hashOf(buffer)

  assert.deepEqual(result, { success: true, url: `/api/media/${hash}` })
  const filePath = storedPath(buffer, '.png')
  assert.deepEqual(fs.readFileSync(filePath), buffer)
  assert.ok(!JSON.stringify(result).includes(tempRoot), '响应不应暴露服务器绝对路径')
})

test('saveImageToLocal 相同内容重复上传命中同一文件', async () => {
  const buffer = Buffer.from('same-image')
  const first = await saveImageToLocal(buffer, 'a.png', 'image/png')
  const second = await saveImageToLocal(buffer, '完全不同的名字.png', 'image/png')

  assert.deepEqual(first, second, 'URL 只由内容哈希决定')
  const hash = hashOf(buffer)
  const dir = path.join(tempRoot, hash.slice(0, 2), hash.slice(2, 4), hash)
  assert.deepEqual(fs.readdirSync(dir), [`${hash}.png`])
})

test('saveImageToLocal 对未知 MIME 回退到原扩展名，无扩展名时回退 .jpg', async () => {
  const buffer = Buffer.from('fallback-image')

  const fromName = await saveImageToLocal(buffer, 'photo.WEBP', 'application/octet-stream')
  assert.equal(fromName.success, true)
  assert.ok(fs.existsSync(storedPath(buffer, '.WEBP')))

  const fromNone = await saveImageToLocal(buffer, 'blob', 'application/octet-stream')
  assert.equal(fromNone.success, true)
  assert.ok(fs.existsSync(storedPath(buffer, '.jpg')))
})

test('saveVideoToLocal 用 MIME 决定扩展名并返回内容寻址 URL', async () => {
  const buffer = Buffer.from('fake-video-bytes')
  const result = await saveVideoToLocal(buffer, 'clip.mov', 'video/mp4')
  const hash = hashOf(buffer)

  assert.deepEqual(result, { success: true, url: `/api/media/${hash}` })
  assert.deepEqual(fs.readFileSync(storedPath(buffer, '.mp4')), buffer)
})

test('saveVideoToLocal 对未知 MIME 使用原扩展名，无扩展名时回退 .mp4', async () => {
  const buffer = Buffer.from('fallback-video')

  const fromName = await saveVideoToLocal(buffer, 'clip.WEBM', 'application/octet-stream')
  assert.equal(fromName.success, true)
  assert.ok(fs.existsSync(storedPath(buffer, '.WEBM')))

  const fromNone = await saveVideoToLocal(buffer, 'blob', 'application/octet-stream')
  assert.equal(fromNone.success, true)
  assert.ok(fs.existsSync(storedPath(buffer, '.mp4')))
})

test('saveImageToLocal 写入失败时返回 success:false 而不抛出', async () => {
  const restore = silenceConsoleError()
  try {
    config.upload.local.uploadDir = path.join(tempRoot, '\0invalid')
    const result = await saveImageToLocal(Buffer.from('x'), 'a.png', 'image/png')
    assert.equal(result.success, false)
    assert.equal(typeof result.message, 'string')
    assert.ok(result.message.length > 0)
  } finally {
    restore()
  }
})

test('uploadImage / uploadVideo 按策略分发，未知策略返回失败', async () => {
  config.upload.image.strategy = 'local'
  const image = await uploadImage(Buffer.from('img'), 'a.png', 'image/png')
  assert.equal(image.success, true)
  assert.match(image.url, /^\/api\/media\/[a-f0-9]{64}$/)

  config.upload.image.strategy = 'unknown-strategy'
  assert.deepEqual(await uploadImage(Buffer.from('img'), 'a.png', 'image/png'), {
    success: false,
    message: '未知的图片上传策略'
  })

  config.upload.video.strategy = 'local'
  const video = await uploadVideo(Buffer.from('vid'), 'a.mp4', 'video/mp4')
  assert.equal(video.success, true)
  assert.match(video.url, /^\/api\/media\/[a-f0-9]{64}$/)

  config.upload.video.strategy = 'unknown-strategy'
  assert.deepEqual(await uploadVideo(Buffer.from('vid'), 'a.mp4', 'video/mp4'), {
    success: false,
    message: '未知的视频上传策略'
  })
})

test('uploadFile 根据 mimetype 分发图片/视频，其它类型直接拒绝', async () => {
  config.upload.image.strategy = 'local'
  config.upload.video.strategy = 'local'

  const image = await uploadFile(Buffer.from('img2'), 'a.png', 'image/png')
  assert.equal(image.success, true)

  const video = await uploadFile(Buffer.from('vid2'), 'a.mp4', 'video/mp4')
  assert.equal(video.success, true)

  assert.deepEqual(await uploadFile(Buffer.from('txt'), 'a.txt', 'text/plain'), {
    success: false,
    message: '不支持的文件类型'
  })
})

test('第三方存储配置不完整时返回可读失败信息而不是抛出异常', async () => {
  const restore = silenceConsoleError()
  try {
    config.upload.image.imagehost = {}
    config.upload.image.r2 = {}
    config.upload.image.aliyun = {}
    config.upload.video.r2 = {}
    config.upload.video.aliyun = {}
    const buffer = Buffer.from('x')

    assert.deepEqual(await uploadToImageHost(buffer, 'a.png', 'image/png'), {
      success: false,
      message: '图床配置不完整，缺少apiUrl'
    })
    assert.deepEqual(await uploadImageToR2(buffer, 'a.png', 'image/png'), {
      success: false,
      message: 'Cloudflare R2 配置不完整'
    })
    assert.deepEqual(await uploadImageToOSS(buffer, 'a.png', 'image/png'), {
      success: false,
      message: '阿里云 OSS 配置不完整'
    })
    assert.deepEqual(await uploadVideoToR2(buffer, 'a.mp4', 'video/mp4'), {
      success: false,
      message: 'Cloudflare R2 配置不完整'
    })
    assert.deepEqual(await uploadVideoToOSS(buffer, 'a.mp4', 'video/mp4'), {
      success: false,
      message: '阿里云 OSS 配置不完整'
    })
  } finally {
    restore()
  }
})
