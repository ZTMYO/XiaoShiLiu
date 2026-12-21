const test = require('node:test')
const assert = require('node:assert/strict')

const { pool } = require('../../config/config')
const {
  validateUserExists,
  validateTargetType,
  validateNotSelfFollow,
  validateLikeOrFavoriteData,
  validateFollowData,
  validateNotificationData
} = require('../../utils/validationHelpers')

const originalExecute = pool.execute

test.afterEach(() => {
  pool.execute = originalExecute
})

test('validateTargetType 只接受数字 1 或 2', () => {
  assert.equal(validateTargetType(1), true)
  assert.equal(validateTargetType(2), true)
  for (const value of [0, 3, '1', null, undefined]) {
    assert.throws(() => validateTargetType(value), /目标类型只能是1\(笔记\)或2\(评论\)/)
  }
})

test('validateNotSelfFollow 拒绝关注自己', () => {
  assert.equal(validateNotSelfFollow(1, 2), true)
  assert.throws(() => validateNotSelfFollow(1, 1), /不能关注自己/)
})

test('validateUserExists 缺少用户ID时直接报错且不查询数据库', async () => {
  let called = false
  pool.execute = async () => {
    called = true
    return [[]]
  }

  for (const value of [0, null, undefined, '']) {
    await assert.rejects(() => validateUserExists(value), /用户ID不能为空/)
  }
  assert.equal(called, false)
})

test('validateUserExists 查询 users 表并处理存在与不存在', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    return [params[0] === 7 ? [{ 1: 1 }] : []]
  }

  assert.equal(await validateUserExists(7), true)
  await assert.rejects(() => validateUserExists(8), /用户不存在/)
  assert.equal(calls.length, 2)
  assert.match(calls[0].sql, /SELECT 1 FROM users WHERE id = \? LIMIT 1/)
  assert.deepEqual(calls[0].params, [7])
})

test('validateLikeOrFavoriteData 先校验目标类型，再校验用户存在', async () => {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push(params)
    return [[{ 1: 1 }]]
  }

  assert.equal(await validateLikeOrFavoriteData({ user_id: 5, target_type: 1 }), true)
  assert.deepEqual(calls, [[5]])

  await assert.rejects(
    () => validateLikeOrFavoriteData({ user_id: 5, target_type: 9 }),
    /目标类型只能是1\(笔记\)或2\(评论\)/
  )
  assert.equal(calls.length, 1)
})

test('validateFollowData 校验双方都存在且不能关注自己', async () => {
  const existing = new Set([2, 3])
  pool.execute = async (sql, params) => {
    return [existing.has(params[0]) ? [{ 1: 1 }] : []]
  }

  assert.equal(await validateFollowData({ follower_id: 2, following_id: 3 }), true)
  await assert.rejects(
    () => validateFollowData({ follower_id: 2, following_id: 2 }),
    /不能关注自己/
  )
  await assert.rejects(
    () => validateFollowData({ follower_id: 2, following_id: 99 }),
    /用户不存在/
  )
})

test('validateNotificationData 要求接收用户存在', async () => {
  pool.execute = async () => [[{ 1: 1 }]]
  assert.equal(await validateNotificationData({ user_id: 1 }), true)

  pool.execute = async () => [[]]
  await assert.rejects(() => validateNotificationData({ user_id: 1 }), /用户不存在/)
  await assert.rejects(() => validateNotificationData({}), /用户ID不能为空/)
})
