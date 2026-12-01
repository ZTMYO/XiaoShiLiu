/**
 * 语义分块（Semantic Chunking）
 *
 * 思路出自 Greg Kamradt 的 "5 Levels of Text Splitting"：
 *   1. 把长文按句子拆开
 *   2. 对每个句子做 embedding
 *   3. 算相邻句子的余弦距离 d[i] = 1 - cos(v[i], v[i+1])
 *   4. 距离大的地方说明前后两句在语义上"转了个弯"，就是天然的切分点
 *   5. 用距离分布的百分位取阈值（top 10% 的位置算断点）
 *
 * 纯按百分位切对中文短笔记会切得太碎，所以加了两条长度约束：
 *   块小于 minChars 就不单独成块，大于 maxChars 就强制在当前句前切断。
 * 整篇不超过 maxChars 的直接一块——短笔记硬切只会破坏语义完整度。
 */

import { dot, quantile } from './vector.js'

// 句子终结符：中文标点最常用，英文句号只在后面跟空白时才算（避免切开 3.5 这种）
const CJK_END = '。！？!?…'

/**
 * 按句子切分，同时记下每句在原文里的起止位置（去掉首尾空白后的边界）。
 * 位置保留下来是为了让每个块都能定位回原文，前端要高亮就靠它。
 */
export function splitSentences(source) {
  const text = String(source || '')
  const sentences = []
  let segStart = 0
  let i = 0

  const flush = (end) => {
    const raw = text.slice(segStart, end)
    const trimmed = raw.trim()
    if (trimmed) {
      const lead = raw.length - raw.trimStart().length
      sentences.push({
        text: trimmed,
        start: segStart + lead,
        end: segStart + raw.trimEnd().length
      })
    }
    segStart = end
  }

  while (i < text.length) {
    const ch = text[i]
    const isEnd = CJK_END.includes(ch) ||
      ch === '\n' ||
      (ch === '.' && (i + 1 >= text.length || /\s/.test(text[i + 1])))
    if (isEnd) {
      // 连续出现的终结符和空白一起吞掉，别切出空句
      i++
      while (i < text.length && /[\s。！？!?…]/.test(text[i])) i++
      flush(i)
      continue
    }
    i++
  }
  flush(text.length)
  return sentences
}

/**
 * 纯算法部分：句子和句子向量进去，块出来。不碰网络，方便单独验算。
 * vectors[i] 必须已归一化，这样余弦就是点积。
 */
export function buildChunks({ source, sentences, sentenceVectors, minChars = 120, maxChars = 500, percentile = 90 }) {
  if (!sentences.length) return []

  const lenOf = (s) => s.end - s.start
  const total = sentences.reduce((sum, s) => sum + lenOf(s), 0)
  const whole = () => [{ text: source.slice(sentences[0].start, sentences[sentences.length - 1].end), start: sentences[0].start, end: sentences[sentences.length - 1].end }]

  // 短笔记整篇一块
  if (sentences.length < 3 || total <= maxChars) return whole()

  // 相邻句子的语义距离，向量已归一化所以余弦等于点积
  const gaps = []
  for (let i = 0; i < sentenceVectors.length - 1; i++) {
    gaps.push(1 - dot(sentenceVectors[i], sentenceVectors[i + 1]))
  }
  const threshold = quantile([...gaps].sort((a, b) => a - b), percentile / 100)

  const groups = []
  let current = [0]
  let currentLen = lenOf(sentences[0])

  for (let i = 0; i < gaps.length; i++) {
    const nextLen = lenOf(sentences[i + 1])
    const semanticBreak = gaps[i] >= threshold
    const overSize = currentLen + nextLen > maxChars
    // 只有当前块够长了才允许切，否则会切出一堆碎块
    if (currentLen >= minChars && (semanticBreak || overSize)) {
      groups.push(current)
      current = [i + 1]
      currentLen = nextLen
    } else {
      current.push(i + 1)
      currentLen += nextLen
    }
  }
  groups.push(current)

  // 末块太短就并回前一块（前一块可能因此略微超限，可以接受）
  if (groups.length > 1) {
    const last = groups[groups.length - 1]
    const lastLen = last.reduce((sum, idx) => sum + lenOf(sentences[idx]), 0)
    if (lastLen < minChars) groups[groups.length - 2].push(...groups.pop())
  }

  return groups.map((group) => {
    const start = sentences[group[0]].start
    const end = sentences[group[group.length - 1]].end
    return { text: source.slice(start, end), start, end }
  })
}
