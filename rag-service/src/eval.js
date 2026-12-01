/**
 * 检索质量抽查：两套语料各跑一组查询，结果写到 eval-report.txt
 *
 * 查询集分三类，看的是不同的问题：
 *   · 真实查询——能不能排到对的东西
 *   · 同义改写——脱离字面后向量还认不认
 *   · 噪声查询——库里根本没有对应内容，看自适应阈值有没有把它们拦住
 */

import { writeFileSync } from 'node:fs'
import { openTable, loadCentroid } from './store.js'
import { createImageSearch, createPostSearch } from './search.js'
import { getUsage } from './embed.js'

const IMAGE_QUERIES = [
  '食物', '玩具', '运动', '学习', '风景', '宠物',
  '纸箱', '魔方', '护肤品', '打印机', '西瓜', '排球', '咖啡',
  '图书馆', '宿舍', '操场', '演唱会',
  '乐高', '迪士尼', '杨枝甘露', 'STUDY',
  '一只小猫蜷缩在纸箱里往外看', '冰场上的花滑表演', '阿巴阿巴',
  '死了', '量子纠缠', 'asdfgh'
]

const POST_QUERIES = [
  '抢课失败又捡漏成功',
  '猫咪去世送殡葬',
  '高三怎么提分',
  '冬天被子太厚太薄',
  '蛋炒饭怎么做才不会糊',
  '旁听选修课',
  '宿舍室友相处',
  '期末复习时间安排',
  '食堂哪家好吃',
  '快递丢了怎么办',
  '我想找一篇讲怎么背单词的笔记',
  '有没有人说过度假村打工',
  '股票基金入门',
  '量子计算机原理',
  'zxcvbnm',
  // 元查询：描述"这文档长什么样"而不是"讲什么"，向量余弦天然低，看闸门会不会误杀
  '两个字母的一个专业词是什么意思'
]

const lines = []

async function run(mode, queries, makeSearch) {
  const table = await openTable(mode)
  if (!table) {
    lines.push(`【${mode}】向量表不存在，跳过\n`)
    return
  }
  const search = makeSearch({ table, rows: await table.query().toArray(), centroid: loadCentroid(mode) })
  lines.push(`\n========== ${mode}（共 ${search.total} 条）==========`)

  for (const query of queries) {
    const data = await search.search(query, 5)
    if (!data.results.length) {
      lines.push(`【${query}】无匹配（topZ ${Number.isFinite(data.calibrated.topZ) ? data.calibrated.topZ.toFixed(2) : '-'} < 4，语义复核也不认）`)
      continue
    }
    const tag = data.judged ? '〔语义复核找回〕' : ''
    lines.push(`【${query}】${tag}BM25 命中 ${data.ftsTotal} 条 · topZ ${data.calibrated.topZ.toFixed(2)}`)
    data.results.forEach((r, i) => {
      const text = (r.description || r.chunk_text || '').replace(/\n/g, ' ').slice(0, 46)
      const tag = Number.isFinite(r.rankFts) ? `〔BM25#${r.rankFts}〕` : ''
      const chunk = r.chunk_count > 1 ? ` [块${r.chunk_index + 1}/${r.chunk_count}]` : ''
      lines.push(`  ${i + 1}. 匹配${(r.strength * 100).toFixed(0).padStart(3)}% 余弦${r.semantic.toFixed(3).padStart(6)} ${tag}${chunk} | ${text}`)
    })
  }
  lines.push('')
}

await run('image', IMAGE_QUERIES, createImageSearch)
await run('post', POST_QUERIES, createPostSearch)

const totalQueries = IMAGE_QUERIES.length + POST_QUERIES.length
const usage = getUsage()
const perQuery = usage.calls > 0 ? usage.costYuan / totalQueries : 0
lines.push('')
lines.push(`本次评测 ${totalQueries} 条查询：${usage.calls} 次请求 / ${usage.textTokens.toLocaleString()} token ` +
  `≈ ${usage.costYuan.toFixed(4)} 元（单条查询约 ${(perQuery * 10000).toFixed(2)} 厘）`)

writeFileSync('eval-report.txt', lines.join('\n'), 'utf8')
console.log(`评测完成，结果写到 eval-report.txt`)
console.log(`查询开销：${totalQueries} 条查询消耗 ${usage.calls} 次请求 / ${usage.textTokens.toLocaleString()} token ≈ ${usage.costYuan.toFixed(4)} 元`)
console.log(`单条查询约 ${(perQuery * 100000).toFixed(3)} 分钱`)
