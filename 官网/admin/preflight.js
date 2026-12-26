import {sectionIssues} from './exam-sections.js'
import {normalizeLinks} from './netdisk.js'
const TXT = v => String(v ?? '').replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim()
const CODE_RE = /(?:提取码|密码|访问码)\s*[:：]?\s*([\w-]+)/g
const QNUM_RE = /^\s*[（(]?\s*(\d+)(?=$|[\s.．、:：)）])/
const GROUP_NAME = { questions: '试题', answers: '答案' }
const EXAMPLE_HOST_RE = /(^|\.)example\.(com|org|net)$/i
const linesOf = raw => String(raw ?? '')
  .replace(/<br\s*\/?>/gi, '\n')
  .replace(/<\/(?:p|div|li|tr|h[1-6])>/gi, '\n')
  .replace(/<[^>]*>/g, '')
  .replace(/&nbsp;/gi, ' ')
  .split(/\r?\n/)
const isExampleLink = raw => {
  try {
    const u = new URL(raw)
    if (EXAMPLE_HOST_RE.test(u.hostname)) return true
    if (/(?:^|\/)(?:x{3,}|your[-_]?(?:link|url|share)|example)(?:\/|$)/i.test(u.pathname)) return true
    return /示例|替换|你的链接|填入/.test(raw)
  } catch { return false }
}
const isRealUrl = raw => {
  const v = TXT(raw)
  if (!v) return false
  try {
    const u = new URL(v)
    return /^https?:$/i.test(u.protocol) && !isExampleLink(v)
  } catch { return false }
}
const cellText = c => TXT(c && typeof c === 'object' ? c.text ?? c.value ?? c.html ?? '' : c)
const itemText = it => it && typeof it === 'object' ? TXT(it.text ?? it.body ?? it.title ?? it.name ?? it.value ?? it.label ?? '') : TXT(it)
const MAX_PDF_PAGES = 500
export function inspectDraft(doc) {
  const d = doc && typeof doc === 'object' ? doc : {}
  const out = [], add = (severity, code, target, message, extra) => out.push({ code, message, target, severity, ...extra })
  const blocks = (Array.isArray(d.blocks) ? d.blocks : []).filter(b => b && typeof b === 'object')
  const visible = blocks.filter(b => !b.hidden)
  const rawItems = b => (Array.isArray(b.items) ? b.items : [])
  const itemsOf = b => rawItems(b).filter(it => it && typeof it === 'object')
  const itemCount = b => rawItems(b).length
  const idOf = b => (b && b.id) || 'pages'
  const title = TXT(d.meta && d.meta.title)
  const linkRows = normalizeLinks(d)
  const hasShareLink = !!TXT(d.link) || linkRows.some(l => isRealUrl(l.url))
  if (!title) add('warn', 'title-empty', 'title', '标题为空，请补充')
  const hasText = b => !!(TXT(b.text) || TXT(b.body) || TXT(b.title))
  const hasDownloadUrl = b => b.role !== 'download' && itemsOf(b).some(it => isRealUrl(it.url))
  const hasContent = visible.some(b => {
    if (b.type === 'header' || b.type === 'footer' || b.role === 'analysis') return false
    if (b.type === 'downloads') return b.role === 'download' ? hasShareLink : hasDownloadUrl(b)
    if (b.type === 'gallery') return itemCount(b) > 0
    if (b.type === 'image') return !!(b.key || b.src)
    if (b.type === 'table') return (Array.isArray(b.rows) ? b.rows : []).some(r => Array.isArray(r) ? r.some(c => cellText(c)) : cellText(r))
    if (b.type === 'list') return rawItems(b).some(it => itemText(it)) || !!(TXT(b.text) || TXT(b.body))
    return hasText(b)
  })
  if (!hasContent) add('warn', 'empty-draft', 'pages', '没有可见内容')
  const exam = d.exam !== false, galleries = visible.filter(b => b.type === 'gallery')
  const topics = visible.filter(b => ['choice', 'written'].includes(b.role) && TXT(b.text))
  const qBlocks = galleries.filter(b => b.role === 'questions'), aBlocks = galleries.filter(b => b.role === 'answers')
  const countItems = bs => bs.reduce((n, b) => n + itemsOf(b).length, 0)
  if (exam) {
    if ((topics.length || countItems(aBlocks)) && !countItems(qBlocks)) add('warn', 'questions-missing', idOf(qBlocks[0] || topics[0]), '缺少试题图片分组')
    if ((topics.length || countItems(qBlocks)) && !countItems(aBlocks)) add('warn', 'answers-missing', idOf(aBlocks[0] || qBlocks[0]), '缺少答案图片分组')
    const anBlocks = visible.filter(b => b.role === 'analysis')
    const editable = visible.find(b => ['choice', 'written'].includes(b.role))
    if (!topics.length && (anBlocks.length || countItems(qBlocks) || editable))
      add('info', 'analysis-empty', idOf(editable || qBlocks[0]), '简析为空，可补充')
  }
  if(exam&&topics.length)for(const issue of sectionIssues({blocks:visible})){
    add('warn',issue.code,idOf(topics[0]),issue.message)
  }
  const seenNums = new Set()
  let prevNum
  for (const b of visible.filter(b => b.role === 'choice')) {
    for (const line of linesOf(b.text)) {
      const m = QNUM_RE.exec(line)
      if (!m) continue
      const n = Number(m[1]), target = idOf(b)
      if (seenNums.has(n)) add('warn', 'number-duplicate', target, `题号 ${n} 重复`)
      else if (prevNum !== undefined && n < prevNum) add('warn', 'number-order', target, `题号 ${n} 排在 ${prevNum} 之后，顺序疑似错乱`)
      else if (prevNum !== undefined && n > prevNum + 1) add('warn', 'number-gap', target, `题号断档：${prevNum} 之后为 ${n}`)
      seenNums.add(n)
      prevNum = n
    }
  }
  const pdfs = (Array.isArray(d.pdfs) ? d.pdfs : []).filter(p => p && p.key)
  if (pdfs.length) {
    const map = new Map(pdfs.map(p => [p.key, p])), vis = new Map(), hid = new Set()
    for (const b of blocks) {
      if (b.type !== 'gallery') continue
      const seqs = new Map()
      for (const it of (Array.isArray(b.items) ? b.items : [])) {
        if (!it) continue
        const p = map.get(it.pdf)
        if (!p || !Number.isInteger(it.page)) continue
        const nm = p.name || p.key
        if (it.page < 1 || it.page > p.count) {
          if (!b.hidden) add('warn', 'page-range', idOf(b), `《${nm}》第 ${it.page} 页超出总数 ${p.count}`)
          continue
        }
        const k = p.key + '|' + it.page
        if (b.hidden) { hid.add(k); continue }
        if (vis.has(k)) add('warn', 'page-duplicate', idOf(b), `《${nm}》第 ${it.page} 页重复`)
        else vis.set(k, b)
        if (!seqs.has(p.key)) seqs.set(p.key, [])
        seqs.get(p.key).push(it.page)
      }
      if (b.hidden) continue
      for (const [pk, pages] of seqs) if (pages.some((pg, i) => i && pg < pages[i - 1]))
        add('warn', 'page-order', idOf(b), `《${map.get(pk).name || pk}》页码顺序疑似错乱`)
    }
    for (const p of pdfs) {
      const total = Number.isInteger(p.count) ? p.count : 0, nm = p.name || p.key
      if (total > MAX_PDF_PAGES) {
        add('warn', 'pdf-count', 'pages', `《${nm}》页数 ${total} 超过上限 ${MAX_PDF_PAGES}，请复核`)
        continue
      }
      for (let pg = 1; pg <= total; pg++) {
        const k = p.key + '|' + pg
        if (vis.has(k)) continue
        if (hid.has(k)) add('info', 'page-hidden', 'pages', `《${nm}》第 ${pg} 页在隐藏分组中`)
        else add('warn', 'page-missing', 'pages', `《${nm}》缺第 ${pg} 页（共 ${total} 页）`,{pdf:p.key,page:pg})
      }
    }
  }
  const seenImg = new Map(), groupOf = b => TXT(b.title) || `${GROUP_NAME[b.role] || '图片'}分组`
  const imgLabel = (b, it) => {
    const name = TXT(it.name)
    if (name) return name
    if (b.type !== 'image' && Number.isInteger(it.page)) return `${groupOf(b)}第 ${it.page} 页`
    return groupOf(b)
  }
  const checkImg = (b, it) => {
    const ids = [it.hash, it.key].filter(Boolean), hit = ids.find(id => seenImg.has(id))
    if (hit) {
      const cur = imgLabel(b, it), prev = seenImg.get(hit)
      add('warn', 'image-duplicate', idOf(b), `图片重复：${cur === prev ? cur : `${cur} 与 ${prev} 相同`}`)
    }
    const cur = imgLabel(b, it)
    for (const id of ids) if (!seenImg.has(id)) seenImg.set(id, cur)
  }
  for (const b of visible) {
    if (b.type === 'gallery') for (const it of itemsOf(b)) checkImg(b, it)
    else if (b.type === 'image') checkImg(b, b)
  }
  const link = TXT(d.link)
  const hasDownloadEntry = visible.some(b => b.type === 'downloads' && hasDownloadUrl(b))
  const parsedLinks = linkRows.map((row, index) => {
    const value = TXT(row.url), target = index === 0 ? 'link' : `links.${index}`
    let parsed = null
    try { parsed = new URL(value) } catch {}
    let bad = !/^https:\/\//i.test(value)
    if (!bad) bad = !parsed || !!(parsed.username || parsed.password)
    if (bad) add('warn', 'link-protocol', target, '下载链接需为不含账号信息的 HTTPS 地址')
    if (isExampleLink(value)) add('info', 'link-example', target, '这是示例链接，请替换为实际分享地址')
    return { row, parsed, target, index }
  })
  if (!link && exam && !hasDownloadEntry && !hasShareLink) {
    if (pdfs.length) add('info', 'link-missing', 'link', '已附 PDF 原件，微信正文缺分享链接')
    else add('warn', 'link-missing', 'link', '缺少分享链接或下载入口')
  }
  const code = TXT(parsedLinks[0]?.row.code ?? d.code), textCodes = []
  for (const b of visible) {
    const raw = [b.text, b.body, b.title].map(v => String(v ?? '')).join(' ')
    for (const m of raw.matchAll(CODE_RE)) {
      textCodes.push({ b, value: m[1] })
      if (code && m[1] !== code) add('warn', 'code-conflict', idOf(b), `提取码“${m[1]}”与下载提取码“${code}”不一致`)
    }
  }
  for (const { row, parsed, target, index } of parsedLinks) {
    const rowCode = TXT(row.code), urlCodes = []
    if (parsed) for (const [k, v] of parsed.searchParams) if (/^(?:code|pwd)$/i.test(k) && v) urlCodes.push([k, v])
    if (!urlCodes.length) continue
    if (rowCode) for (const [k, v] of urlCodes) if (v !== rowCode)
      add('warn', 'code-conflict', target, `链接参数 ${k}“${v}”与下载提取码“${rowCode}”不一致`)
    if (index === 0) for (const { b, value } of textCodes) {
      if (rowCode && value !== rowCode) continue
      for (const [k, v] of urlCodes) if (v !== value)
        add('warn', 'code-conflict', idOf(b), `链接参数 ${k}“${v}”与提示提取码“${value}”不一致`)
    }
  }
  return out
}
