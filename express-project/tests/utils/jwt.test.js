const test = require('node:test')
const assert = require('node:assert/strict')

const {
  generateAccessToken,
  generateRefreshToken,
  verifyToken,
  getTokenTtlSeconds
} = require('../../utils/jwt')

const PAYLOAD = { userId: 7, user_id: 'alice' }

test('同一秒内为相同 payload 重复签发访问令牌，token 与 jti 都不重复', () => {
  const tokens = Array.from({ length: 64 }, () => generateAccessToken(PAYLOAD))
  const decoded = tokens.map(token => verifyToken(token))

  assert.equal(new Set(tokens).size, tokens.length, 'token 本身应互不相同')
  assert.equal(
    new Set(decoded.map(item => item.jti)).size,
    tokens.length,
    '每条 token 的 jti 应互不相同'
  )
  for (const item of decoded) {
    assert.equal(typeof item.jti, 'string')
    assert.ok(item.jti.length > 0)
    assert.equal(item.userId, PAYLOAD.userId)
    assert.equal(item.user_id, PAYLOAD.user_id)
  }
})

test('刷新令牌同样带唯一 jti', () => {
  const tokens = Array.from({ length: 64 }, () => generateRefreshToken(PAYLOAD))
  const jtis = tokens.map(token => verifyToken(token).jti)

  assert.equal(new Set(tokens).size, tokens.length)
  assert.equal(new Set(jtis).size, tokens.length)
})

test('payload 自带的 jti 不能覆盖生成器生成的唯一标识，也不会修改入参', () => {
  const payload = { ...PAYLOAD, jti: 'caller-supplied' }
  const first = generateAccessToken(payload)
  const second = generateAccessToken(payload)

  assert.notEqual(verifyToken(first).jti, 'caller-supplied')
  assert.notEqual(verifyToken(second).jti, 'caller-supplied')
  assert.notEqual(first, second)
  assert.equal(payload.jti, 'caller-supplied')
})

test('jti 不影响令牌有效期解析', () => {
  const accessToken = generateAccessToken(PAYLOAD)
  const refreshToken = generateRefreshToken(PAYLOAD)

  assert.ok(getTokenTtlSeconds(accessToken) > 0)
  assert.ok(getTokenTtlSeconds(refreshToken) > 0)
})
