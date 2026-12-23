const test = require('node:test')
const assert = require('node:assert/strict')

const axios = require('axios')
const config = require('../../config/config')
const { getIPLocation, getRealIP } = require('../../utils/ipLocation')

const originalGet = axios.get

test.afterEach(() => {
  axios.get = originalGet
})

function silenceConsoleError() {
  const original = console.error
  console.error = () => {}
  return () => {
    console.error = original
  }
}

test('getRealIP 只信任 req.ip，不直接采用 X-Forwarded-For', () => {
  assert.equal(getRealIP({ ip: '1.2.3.4', headers: { 'x-forwarded-for': '9.9.9.9' } }), '1.2.3.4')
  assert.equal(getRealIP({ ip: '::ffff:10.0.0.8' }), '10.0.0.8')
  assert.equal(getRealIP({ socket: { remoteAddress: '::ffff:192.168.1.4' } }), '192.168.1.4')
  assert.equal(getRealIP({ headers: { 'x-forwarded-for': '9.9.9.9' } }), '')
  assert.equal(getRealIP(null), '')
})

test('getIPLocation 对本地/内网地址直接返回本地，不调用外部接口', async () => {
  let called = false
  axios.get = async () => {
    called = true
    throw new Error('should not call axios')
  }

  for (const ip of [undefined, null, '', '127.0.0.1', '::1', '192.168.1.10', '10.0.0.1', '172.16.0.1']) {
    assert.equal(await getIPLocation(ip), '本地')
  }
  assert.equal(called, false)
})

test('getIPLocation 调用配置的接口并把中国省市整串截成省级简称', async () => {
  let captured
  axios.get = async (url, options) => {
    captured = { url, options }
    return { data: { status: '0', data: [{ location: '江苏省南京市 电信' }] } }
  }

  assert.equal(await getIPLocation('203.0.113.5'), '江苏')
  assert.equal(captured.url, config.ipLocation.api)
  assert.equal(captured.options.params.query, '203.0.113.5')
  assert.equal(captured.options.params.resource_id, '6006')
  assert.equal(captured.options.timeout, config.ipLocation.timeout)
})

test('getIPLocation 正确截取直辖市、自治区与海外地区', async () => {
  const cases = [
    ['北京市 海淀区 联通', '北京'],
    ['上海市 电信', '上海'],
    ['内蒙古自治区 呼和浩特市 联通', '内蒙古'],
    ['  广东省深圳市 移动', '广东'],
    ['美国 加利福尼亚州', '美国']
  ]

  for (const [location, expected] of cases) {
    axios.get = async () => ({ data: { status: '0', data: [{ location }] } })
    assert.equal(await getIPLocation('203.0.113.5'), expected)
  }
})

test('getIPLocation 遇到失败状态、空数据或异常时返回未知', async () => {
  const restore = silenceConsoleError()
  try {
    axios.get = async () => ({ data: { status: '1', data: null } })
    assert.equal(await getIPLocation('203.0.113.5'), '未知')

    axios.get = async () => ({ data: { status: '0', data: [] } })
    assert.equal(await getIPLocation('203.0.113.5'), '未知')

    axios.get = async () => ({ data: { status: '0', data: [{ location: '' }] } })
    assert.equal(await getIPLocation('203.0.113.5'), '未知')

    axios.get = async () => ({ data: null })
    assert.equal(await getIPLocation('203.0.113.5'), '未知')

    axios.get = async () => {
      throw new Error('network down')
    }
    assert.equal(await getIPLocation('203.0.113.5'), '未知')
  } finally {
    restore()
  }
})
