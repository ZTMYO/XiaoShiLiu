const test = require('node:test')
const assert = require('node:assert/strict')
const request = require('supertest')

const app = require('../../app')
const { pool } = require('../../config/config')
const { generateAccessToken } = require('../../utils/jwt')

const originalExecute = pool.execute
const originalQuery = pool.query
const originalLog = console.log

const USER = { id: 7, user_id: 'alice', nickname: '小石榴', avatar: null, is_active: 1 }
const TOKEN = generateAccessToken({ userId: USER.id })
const AUTH_HEADER = `Bearer ${TOKEN}`
const IMAGE_URL = 'https://example.com/old-image.jpg'

test.beforeEach(() => {
  console.log = () => {}
})

test.afterEach(() => {
  pool.execute = originalExecute
  pool.query = originalQuery
  console.log = originalLog
})

/**
 * 给更新接口安装有状态的数据库替身。
 * 只实现更新笔记/草稿会走到的查询，并把图片、标签的增删改成可观察的内存数据。
 */
function installFakePool(options = {}) {
  const {
    postType = 1,
    postStatus = 2,
    title = '原有标题',
    content = '原有正文',
    categoryId = 2,
    images = [],
    tags = []
  } = options

  const calls = []
  const queryCalls = []
  let storedImages = images.map(image => ({ ...image }))
  let storedTags = tags.map(tag => ({ ...tag }))
  let nextImageId = 100
  let nextTagId = 10

  const tagIds = new Map(tags.map(tag => [tag.name, tag.id]))

  pool.execute = async (sql, params = []) => {
    calls.push({ sql, params })

    if (sql.startsWith('SELECT id, user_id, nickname, avatar, is_active FROM users')) {
      return [[USER]]
    }
    if (sql.startsWith('SELECT id FROM user_sessions')) {
      return [[{ id: 1 }]]
    }
    if (sql.startsWith('SELECT user_id, type, status, title, content, category_id FROM posts WHERE id = ?')) {
      return [[{ user_id: USER.id, type: postType, status: postStatus, title, content, category_id: categoryId }]]
    }
    if (sql.startsWith('UPDATE posts SET title = ?')) {
      return [{ affectedRows: 1 }]
    }
    if (sql.includes('FROM post_images WHERE post_id = ?')) {
      return [storedImages]
    }
    if (sql.startsWith('DELETE FROM post_images WHERE post_id = ?')) {
      const affectedRows = storedImages.length
      storedImages = []
      return [{ affectedRows }]
    }
    if (sql.startsWith('INSERT INTO post_images')) {
      const id = nextImageId++
      const [postId, imageUrl, idx, description] = params
      storedImages.push({
        id,
        post_id: postId,
        image_url: imageUrl,
        idx,
        description,
        description_status: params.length > 4 ? params[4] : (description ? 2 : 0)
      })
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (sql.startsWith('SELECT t.id, t.name FROM tags t JOIN post_tags')) {
      return [storedTags]
    }
    if (sql.startsWith('DELETE FROM post_tags WHERE post_id = ?')) {
      const affectedRows = storedTags.length
      storedTags = []
      return [{ affectedRows }]
    }
    if (sql.startsWith('SELECT id FROM tags WHERE name = ?')) {
      const id = tagIds.get(params[0])
      return [id === undefined ? [] : [{ id }]]
    }
    if (sql.startsWith('INSERT INTO tags (name) VALUES (?)')) {
      const id = nextTagId++
      tagIds.set(params[0], id)
      return [{ insertId: id, affectedRows: 1 }]
    }
    if (sql.startsWith('INSERT INTO post_tags')) {
      return [{ insertId: 1, affectedRows: 1 }]
    }
    if (sql.startsWith('UPDATE tags SET use_count = GREATEST')) {
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('UPDATE tags SET use_count = use_count + 1')) {
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('INSERT INTO audit')) {
      return [{ insertId: 1, affectedRows: 1 }]
    }
    if (sql.includes('INSERT INTO post_index_jobs')) {
      return [{ affectedRows: 1 }]
    }

    throw new Error(`Unexpected execute SQL: ${sql}`)
  }

  pool.query = async (sql, params = []) => {
    queryCalls.push({ sql, params })

    if (sql.startsWith('DELETE FROM image_description_jobs')) {
      return [{ affectedRows: 1 }]
    }
    if (sql.includes('FROM post_images WHERE id IN (?)')) {
      const ids = params[0].map(Number)
      return [storedImages.filter(image => ids.includes(Number(image.id)))]
    }

    throw new Error(`Unexpected query SQL: ${sql}`)
  }

  return { calls, queryCalls }
}

function includesSql(calls, fragment) {
  return calls.some(call => call.sql.includes(fragment))
}

function getPostUpdate(calls) {
  return calls.find(call => call.sql.startsWith('UPDATE posts SET title = ?'))
}

function hasPostImageWrite(calls) {
  return calls.some(call => {
    return call.sql.includes('FROM post_images')
      || call.sql.includes('DELETE FROM post_images')
      || call.sql.includes('INSERT INTO post_images')
  })
}

function hasPostTagWrite(calls) {
  return calls.some(call => {
    return call.sql.includes('JOIN post_tags')
      || call.sql.includes('DELETE FROM post_tags')
      || call.sql.includes('INSERT INTO post_tags')
      || call.sql.includes('UPDATE tags SET use_count')
  })
}

test('PUT /api/posts/:id 未传 images 和 tags 时保留原图片与标签', async () => {
  const fake = installFakePool({
    images: [{ id: 11, image_url: IMAGE_URL, description: '原有描述', description_status: 2 }],
    tags: [{ id: 1, name: '学习' }]
  })

  const res = await request(app)
    .put('/api/posts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ title: '只改标题' })

  assert.equal(res.status, 200)
  assert.equal(res.body.code, 200)
  assert.ok(includesSql(fake.calls, 'UPDATE posts SET title = ?'))
  assert.deepEqual(
    getPostUpdate(fake.calls).params.slice(0, 3),
    ['只改标题', '原有正文', 2],
    '未传的 content/category_id 应保持原值'
  )
  assert.equal(hasPostImageWrite(fake.calls), false, '未传 images 不应查询、删除或重建图片')
  assert.equal(hasPostTagWrite(fake.calls), false, '未传 tags 不应改写标签关联或使用次数')
  assert.equal(fake.queryCalls.length, 0, '未传 images 不应清理或创建图片描述任务')
})

test('PUT /api/posts/:id 显式传空数组时仍清空图片与标签', async () => {
  const fake = installFakePool({
    images: [{ id: 11, image_url: IMAGE_URL, description: '原有描述', description_status: 2 }],
    tags: [{ id: 1, name: '学习' }]
  })

  const res = await request(app)
    .put('/api/posts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ title: '清空媒体', content: '正文', category_id: 2, images: [], tags: [] })

  assert.equal(res.status, 200)
  assert.ok(includesSql(fake.calls, 'DELETE FROM post_images WHERE post_id = ?'))
  assert.ok(includesSql(fake.calls, 'DELETE FROM post_tags WHERE post_id = ?'))
  assert.ok(includesSql(fake.calls, 'UPDATE tags SET use_count = GREATEST(use_count - 1, 0)'))
  assert.equal(includesSql(fake.calls, 'INSERT INTO post_images'), false)
  assert.equal(includesSql(fake.calls, 'INSERT INTO post_tags'), false)
  assert.ok(fake.queryCalls.some(call => call.sql.startsWith('DELETE FROM image_description_jobs')))
})

test('PUT /api/posts/:id 只传 images 时只替换图片，不动标签', async () => {
  const fake = installFakePool({
    images: [{ id: 11, image_url: IMAGE_URL, description: '原有描述', description_status: 2 }],
    tags: [{ id: 1, name: '学习' }]
  })

  const res = await request(app)
    .put('/api/posts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ images: [IMAGE_URL] })

  assert.equal(res.status, 200)
  assert.deepEqual(getPostUpdate(fake.calls).params.slice(0, 3), ['原有标题', '原有正文', 2])
  assert.ok(includesSql(fake.calls, 'DELETE FROM post_images WHERE post_id = ?'))
  assert.ok(includesSql(fake.calls, 'INSERT INTO post_images'))
  assert.equal(hasPostTagWrite(fake.calls), false, '未传 tags 不应改写标签关联或使用次数')
})

test('PUT /api/posts/:id 只传 tags 时只更新标签，不动图片', async () => {
  const fake = installFakePool({
    images: [{ id: 11, image_url: IMAGE_URL, description: '原有描述', description_status: 2 }],
    tags: [{ id: 1, name: '学习' }]
  })

  const res = await request(app)
    .put('/api/posts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ tags: ['生活'] })

  assert.equal(res.status, 200)
  assert.deepEqual(getPostUpdate(fake.calls).params.slice(0, 3), ['原有标题', '原有正文', 2])
  assert.equal(hasPostImageWrite(fake.calls), false, '未传 images 不应查询、删除或重建图片')
  assert.equal(fake.queryCalls.length, 0)
  assert.ok(includesSql(fake.calls, 'DELETE FROM post_tags WHERE post_id = ?'))
  assert.ok(includesSql(fake.calls, 'INSERT INTO post_tags'))
  const decrement = fake.calls.find(call => call.sql.includes('GREATEST(use_count - 1, 0)'))
  assert.deepEqual(decrement.params, [1])
  const increment = fake.calls.find(call => call.sql.includes('use_count = use_count + 1'))
  assert.deepEqual(increment.params, [10])
})

test('PUT /api/posts/drafts/:id 未传 images 和 tags 时保留原图片与标签', async () => {
  const fake = installFakePool({
    postStatus: 1,
    images: [{ id: 11, image_url: IMAGE_URL, description: '原有描述', description_status: 2 }],
    tags: [{ id: 1, name: '学习' }]
  })

  const res = await request(app)
    .put('/api/posts/drafts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ content: '只改草稿正文' })

  assert.equal(res.status, 200)
  assert.ok(includesSql(fake.calls, 'UPDATE posts SET title = ?'))
  assert.deepEqual(
    getPostUpdate(fake.calls).params.slice(0, 3),
    ['原有标题', '只改草稿正文', 2],
    '未传的 title/category_id 应保持原值'
  )
  assert.equal(hasPostImageWrite(fake.calls), false, '未传 images 不应查询或删除草稿图片')
  assert.equal(hasPostTagWrite(fake.calls), false, '未传 tags 不应改写草稿标签关联或使用次数')
  assert.equal(fake.queryCalls.length, 0)
})

test('PUT /api/posts/drafts/:id 显式传空数组时仍清空图片与标签', async () => {
  const fake = installFakePool({
    postStatus: 1,
    images: [{ id: 11, image_url: IMAGE_URL, description: '原有描述', description_status: 2 }],
    tags: [{ id: 1, name: '学习' }]
  })

  const res = await request(app)
    .put('/api/posts/drafts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ title: '清空草稿媒体', images: [], tags: [] })

  assert.equal(res.status, 200)
  assert.ok(includesSql(fake.calls, 'DELETE FROM post_images WHERE post_id = ?'))
  assert.ok(includesSql(fake.calls, 'DELETE FROM post_tags WHERE post_id = ?'))
  assert.ok(includesSql(fake.calls, 'UPDATE tags SET use_count = GREATEST(use_count - 1, 0)'))
  assert.equal(includesSql(fake.calls, 'INSERT INTO post_images'), false)
  assert.equal(includesSql(fake.calls, 'INSERT INTO post_tags'), false)
})

test('PUT /api/posts/drafts/:id 显式传空值时仍清空标题、内容和分类', async () => {
  const fake = installFakePool({ postStatus: 1 })

  const res = await request(app)
    .put('/api/posts/drafts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ title: '', content: '', category_id: null })

  assert.equal(res.status, 200)
  assert.deepEqual(getPostUpdate(fake.calls).params.slice(0, 3), ['', '', null])
  assert.equal(hasPostImageWrite(fake.calls), false, '未传 images 不应查询或删除草稿图片')
  assert.equal(hasPostTagWrite(fake.calls), false, '未传 tags 不应改写草稿标签关联或使用次数')
  assert.equal(fake.queryCalls.length, 0)
})

test('PUT /api/posts/:id 编辑后转入待审核并登记一条 audit 记录', async () => {
  const fake = installFakePool({ postStatus: 0 })

  const res = await request(app)
    .put('/api/posts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ title: '修改后的标题' })

  assert.equal(res.status, 200)
  const updateIndex = fake.calls.indexOf(getPostUpdate(fake.calls))
  assert.equal(getPostUpdate(fake.calls).params[3], '2', '编辑后的笔记状态应为待审核')

  const auditInserts = fake.calls.filter(call => call.sql.startsWith('INSERT INTO audit'))
  assert.equal(auditInserts.length, 1, '待审核笔记必须恰好登记一条审核记录')
  assert.deepEqual(
    auditInserts[0].params,
    [3, '42', 0],
    '审核记录应为 type=3、target_id=笔记ID、status=0（待审核）'
  )
  assert.ok(
    fake.calls.indexOf(auditInserts[0]) > updateIndex,
    '应先更新笔记状态，再登记对应的审核记录'
  )
})

test('PUT /api/posts/drafts/:id 保存草稿不登记审核记录', async () => {
  const fake = installFakePool({ postStatus: 1 })

  const res = await request(app)
    .put('/api/posts/drafts/42')
    .set('Authorization', AUTH_HEADER)
    .send({ title: '只改草稿标题' })

  assert.equal(res.status, 200)
  assert.equal(includesSql(fake.calls, 'INSERT INTO audit'), false, '草稿不应进入审核队列')
})
