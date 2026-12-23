const test = require('node:test')
const assert = require('node:assert/strict')

const { pool } = require('../../config/config')
const { startSuggestService, getSuggestions } = require('../../utils/searchSuggest')

const originalQuery = pool.query
const originalSetInterval = global.setInterval

test.after(() => {
  pool.query = originalQuery
  global.setInterval = originalSetInterval
})

test('联想索引未就绪时 getSuggestions 返回空结构', () => {
  assert.deepEqual(getSuggestions('校园'), { tags: [], posts: [], users: [] })
  assert.deepEqual(getSuggestions(''), { tags: [], posts: [], users: [] })
})

test('搜索联想支持文本前缀/包含、拼音全拼/首字母、小石榴号与热度排序', async () => {
  const tagRows = [
    { name: '校园美食', use_count: 10 },
    { name: '学习', use_count: 5 },
    { name: '学习', use_count: 12 },
    { name: '校园生活', use_count: 20 },
    { name: '校园', use_count: 1 }
  ]
  const postRows = [
    { id: 101, title: '图书馆自习攻略', like_count: 20 },
    { id: 102, title: '校园摄影大赛', like_count: 10 }
  ]
  const userRows = [
    { user_id: 'xiaohong', nickname: '小红', fans_count: 30 },
    { user_id: 'graduate2026', nickname: '毕业生', fans_count: 10 }
  ]
  const queryCalls = []
  pool.query = async (sql, params) => {
    queryCalls.push({ sql, params })
    if (sql.includes('FROM tags t')) return [tagRows]
    if (sql.includes('FROM posts')) return [postRows]
    if (sql.includes('FROM users')) return [userRows]
    throw new Error(`Unexpected SQL: ${sql}`)
  }

  const intervals = []
  global.setInterval = (fn, ms) => {
    intervals.push({ fn, ms })
    return { fakeTimer: true }
  }

  startSuggestService()
  await new Promise((resolve) => setImmediate(resolve))

  assert.equal(queryCalls.length, 3, '启动时应各查询一次标签、笔记、用户')
  assert.equal(intervals.length, 1)
  assert.equal(intervals[0].ms, 10 * 60 * 1000, '应每 10 分钟刷新一次索引')

  // 空查询/无命中
  assert.deepEqual(getSuggestions('   '), { tags: [], posts: [], users: [] })
  assert.deepEqual(getSuggestions('完全不存在'), { tags: [], posts: [], users: [] })

  // 文本前缀匹配：同长度同优先级按热度降序，文本重复时保留热度更高的一条
  const campus = getSuggestions('  校园 ')
  assert.deepEqual(campus.tags, [
    { text: '校园生活', count: 20, matched: '校园' },
    { text: '校园美食', count: 10, matched: '校园' },
    { text: '校园', count: 1, matched: '校园' }
  ])
  assert.deepEqual(campus.posts, [
    { text: '校园摄影大赛', id: 102, count: 10, matched: '校园' }
  ])
  assert.deepEqual(campus.users, [])

  const study = getSuggestions('学习')
  assert.deepEqual(study.tags, [{ text: '学习', count: 12, matched: '学习' }])
  assert.deepEqual(study.posts, [])
  assert.deepEqual(study.users, [])

  // 文本包含命中返回原文片段供前端高亮
  const included = getSuggestions('书馆')
  assert.deepEqual(included.posts, [
    { text: '图书馆自习攻略', id: 101, count: 20, matched: '书馆' }
  ])
  assert.deepEqual(included.tags, [])

  // 全拼前缀
  const fullPinyin = getSuggestions('xuexi')
  assert.deepEqual(fullPinyin.tags, [{ text: '学习', count: 12, matched: '' }])
  assert.deepEqual(fullPinyin.posts, [])

  // 拼音首字母前缀
  const initials = getSuggestions('xysh')
  assert.deepEqual(initials.tags, [{ text: '校园生活', count: 20, matched: '' }])
  assert.deepEqual(initials.posts, [])

  // 长一些的拼音前缀会命中多个候选，仍按热度排序
  const pinyinPrefix = getSuggestions('xiaoyuan')
  assert.deepEqual(
    pinyinPrefix.tags.map((item) => item.text),
    ['校园生活', '校园美食', '校园']
  )
  assert.ok(pinyinPrefix.tags.every((item) => item.matched === ''))
  assert.deepEqual(pinyinPrefix.posts, [
    { text: '校园摄影大赛', id: 102, count: 10, matched: '' }
  ])

  // 用户可按昵称文本或小石榴号（user_id）命中
  assert.deepEqual(getSuggestions('小红').users, [
    { text: '小红', userId: 'xiaohong', count: 30, matched: '小红' }
  ])
  const byUserId = getSuggestions('graduate')
  assert.deepEqual(byUserId.users, [
    { text: '毕业生', userId: 'graduate2026', count: 10, matched: '' }
  ])

  // limit 参数生效且限制在 1-10 范围内
  assert.equal(getSuggestions('校园', 2).tags.length, 2)
  assert.equal(getSuggestions('校园', -1).tags.length, 1)
  assert.equal(getSuggestions('校园', 100).tags.length, 3)
  assert.equal(getSuggestions('校园', 'abc').tags.length, 3)
})
