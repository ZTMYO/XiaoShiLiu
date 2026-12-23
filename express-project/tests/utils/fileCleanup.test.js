const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const fsp = fs.promises
const os = require('node:os')
const path = require('node:path')

const config = require('../../config/config')
const { getMediaDir } = require('../../utils/fileHelpers')
const { deleteLocalMedia, batchCleanupFiles } = require('../../utils/fileCleanup')

const originalUploadDir = config.upload.local.uploadDir
const originalRm = fsp.rm
let tempRoot

test.beforeEach(() => {
  tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xsl-file-cleanup-'))
  config.upload.local.uploadDir = tempRoot
})

test.afterEach(() => {
  config.upload.local.uploadDir = originalUploadDir
  fsp.rm = originalRm
  fs.rmSync(tempRoot, { recursive: true, force: true })
})

function storeMedia(hash, ext = '.jpg') {
  const dir = getMediaDir(hash)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${hash}${ext}`), 'content')
  return dir
}

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)
const HASH_C = 'c'.repeat(64)

test('deleteLocalMedia 删除本地内容寻址目录，重复调用与非法地址均幂等', async () => {
  const dir = storeMedia(HASH_A)
  const unrelated = path.join(tempRoot, 'keep.txt')
  fs.writeFileSync(unrelated, 'keep')

  assert.equal(await deleteLocalMedia(`/api/media/${HASH_A}`), true)
  assert.equal(fs.existsSync(dir), false)
  assert.equal(await deleteLocalMedia(`/api/media/${HASH_A}`), true, '重复删除应仍视为成功')

  for (const value of [
    undefined,
    null,
    123,
    'https://cdn.example.com/a.png',
    '/api/files/' + HASH_A,
    '/api/media/not-a-hash',
    '/api/media/' + HASH_A + '/extra'
  ]) {
    assert.equal(await deleteLocalMedia(value), true)
  }
  assert.equal(fs.existsSync(unrelated), true, '非本系统媒体地址不应误删其它文件')
})

test('batchCleanupFiles 统计视频与封面的删除结果并跳过云端地址', async () => {
  const videoDir = storeMedia(HASH_A)
  const coverDir = storeMedia(HASH_B, '.png')

  const result = await batchCleanupFiles(
    [`/api/media/${HASH_A}`, 'https://cdn.example.com/video.mp4', null, ''],
    [`/api/media/${HASH_B}`, '/api/media/xyz', undefined]
  )

  assert.deepEqual(result, {
    success: true,
    deletedCount: 2,
    failedCount: 0,
    errors: [],
    videoFiles: { success: true, deletedCount: 1, failedCount: 0, errors: [] },
    coverFiles: { success: true, deletedCount: 1, failedCount: 0, errors: [] }
  })
  assert.equal(fs.existsSync(videoDir), false)
  assert.equal(fs.existsSync(coverDir), false)
})

test('batchCleanupFiles 默认入参返回全零成功结果', async () => {
  const result = await batchCleanupFiles()
  assert.deepEqual(result, {
    success: true,
    deletedCount: 0,
    failedCount: 0,
    errors: [],
    videoFiles: { success: true, deletedCount: 0, failedCount: 0, errors: [] },
    coverFiles: { success: true, deletedCount: 0, failedCount: 0, errors: [] }
  })
})

test('单个文件删除失败会计入 failedCount/errors，整体 success 为 false', async () => {
  const originalConsoleError = console.error
  console.error = () => {}
  try {
    fsp.rm = async () => {
      throw new Error('permission denied')
    }

    assert.equal(await deleteLocalMedia(`/api/media/${HASH_A}`), false)

    const result = await batchCleanupFiles(
      [`/api/media/${HASH_A}`, `/api/media/${HASH_B}`],
      [`/api/media/${HASH_C}`]
    )

    assert.equal(result.success, false)
    assert.equal(result.deletedCount, 0)
    assert.equal(result.failedCount, 3)
    assert.deepEqual(result.errors, [
      `删除文件失败: /api/media/${HASH_A}`,
      `删除文件失败: /api/media/${HASH_B}`,
      `删除文件失败: /api/media/${HASH_C}`
    ])
    assert.equal(result.videoFiles.success, false)
    assert.equal(result.videoFiles.failedCount, 2)
    assert.equal(result.coverFiles.success, false)
    assert.equal(result.coverFiles.failedCount, 1)
  } finally {
    console.error = originalConsoleError
  }
})
