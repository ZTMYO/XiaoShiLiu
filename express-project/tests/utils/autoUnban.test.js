const test = require('node:test')
const assert = require('node:assert/strict')

const { pool } = require('../../config/config')
const { autoUnbanUsers, startAutoUnbanService } = require('../../utils/autoUnban')

const originalExecute = pool.execute

test.afterEach(() => {
  pool.execute = originalExecute
})

function silenceLogs() {
  const originalLog = console.log
  const originalError = console.error
  console.log = () => {}
  console.error = () => {}
  return () => {
    console.log = originalLog
    console.error = originalError
  }
}

test('autoUnbanUsers 没有过期封禁记录时只执行查询', async () => {
  const restore = silenceLogs()
  try {
    const calls = []
    pool.execute = async (sql) => {
      calls.push(sql)
      return [[]]
    }
    await autoUnbanUsers()
    assert.equal(calls.length, 1)
    assert.match(calls[0], /FROM user_ban WHERE status = 0 AND end_time IS NOT NULL AND end_time < NOW\(\)/)
    assert.ok(!calls[0].includes('toISOString'), '到期比较应交给数据库 NOW()')
  } finally {
    restore()
  }
})

test('autoUnbanUsers 批量把过期封禁置为 2 并重新激活对应用户', async () => {
  const restore = silenceLogs()
  try {
    const calls = []
    const results = [
      [[{ id: 1, user_id: 10 }, { id: 2, user_id: 20 }]],
      [{ affectedRows: 2 }],
      [{ affectedRows: 2 }]
    ]
    pool.execute = async (sql, params) => {
      calls.push({ sql, params })
      return results.shift()
    }

    await autoUnbanUsers()

    assert.equal(calls.length, 3)
    assert.equal(calls[1].sql, 'UPDATE user_ban SET status = 2 WHERE id IN (?,?)')
    assert.deepEqual(calls[1].params, [1, 2])
    assert.equal(calls[2].sql, 'UPDATE users SET is_active = 1 WHERE id IN (?,?)')
    assert.deepEqual(calls[2].params, [10, 20])
  } finally {
    restore()
  }
})

test('autoUnbanUsers 吞掉异常并记录日志，不产生未捕获拒绝', async () => {
  const restore = silenceLogs()
  try {
    let errorLogged = false
    console.error = (...args) => {
      if (String(args[0]).includes('自动解封失败')) errorLogged = true
    }
    pool.execute = async () => {
      throw new Error('db down')
    }
    await assert.doesNotReject(() => autoUnbanUsers())
    assert.equal(errorLogged, true)
  } finally {
    restore()
  }
})

test('startAutoUnbanService 启动时立即执行一次并返回可清理的定时器', async () => {
  const restore = silenceLogs()
  let handle
  try {
    const calls = []
    pool.execute = async (sql) => {
      calls.push(sql)
      return [[]]
    }
    handle = startAutoUnbanService(60 * 1000)
    assert.ok(handle)
    assert.equal(calls.length, 1, '启动时应立即检查一次')
  } finally {
    if (handle) clearInterval(handle)
    restore()
  }
})
