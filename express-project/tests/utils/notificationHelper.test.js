const test = require('node:test')
const assert = require('node:assert/strict')

const NotificationHelper = require('../../utils/notificationHelper')

test('getRandomTitle 从对应类型的模板中取值，未知类型返回兜底标题', () => {
  for (const type of Object.values(NotificationHelper.TYPES)) {
    const title = NotificationHelper.getRandomTitle(type)
    assert.ok(NotificationHelper.TITLES[type].includes(title))
  }
  assert.equal(NotificationHelper.getRandomTitle(999), '有新的通知')
})

test('createNotificationData 生成数据库字段并处理默认值', () => {
  const type = NotificationHelper.TYPES.FOLLOW
  const data = NotificationHelper.createNotificationData({
    userId: 9,
    senderId: 7,
    type
  })

  assert.equal(data.user_id, 9)
  assert.equal(data.sender_id, 7)
  assert.equal(data.type, type)
  assert.ok(NotificationHelper.TITLES[type].includes(data.title))
  assert.equal(data.target_id, null)
  assert.equal(data.comment_id, null)
  assert.equal(data.is_read, 0)

  const read = NotificationHelper.createNotificationData({
    userId: 1,
    senderId: 2,
    type,
    targetId: 5,
    commentId: 6,
    isRead: true
  })
  assert.equal(read.target_id, 5)
  assert.equal(read.comment_id, 6)
  assert.equal(read.is_read, 1)
})

test('各静态工厂方法写入正确的通知类型与目标字段', () => {
  const types = NotificationHelper.TYPES
  const cases = [
    [NotificationHelper.createLikePostNotification(9, 7, 100), types.LIKE_POST, 100, null],
    [NotificationHelper.createLikeCommentNotification(9, 7, 100, 5), types.LIKE_COMMENT, 100, 5],
    [NotificationHelper.createCollectPostNotification(9, 7, 100), types.COLLECT_POST, 100, null],
    [NotificationHelper.createCommentPostNotification(9, 7, 100, 5), types.COMMENT_POST, 100, 5],
    [NotificationHelper.createReplyCommentNotification(9, 7, 100, 6), types.REPLY_COMMENT, 100, 6],
    [NotificationHelper.createFollowNotification(9, 7), types.FOLLOW, null, null],
    [NotificationHelper.createMentionNotification(9, 7, 100, 5), types.MENTION, 100, 5]
  ]

  for (const [data, type, targetId, commentId] of cases) {
    assert.equal(data.user_id, 9)
    assert.equal(data.sender_id, 7)
    assert.equal(data.type, type)
    assert.equal(data.target_id, targetId)
    assert.equal(data.comment_id, commentId)
    assert.ok(NotificationHelper.TITLES[type].includes(data.title))
  }
})

test('insertNotification 按固定列顺序写入数据库并返回结果', async () => {
  let captured
  const pool = {
    async execute(sql, params) {
      captured = { sql, params }
      return [{ insertId: 11, affectedRows: 1 }]
    }
  }
  const data = NotificationHelper.createLikePostNotification(9, 7, 100)

  const result = await NotificationHelper.insertNotification(pool, data)
  assert.deepEqual(result, { insertId: 11, affectedRows: 1 })
  assert.equal(
    captured.sql,
    'INSERT INTO notifications (user_id, sender_id, type, title, target_id, comment_id, is_read) VALUES (?, ?, ?, ?, ?, ?, ?)'
  )
  assert.deepEqual(captured.params, [
    data.user_id,
    data.sender_id,
    data.type,
    data.title,
    data.target_id,
    data.comment_id,
    data.is_read
  ])
})

test('createAndInsertNotification 不给自己发通知，非自己时正常插入', async () => {
  const calls = []
  const pool = {
    async execute(sql, params) {
      calls.push(params)
      return [{ insertId: 1 }]
    }
  }

  const self = await NotificationHelper.createAndInsertNotification(pool, {
    userId: 7,
    senderId: 7,
    type: NotificationHelper.TYPES.FOLLOW
  })
  assert.equal(self, null)
  assert.equal(calls.length, 0)

  await NotificationHelper.createAndInsertNotification(pool, {
    userId: 9,
    senderId: 7,
    type: NotificationHelper.TYPES.FOLLOW
  })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], 9)
  assert.equal(calls[0][1], 7)
})

test('deleteNotifications 根据可选 userId 拼接条件，getNotificationReceivers 返回 ID 列表', async () => {
  const calls = []
  const pool = {
    async execute(sql, params) {
      calls.push({ sql, params })
      if (sql.startsWith('SELECT')) return [[{ user_id: 3 }, { user_id: 8 }]]
      return [{ affectedRows: 2 }]
    }
  }

  await NotificationHelper.deleteNotifications(pool, { type: 1, targetId: 10, senderId: 7 })
  assert.equal(calls[0].sql, 'DELETE FROM notifications WHERE type = ? AND target_id = ? AND sender_id = ?')
  assert.deepEqual(calls[0].params, [1, 10, 7])

  await NotificationHelper.deleteNotifications(pool, { type: 1, targetId: 10, senderId: 7, userId: 9 })
  assert.equal(
    calls[1].sql,
    'DELETE FROM notifications WHERE type = ? AND target_id = ? AND sender_id = ? AND user_id = ?'
  )
  assert.deepEqual(calls[1].params, [1, 10, 7, 9])

  const receivers = await NotificationHelper.getNotificationReceivers(pool, { type: 1, targetId: 10, senderId: 7 })
  assert.deepEqual(receivers, [3, 8])
  assert.equal(
    calls[2].sql,
    'SELECT DISTINCT user_id FROM notifications WHERE type = ? AND target_id = ? AND sender_id = ?'
  )
  assert.deepEqual(calls[2].params, [1, 10, 7])
})
