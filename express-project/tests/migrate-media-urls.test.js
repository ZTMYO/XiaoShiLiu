const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('fs')
const os = require('os')
const path = require('path')

const {
  classifyMediaValue,
  resolveLegacyHash,
  createMediaIndex,
  sniffExtension,
  detectExtension,
  collectLegacyFiles,
  planFileMigrations,
  applyFileMigrations,
  mediaFilePath,
  migrateColumn
} = require('../scripts/migrate-media-urls')

const HASH_A = 'a'.repeat(64)
const HASH_B = 'b'.repeat(64)

const PNG_HEADER = Buffer.concat([
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  Buffer.from('fake-png-body')
])

const MP4_HEADER = Buffer.concat([
  Buffer.from([0x00, 0x00, 0x00, 0x18]),
  Buffer.from('ftypisom'),
  Buffer.from('fake-mp4-body')
])

function createTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'xiaoshiliu-migrate-'))
}

function writeFile(root, relativePath, content) {
  const filePath = path.join(root, relativePath)
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content)
  return filePath
}

test('识别新地址、旧地址与外链', () => {
  assert.deepEqual(classifyMediaValue(`/api/media/${HASH_A}`), { type: 'new', hash: HASH_A })
  assert.deepEqual(classifyMediaValue(HASH_A), { type: 'new', hash: HASH_A })

  assert.deepEqual(classifyMediaValue('/api/files/images/a.jpg'), {
    type: 'legacy',
    kind: 'images',
    name: 'a.jpg',
    raw: '/api/files/images/a.jpg'
  })

  assert.equal(
    classifyMediaValue('https://example.com/api/files/videos/b.mp4').name,
    'b.mp4'
  )
  assert.equal(
    classifyMediaValue('https://example.com/api/files/videos/b.mp4').kind,
    'videos'
  )

  // 老版本把服务器绝对路径（Windows 反斜杠）写进库
  const windowsValue = classifyMediaValue('C:\\app\\express-project\\uploads\\images\\c.png')
  assert.equal(windowsValue.type, 'legacy')
  assert.equal(windowsValue.kind, 'images')
  assert.equal(windowsValue.name, 'c.png')

  assert.equal(classifyMediaValue('/uploads/videos/d.mov').name, 'd.mov')
  assert.equal(classifyMediaValue('https://cdn.example.com/remote.jpg').type, 'other')
  assert.equal(classifyMediaValue('/api/media/not-a-hash').type, 'other')
  assert.equal(classifyMediaValue('').type, 'empty')
})

test('旧文件名编码后能解码，目录信息不丢', () => {
  const ref = classifyMediaValue('/api/files/images/%E5%9B%BE%E7%89%87.jpg')
  assert.equal(ref.type, 'legacy')
  assert.equal(ref.name, '图片.jpg')
})

test('按文件头判断扩展名，扩展名不可信时以内容为准', () => {
  assert.equal(sniffExtension(PNG_HEADER), '.png')
  assert.equal(sniffExtension(MP4_HEADER), '.mp4')
  assert.equal(sniffExtension(Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])), '.gif')
  assert.equal(sniffExtension(Buffer.from('hello')), null)

  // 老文件曾经允许任意扩展名，读取端只认白名单扩展名
  assert.equal(detectExtension('photo.txt', PNG_HEADER), '.png')
  assert.equal(detectExtension('clip.mov', MP4_HEADER), '.mp4')
  assert.equal(detectExtension('note.bin', Buffer.from('hello')), null)
  assert.equal(detectExtension('pic.jpeg', Buffer.from('broken')), '.jpeg')
})

test('解析哈希：文件名自带哈希优先，其次查索引，歧义时不猜', () => {
  const index = createMediaIndex()
  index.add('images', 'same.png', HASH_A)
  index.add('videos', 'same.png', HASH_B)
  index.add('images', 'unique.png', HASH_B)

  assert.equal(resolveLegacyHash({ kind: 'images', name: HASH_A }, index), HASH_A)
  assert.equal(
    resolveLegacyHash({ kind: 'videos', name: `${HASH_A}_1710000000_original.mp4` }, index),
    HASH_A
  )
  assert.equal(resolveLegacyHash({ kind: 'images', name: 'unique.png' }, index), HASH_B)
  assert.equal(resolveLegacyHash({ kind: 'images', name: 'same.png' }, index), HASH_A)

  // 查不到的名字不猜，交给调用方计入未解析
  assert.equal(resolveLegacyHash({ kind: 'images', name: 'missing.png' }, index), null)
})

test('文件迁移：预览不动盘，执行后落内容寻址布局并去重', async () => {
  const root = createTempDir()
  const pngA = writeFile(root, 'images/a.png', PNG_HEADER)
  const pngB = writeFile(root, 'images/b.txt', PNG_HEADER) // 同内容、错误扩展名
  const mp4 = writeFile(root, 'videos/c.mp4', MP4_HEADER)

  const { files, skipped } = await collectLegacyFiles(root)
  assert.equal(files.length, 3)
  assert.equal(skipped.length, 0)

  const { operations } = await planFileMigrations(root, files)
  assert.equal(operations.length, 3)
  assert.ok(operations.every((operation) => operation.hash.length === 64))
  assert.ok(operations.some((operation) => operation.ext === '.png'))

  // 预览：不创建目标目录
  const preview = await applyFileMigrations(operations, { apply: false })
  assert.equal(preview.planned, 3)
  assert.ok(fs.existsSync(pngA) && fs.existsSync(pngB) && fs.existsSync(mp4))

  // 执行：两张同内容图片去重成一份，旧文件全部消失
  const applied = await applyFileMigrations(operations, { apply: true })
  assert.equal(applied.moved + applied.deduplicated, 3)
  assert.equal(applied.deduplicated, 1)

  const pngHash = operations.find((operation) => operation.ext === '.png').hash
  const movedPng = mediaFilePath(root, pngHash, '.png')
  assert.ok(fs.existsSync(movedPng))
  assert.deepEqual(fs.readFileSync(movedPng), PNG_HEADER)
  assert.equal(fs.existsSync(pngA), false)
  assert.equal(fs.existsSync(pngB), false)
  assert.equal(fs.existsSync(mp4), false)

  const mp4Hash = operations.find((operation) => operation.ext === '.mp4').hash
  assert.ok(fs.existsSync(mediaFilePath(root, mp4Hash, '.mp4')))
})

test('改写数据库：只改能解析的旧地址，未解析的进报告', async () => {
  const index = createMediaIndex()
  index.add('images', 'known.jpg', HASH_A)

  const rows = [
    { id: 1, value: '/api/files/images/known.jpg' },
    { id: 2, value: `https://example.com/api/files/videos/${HASH_B}.mp4` },
    { id: 3, value: '/uploads/images/missing.jpg' },
    { id: 4, value: `/api/media/${HASH_A}` },
    { id: 5, value: 'https://cdn.example.com/remote.jpg' }
  ]

  const updates = []
  let selectCount = 0
  const connection = {
    query: async (sql, params) => {
      if (sql.startsWith('SELECT')) {
        selectCount += 1
        return selectCount === 1 ? [rows] : [[]]
      }
      updates.push({ sql, params })
      return [{ affectedRows: 1 }]
    },
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {}
  }

  const stats = {}
  const unresolved = []
  await migrateColumn(connection, {
    table: 'post_images',
    column: 'image_url',
    batchSize: 200,
    apply: true,
    index,
    stats,
    unresolved
  })

  assert.deepEqual(
    updates.map((update) => update.params),
    [
      ['/api/media/' + HASH_A, 1],
      ['/api/media/' + HASH_B, 2]
    ]
  )
  assert.equal(unresolved.length, 1)
  assert.equal(unresolved[0].id, 3)
  assert.equal(stats['post_images.image_url'].updated, 2)
  assert.equal(stats['post_images.image_url'].ignored, 3)
})

test('预览模式不产生 UPDATE', async () => {
  const index = createMediaIndex()
  index.add('images', 'known.jpg', HASH_A)

  const updates = []
  let selectCount = 0
  const connection = {
    query: async (sql, params) => {
      if (sql.startsWith('SELECT')) {
        selectCount += 1
        return selectCount === 1 ? [[{ id: 1, value: '/api/files/images/known.jpg' }]] : [[]]
      }
      updates.push({ sql, params })
      return [{}]
    },
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {}
  }

  const stats = {}
  await migrateColumn(connection, {
    table: 'users',
    column: 'avatar',
    batchSize: 10,
    apply: false,
    index,
    stats,
    unresolved: []
  })

  assert.equal(updates.length, 0)
  assert.equal(stats['users.avatar'].updated, 1)
})
