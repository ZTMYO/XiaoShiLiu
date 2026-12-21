const test = require('node:test')
const assert = require('node:assert/strict')

const { pool } = require('../../config/config')
const { generateAccessToken } = require('../../utils/jwt')
const {
  authenticateToken,
  adminAuth,
  optionalAuth
} = require('../../middleware/auth')

const originalExecute = pool.execute
const originalConsoleError = console.error

test.beforeEach(() => {
  console.error = () => {}
})

test.afterEach(() => {
  pool.execute = originalExecute
  console.error = originalConsoleError
})

const USER_ROW = { id: 7, user_id: 'alice', nickname: '小石榴', avatar: null, is_active: 1 }
const ADMIN_ROW = { id: 3, username: 'root' }

function createReq(authorization) {
  return {
    headers: authorization === undefined ? {} : { authorization }
  }
}

function createRes() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.body = payload
      return this
    }
  }
}

/**
 * 用队列模拟 mysql2 的 pool.execute：每次调用按顺序取出一组 rows。
 * 队列项为 Error 时模拟数据库异常。
 */
function stubQueries(rowsQueue) {
  const calls = []
  pool.execute = async (sql, params) => {
    calls.push({ sql, params })
    if (rowsQueue.length === 0) {
      throw new Error(`Unexpected SQL: ${sql}`)
    }
    const next = rowsQueue.shift()
    if (next instanceof Error) throw next
    return [next]
  }
  return calls
}

function userToken() {
  return generateAccessToken({ userId: USER_ROW.id })
}

function adminToken() {
  return generateAccessToken({ type: 'admin', adminId: ADMIN_ROW.id })
}

function waitForAuth() {
  return new Promise((resolve) => setImmediate(resolve))
}

test('authenticateToken 缺少 Authorization 时返回 401 且不查询数据库', async () => {
  const calls = stubQueries([])
  const req = createReq()
  const res = createRes()
  let nextCalled = false

  await authenticateToken(req, res, () => {
    nextCalled = true
  })

  assert.equal(res.statusCode, 401)
  assert.deepEqual(res.body, { code: 401, message: '访问令牌缺失' })
  assert.equal(nextCalled, false)
  assert.equal(calls.length, 0)
})

test('authenticateToken 忽略非 Bearer 方案与无效令牌', async () => {
  stubQueries([])
  const basicReq = createReq('Basic abc')
  const basicRes = createRes()
  await authenticateToken(basicReq, basicRes, () => {})
  assert.equal(basicRes.statusCode, 401)
  assert.equal(basicRes.body.message, '访问令牌缺失')

  const badReq = createReq('Bearer not-a-real-jwt')
  const badRes = createRes()
  let nextCalled = false
  await authenticateToken(badReq, badRes, () => {
    nextCalled = true
  })
  assert.equal(badRes.statusCode, 401)
  assert.deepEqual(badRes.body, { code: 401, message: '无效的访问令牌' })
  assert.equal(nextCalled, false)
})

test('authenticateToken 普通用户令牌：用户不存在或已禁用', async () => {
  const token = userToken()
  const calls = stubQueries([[]])
  const req = createReq(`Bearer ${token}`)
  const res = createRes()

  await authenticateToken(req, res, () => {})

  assert.equal(res.statusCode, 401)
  assert.deepEqual(res.body, { code: 401, message: '用户不存在或已被禁用' })
  assert.equal(calls.length, 1)
  assert.match(calls[0].sql, /FROM users WHERE id = \? AND is_active = 1/)
  assert.deepEqual(calls[0].params, [USER_ROW.id])
})

test('authenticateToken 普通用户令牌：会话失效时拒绝', async () => {
  const token = userToken()
  stubQueries([[USER_ROW], []])
  const req = createReq(`Bearer ${token}`)
  const res = createRes()

  await authenticateToken(req, res, () => {})

  assert.equal(res.statusCode, 401)
  assert.deepEqual(res.body, { code: 401, message: '会话已过期，请重新登录' })
  assert.equal(req.user, undefined)
})

test('authenticateToken 普通用户令牌：有效用户与会话通过并挂载 req.user/req.token', async () => {
  const token = userToken()
  const calls = stubQueries([[USER_ROW], [{ id: 1 }]])
  const req = createReq(`Bearer ${token}`)
  const res = createRes()
  let nextCount = 0

  await authenticateToken(req, res, () => {
    nextCount++
  })

  assert.equal(nextCount, 1)
  assert.equal(res.statusCode, null)
  assert.deepEqual(req.user, USER_ROW)
  assert.equal(req.token, token)
  assert.equal(calls.length, 2)
  assert.match(calls[1].sql, /FROM user_sessions WHERE user_id = \? AND token = \? AND is_active = 1 AND expires_at > NOW\(\)/)
  assert.deepEqual(calls[1].params, [USER_ROW.id, token])
})

test('authenticateToken 管理员令牌：管理员不存在或会话失效时拒绝', async () => {
  const token = adminToken()

  stubQueries([[]])
  const missingRes = createRes()
  await authenticateToken(createReq(`Bearer ${token}`), missingRes, () => {})
  assert.equal(missingRes.statusCode, 401)
  assert.deepEqual(missingRes.body, { code: 401, message: '管理员不存在' })

  stubQueries([[ADMIN_ROW], []])
  const expiredRes = createRes()
  await authenticateToken(createReq(`Bearer ${token}`), expiredRes, () => {})
  assert.equal(expiredRes.statusCode, 401)
  assert.deepEqual(expiredRes.body, { code: 401, message: '会话已过期，请重新登录' })
})

test('authenticateToken 管理员令牌：验证 admin/admin_sessions 并挂载 admin 身份', async () => {
  const token = adminToken()
  const calls = stubQueries([[ADMIN_ROW], [{ id: 1 }]])
  const req = createReq(`Bearer ${token}`)
  const res = createRes()
  let nextCount = 0

  await authenticateToken(req, res, () => {
    nextCount++
  })

  assert.equal(nextCount, 1)
  assert.equal(res.statusCode, null)
  assert.deepEqual(req.user, { ...ADMIN_ROW, type: 'admin', adminId: ADMIN_ROW.id })
  assert.equal(req.token, token)
  assert.match(calls[0].sql, /FROM admin WHERE id = \?/)
  assert.deepEqual(calls[0].params, [ADMIN_ROW.id])
  assert.match(calls[1].sql, /FROM admin_sessions WHERE admin_id = \? AND token = \?/)
  assert.deepEqual(calls[1].params, [ADMIN_ROW.id, token])
})

test('authenticateToken 数据库异常时统一返回 401 无效令牌', async () => {
  stubQueries([new Error('db down')])
  const res = createRes()
  const req = createReq(`Bearer ${userToken()}`)

  await authenticateToken(req, res, () => {})
  assert.equal(res.statusCode, 401)
  assert.deepEqual(res.body, { code: 401, message: '无效的访问令牌' })
})

test('adminAuth 在普通用户通过认证后返回 403', async () => {
  stubQueries([[USER_ROW], [{ id: 1 }]])
  const req = createReq(`Bearer ${userToken()}`)
  const res = createRes()
  let nextCount = 0

  adminAuth(req, res, () => {
    nextCount++
  })
  await waitForAuth()

  assert.equal(res.statusCode, 403)
  assert.deepEqual(res.body, { code: 403, message: '权限不足，需要管理员权限' })
  assert.equal(nextCount, 0)
  assert.equal(req.user.id, USER_ROW.id)
})

test('adminAuth 对管理员放行', async () => {
  stubQueries([[ADMIN_ROW], [{ id: 1 }]])
  const req = createReq(`Bearer ${adminToken()}`)
  const res = createRes()
  let nextCount = 0

  adminAuth(req, res, () => {
    nextCount++
  })
  await waitForAuth()

  assert.equal(nextCount, 1)
  assert.equal(res.statusCode, null)
  assert.equal(req.user.type, 'admin')
})

test('optionalAuth 无令牌或令牌非法时设置 req.user = null 并继续', async () => {
  const calls = stubQueries([])
  const noTokenReq = createReq()
  let nextNoToken = 0
  await optionalAuth(noTokenReq, createRes(), () => {
    nextNoToken++
  })
  assert.equal(nextNoToken, 1)
  assert.equal(noTokenReq.user, null)
  assert.equal(calls.length, 0)

  const badReq = createReq('Bearer bad-token')
  let nextBad = 0
  await optionalAuth(badReq, createRes(), () => {
    nextBad++
  })
  assert.equal(nextBad, 1)
  assert.equal(badReq.user, null)
  assert.equal(calls.length, 0)
})

test('optionalAuth 仅在用户存在且会话有效时填充 req.user', async () => {
  const token = userToken()

  stubQueries([[USER_ROW], [{ id: 1 }]])
  const okReq = createReq(`Bearer ${token}`)
  let okNext = 0
  await optionalAuth(okReq, createRes(), () => {
    okNext++
  })
  assert.equal(okNext, 1)
  assert.deepEqual(okReq.user, USER_ROW)
  assert.equal(okReq.token, token)

  stubQueries([[USER_ROW], []])
  const expiredReq = createReq(`Bearer ${token}`)
  let expiredNext = 0
  await optionalAuth(expiredReq, createRes(), () => {
    expiredNext++
  })
  assert.equal(expiredNext, 1)
  assert.equal(expiredReq.user, null)
  assert.equal(expiredReq.token, undefined)

  stubQueries([[]])
  const missingReq = createReq(`Bearer ${token}`)
  let missingNext = 0
  await optionalAuth(missingReq, createRes(), () => {
    missingNext++
  })
  assert.equal(missingNext, 1)
  assert.equal(missingReq.user, null)
})
