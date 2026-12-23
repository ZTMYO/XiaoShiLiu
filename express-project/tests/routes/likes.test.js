const test = require('node:test')
const assert = require('node:assert/strict')
const request = require('supertest')

const app = require('../../app')
const { pool } = require('../../config/config')
const { generateAccessToken } = require('../../utils/jwt')
const NotificationHelper = require('../../utils/notificationHelper')

const originalExecute = pool.execute
const originalLog = console.log
const originalError = console.error

const USER = { id: 7, user_id: 'alice', nickname: '小石榴', avatar: null, is_active: 1 }
const TOKEN = generateAccessToken({ userId: USER.id })
const AUTH_HEADER = `Bearer ${TOKEN}`

test.beforeEach(() => {
  console.log = () => {}
  console.error = () => {}
})

test.afterEach(() => {
  pool.execute = originalExecute
  console.log = originalLog
  console.error = originalError
})

/**
 * 安装有状态的点赞数据库替身：
 * - 认证查询返回 USER 与有效会话
 * - options.liked 决定 SELECT likes 是否命中
 * - options.postAuthorId / options.comment 决定通知接收者
 * - options.deleteAffectedRows 决定兼容取消接口的删除结果
 * - options.failOn 命中指定 SQL 时抛错，用来验证 500 分支
 */
function installFakePool(options = {}) {
  const {
    liked = false,
    postAuthorId = 9,
    comment = { user_id: 9, post_id: 100 },
    deleteAffectedRows = 1,
    failOn = null
  } = options
  const calls = []

  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    if (failOn && sql.includes(failOn)) throw new Error('mock database failure')

    if (sql.startsWith('SELECT id, user_id, nickname, avatar, is_active FROM users')) {
      return [[USER]]
    }
    if (sql.startsWith('SELECT id FROM user_sessions')) {
      return [[{ id: 1 }]]
    }
    if (sql.startsWith('SELECT id FROM likes')) {
      return [liked ? [{ id: 1 }] : []]
    }
    if (sql.startsWith('DELETE FROM likes')) {
      return [{ affectedRows: deleteAffectedRows }]
    }
    if (sql.startsWith('INSERT INTO likes')) {
      return [{ insertId: 1 }]
    }
    if (sql.startsWith('UPDATE posts SET like_count')) {
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('UPDATE users SET like_count')) {
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('UPDATE comments SET like_count')) {
      return [{ affectedRows: 1 }]
    }
    if (sql.startsWith('SELECT user_id FROM posts WHERE id = ?')) {
      return [[{ user_id: postAuthorId }]]
    }
    if (sql.startsWith('SELECT user_id, post_id FROM comments WHERE id = ?')) {
      return [[comment]]
    }
    if (sql.startsWith('INSERT INTO notifications')) {
      return [{ insertId: 1 }]
    }
    throw new Error(`Unexpected SQL: ${sql}`)
  }

  return calls
}

function callsMatching(calls, pattern) {
  return calls.filter((call) => pattern.test(call.sql))
}

function findOne(calls, pattern) {
  const matched = callsMatching(calls, pattern)
  assert.equal(matched.length, 1, `应恰好执行一次 ${pattern}`)
  return matched[0]
}

test('POST /api/likes 校验登录状态与必要参数', async () => {
  const noAuth = await request(app).post('/api/likes').send({ target_type: 1, target_id: 100 })
  assert.equal(noAuth.status, 401)
  assert.equal(noAuth.body.message, '访问令牌缺失')

  const calls = installFakePool()

  const missing = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({})
  assert.equal(missing.status, 400)
  assert.deepEqual(missing.body, { code: 400, message: '缺少必要参数' })

  const invalidType = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 3, target_id: 100 })
  assert.equal(invalidType.status, 400)
  assert.deepEqual(invalidType.body, { code: 400, message: '无效的目标类型' })

  assert.equal(callsMatching(calls, /FROM likes|INTO likes|UPDATE /).length, 0)
})

test('POST /api/likes 首次点赞笔记：写点赞记录、更新计数并通知作者', async () => {
  const calls = installFakePool({ postAuthorId: 9 })

  const res = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 1, target_id: 100 })

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: '点赞成功', data: { liked: true } })

  const insertLike = findOne(calls, /^INSERT INTO likes/)
  assert.equal(insertLike.sql, 'INSERT INTO likes (user_id, target_type, target_id) VALUES (?, ?, ?)')
  assert.deepEqual(insertLike.params, ['7', '1', '100'])

  assert.deepEqual(
    findOne(calls, /^UPDATE posts SET like_count = like_count \+ 1/).params,
    ['100']
  )
  assert.deepEqual(
    findOne(calls, /^UPDATE users SET like_count = like_count \+ 1/).params,
    ['100']
  )
  assert.deepEqual(
    findOne(calls, /^SELECT user_id FROM posts/).params,
    ['100']
  )
  assert.equal(callsMatching(calls, /^UPDATE comments/).length, 0)
  assert.equal(callsMatching(calls, /^DELETE FROM likes/).length, 0)

  const notification = findOne(calls, /^INSERT INTO notifications/)
  assert.equal(notification.params[0], 9)
  assert.equal(notification.params[1], 7)
  assert.equal(notification.params[2], NotificationHelper.TYPES.LIKE_POST)
  assert.ok(NotificationHelper.TITLES[NotificationHelper.TYPES.LIKE_POST].includes(notification.params[3]))
  assert.equal(notification.params[4], 100)
  assert.equal(notification.params[5], null)
  assert.equal(notification.params[6], 0)
})

test('POST /api/likes 点赞评论：通知目标是评论所属笔记并带上评论 ID', async () => {
  const calls = installFakePool({ comment: { user_id: 9, post_id: 100 } })

  const res = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 2, target_id: 5 })

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: '点赞成功', data: { liked: true } })

  assert.deepEqual(
    findOne(calls, /^INSERT INTO likes/).params,
    ['7', '2', '5']
  )
  assert.deepEqual(
    findOne(calls, /^UPDATE comments SET like_count = like_count \+ 1/).params,
    ['5']
  )
  assert.equal(callsMatching(calls, /^UPDATE posts/).length, 0)
  assert.equal(callsMatching(calls, /^UPDATE users/).length, 0)

  const notification = findOne(calls, /^INSERT INTO notifications/)
  assert.equal(notification.params[0], 9)
  assert.equal(notification.params[1], 7)
  assert.equal(notification.params[2], NotificationHelper.TYPES.LIKE_COMMENT)
  assert.equal(notification.params[4], 100, 'target_id 应为评论所属笔记 ID')
  assert.equal(notification.params[5], 5, 'comment_id 应为被点赞的评论 ID')
})

test('POST /api/likes 点赞自己的笔记只更新计数，不产生通知', async () => {
  const calls = installFakePool({ postAuthorId: USER.id })

  const res = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 1, target_id: 100 })

  assert.equal(res.status, 200)
  assert.equal(res.body.data.liked, true)
  assert.equal(callsMatching(calls, /^INSERT INTO likes/).length, 1)
  assert.equal(callsMatching(calls, /^UPDATE posts SET like_count = like_count \+ 1/).length, 1)
  assert.equal(callsMatching(calls, /^INSERT INTO notifications/).length, 0)
})

test('POST /api/likes 已点赞笔记时取消点赞并回退笔记与作者计数', async () => {
  const calls = installFakePool({ liked: true })

  const res = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 1, target_id: 100 })

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: '取消点赞成功', data: { liked: false } })

  const deleteCall = findOne(calls, /^DELETE FROM likes/)
  assert.equal(deleteCall.sql, 'DELETE FROM likes WHERE user_id = ? AND target_type = ? AND target_id = ?')
  assert.deepEqual(deleteCall.params, ['7', '1', '100'])
  assert.deepEqual(
    findOne(calls, /^UPDATE posts SET like_count = like_count - 1/).params,
    ['100']
  )
  assert.deepEqual(
    findOne(calls, /^UPDATE users SET like_count = like_count - 1/).params,
    ['100']
  )
  assert.equal(callsMatching(calls, /^INSERT INTO likes/).length, 0)
  assert.equal(callsMatching(calls, /^UPDATE comments/).length, 0)
  assert.equal(callsMatching(calls, /^INSERT INTO notifications/).length, 0)
})

test('POST /api/likes 已点赞评论时只回退评论计数', async () => {
  const calls = installFakePool({ liked: true })

  const res = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 2, target_id: 5 })

  assert.equal(res.status, 200)
  assert.deepEqual(res.body.data, { liked: false })
  assert.equal(callsMatching(calls, /^DELETE FROM likes/).length, 1)
  assert.deepEqual(
    findOne(calls, /^UPDATE comments SET like_count = like_count - 1/).params,
    ['5']
  )
  assert.equal(callsMatching(calls, /^UPDATE posts/).length, 0)
  assert.equal(callsMatching(calls, /^UPDATE users/).length, 0)
  assert.equal(callsMatching(calls, /^INSERT INTO notifications/).length, 0)
})

test('DELETE /api/likes 点赞记录不存在时返回 404 且不更新计数', async () => {
  const calls = installFakePool({ deleteAffectedRows: 0 })

  const res = await request(app)
    .delete('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 1, target_id: 100 })

  assert.equal(res.status, 404)
  assert.deepEqual(res.body, { code: 404, message: '点赞记录不存在' })
  assert.equal(callsMatching(calls, /^DELETE FROM likes/).length, 1)
  assert.equal(callsMatching(calls, /^UPDATE /).length, 0)
})

test('DELETE /api/likes 取消点赞笔记成功并回退计数', async () => {
  const calls = installFakePool({ deleteAffectedRows: 1 })

  const res = await request(app)
    .delete('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 1, target_id: 100 })

  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: '取消点赞成功' })
  assert.equal(callsMatching(calls, /^DELETE FROM likes/).length, 1)
  assert.deepEqual(findOne(calls, /^UPDATE posts SET like_count = like_count - 1/).params, ['100'])
  assert.deepEqual(findOne(calls, /^UPDATE users SET like_count = like_count - 1/).params, ['100'])
})

test('DELETE /api/likes 取消点赞评论成功并校验参数', async () => {
  const calls = installFakePool({ deleteAffectedRows: 1 })

  const invalid = await request(app)
    .delete('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 9, target_id: 5 })
  assert.equal(invalid.status, 400)
  assert.deepEqual(invalid.body, { code: 400, message: '无效的目标类型' })

  const res = await request(app)
    .delete('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 2, target_id: 5 })
  assert.equal(res.status, 200)
  assert.deepEqual(res.body, { code: 200, message: '取消点赞成功' })
  assert.deepEqual(findOne(calls, /^UPDATE comments SET like_count = like_count - 1/).params, ['5'])
  assert.equal(callsMatching(calls, /^UPDATE posts/).length, 0)
  assert.equal(callsMatching(calls, /^UPDATE users/).length, 0)
})

test('POST /api/likes 数据库写入失败时返回 500 统一错误', async () => {
  installFakePool({ failOn: 'UPDATE posts SET like_count = like_count + 1' })

  const res = await request(app)
    .post('/api/likes')
    .set('Authorization', AUTH_HEADER)
    .send({ target_type: 1, target_id: 100 })

  assert.equal(res.status, 500)
  assert.deepEqual(res.body, { code: 500, message: '服务器内部错误' })
})
