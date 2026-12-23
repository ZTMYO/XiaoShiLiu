const test = require('node:test')
const assert = require('node:assert/strict')

const {
  hashSeed,
  mulberry32,
  scoreOf,
  shuffleBy,
  buildRecommendOrder,
  buildCategoryOrder
} = require('../../utils/recommendFeed')

const NOW = Date.UTC(2026, 0, 1)
const DAY = 86400000

function makePosts(count = 24) {
  const authors = [11, 12, 13, 14]
  return Array.from({ length: count }, (_, i) => ({
    id: i + 1,
    user_id: authors[i % authors.length],
    like_count: i % 7,
    collect_count: i % 4,
    comment_count: i % 3,
    view_count: i * 13,
    created_at: new Date(NOW - i * DAY).toISOString()
  }))
}

test('hashSeed 对相同输入稳定，并返回 32 位无符号整数', () => {
  for (const input of ['', 'abc', '校园', 0, 12345]) {
    const first = hashSeed(input)
    const second = hashSeed(input)
    assert.equal(first, second)
    assert.ok(Number.isInteger(first))
    assert.ok(first >= 0 && first <= 0xffffffff)
  }
  assert.equal(hashSeed(123), hashSeed('123'))
  assert.notEqual(hashSeed('abc'), hashSeed('abd'))
})

test('mulberry32 同一 seed 生成相同且落在 [0,1) 的序列', () => {
  const draw = (seed) => {
    const rand = mulberry32(seed)
    return Array.from({ length: 8 }, () => rand())
  }
  const first = draw(42)
  const again = draw(42)
  const other = draw(43)

  assert.deepEqual(first, again)
  assert.notDeepEqual(first, other)
  assert.ok(first.every((value) => value >= 0 && value < 1))
})

test('shuffleBy 原地洗牌、顺序可复现且不丢元素', () => {
  const original = Array.from({ length: 30 }, (_, i) => i)
  const first = shuffleBy(original.slice(), 7)
  const second = shuffleBy(original.slice(), 7)
  const other = shuffleBy(original.slice(), 8)

  assert.deepEqual(first, second)
  assert.notDeepEqual(first, other)
  assert.deepEqual([...first].sort((a, b) => a - b), original)
})

test('scoreOf 让更高质量、更新的笔记得分更高', () => {
  const fresh = {
    like_count: 9,
    collect_count: 3,
    comment_count: 2,
    view_count: 200,
    created_at: new Date(NOW).toISOString()
  }
  const older = { ...fresh, created_at: new Date(NOW - 30 * DAY).toISOString() }
  const future = { ...fresh, created_at: new Date(NOW + 10 * DAY).toISOString() }

  assert.ok(scoreOf(fresh, NOW) > scoreOf(older, NOW))
  assert.equal(scoreOf(fresh, NOW), scoreOf({ ...fresh, created_at: undefined }, NOW))
  assert.equal(scoreOf(fresh, NOW), scoreOf(future, NOW), '未来时间按 0 天处理')
  assert.equal(scoreOf({ created_at: new Date(NOW).toISOString() }, NOW), 0)
})

test('scoreOf 收藏权重大于点赞，浏览量按对数计入', () => {
  const liked = {
    like_count: 1,
    collect_count: 0,
    comment_count: 0,
    view_count: 0,
    created_at: new Date(NOW).toISOString()
  }
  const collected = { ...liked, like_count: 0, collect_count: 1 }
  const viewed = { ...liked, like_count: 0, view_count: 20 }

  assert.ok(scoreOf(collected, NOW) > scoreOf(liked, NOW))
  assert.ok(scoreOf(viewed, NOW) > 0)
})

test('buildRecommendOrder / buildCategoryOrder 对空输入返回空页', () => {
  for (const build of [buildRecommendOrder, buildCategoryOrder]) {
    assert.deepEqual(build({ posts: [], seed: 1, limit: 10, offset: 0 }), { ids: [], total: 0 })
    assert.deepEqual(build({ posts: null, seed: 1, limit: 10, offset: 0 }), { ids: [], total: 0 })
    assert.deepEqual(build({ seed: 1, limit: 10, offset: 0 }), { ids: [], total: 0 })
  }
})

test('buildCategoryOrder 同一 seed 顺序稳定且每一页都能拼回完整候选池', () => {
  const posts = makePosts(24)
  const limit = 5
  const seed = 2026

  const firstPage = buildCategoryOrder({ posts, seed, limit, offset: 0 })
  const samePage = buildCategoryOrder({ posts, seed, limit, offset: 0 })
  assert.deepEqual(firstPage, samePage)
  assert.equal(firstPage.total, 24)
  assert.equal(firstPage.ids.length, limit)

  const seen = []
  for (let offset = 0; offset < posts.length; offset += limit) {
    const page = buildCategoryOrder({ posts, seed, limit, offset })
    assert.equal(page.total, 24)
    assert.ok(page.ids.length <= limit)
    seen.push(...page.ids)
  }

  assert.equal(seen.length, posts.length)
  assert.deepEqual(
    [...seen].sort((a, b) => a - b),
    posts.map((post) => post.id)
  )
})

test('buildShuffledPage 每页对同一作者最多保留 MAX_PER_AUTHOR 篇', () => {
  const posts = makePosts(24)
  const limit = 6
  const page = buildCategoryOrder({ posts, seed: 99, limit, offset: 0 })
  const authorById = new Map(posts.map((post) => [post.id, post.user_id]))
  const counts = new Map()
  for (const id of page.ids) {
    const author = authorById.get(id)
    counts.set(author, (counts.get(author) || 0) + 1)
  }

  assert.equal(page.ids.length, limit)
  for (const count of counts.values()) {
    assert.ok(count <= 2, '同页同一作者不应超过 2 篇')
  }
})

test('buildRecommendOrder 翻页沿用同一 seed 不重复、不遗漏', () => {
  const posts = makePosts(24)
  const limit = 7
  const seed = hashSeed('feed-session-1')
  const seen = []

  for (let offset = 0; offset < posts.length; offset += limit) {
    const page = buildRecommendOrder({ posts, seed, limit, offset })
    assert.equal(page.total, posts.length)
    seen.push(...page.ids)
  }

  assert.equal(seen.length, posts.length)
  assert.equal(new Set(seen).size, posts.length)
  assert.deepEqual(
    [...seen].sort((a, b) => a - b),
    posts.map((post) => post.id)
  )
})

test('buildRecommendOrder 刷新换 seed 会改变顺序，同一 seed 可复现', () => {
  const posts = makePosts(24)
  const options = { posts, seed: hashSeed('seed-a'), limit: 24, offset: 0 }

  const first = buildRecommendOrder(options)
  const again = buildRecommendOrder(options)
  const refreshed = buildRecommendOrder({ ...options, seed: hashSeed('seed-b') })

  assert.deepEqual(first, again)
  assert.notDeepEqual(first.ids, refreshed.ids)
})
