/**
 * 审核页展示用：把笔记/评论内容转成纯文本，并按违规词切分供高亮渲染。
 */

export function toPlainText(value) {
  const raw = String(value || '')
  if (!raw) return ''
  if (!/[<&]/.test(raw)) return raw

  const doc = new DOMParser().parseFromString(raw, 'text/html')
  doc.body.querySelectorAll('br').forEach((br) => br.replaceWith('\n'))
  doc.body.querySelectorAll('div, p').forEach((block) => block.append('\n'))

  return doc.body.textContent.replace(/\n{3,}/g, '\n\n').trim()
}

const escapeRegExp = (word) => String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

export function splitByViolationWords(text, words) {
  const source = String(text || '')
  const unique = [...new Set((words || []).filter(Boolean).map(String))]
    .sort((a, b) => b.length - a.length)
  if (!source || !unique.length) return [{ text: source, hit: false }]

  const pattern = new RegExp(`(${unique.map(escapeRegExp).join('|')})`, 'gi')
  return source
    .split(pattern)
    .filter(part => part.length > 0)
    .map(part => ({ text: part, hit: unique.some(word => word.toLowerCase() === part.toLowerCase()) }))
}
