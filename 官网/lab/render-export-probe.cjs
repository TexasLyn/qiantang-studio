const fs = require('node:fs')
const path = require('node:path')

const PREVIEW_ID = '__render_export_probe__'

async function probeRenderAndExport(page, doc, options = {}) {
  const { screenshotPath } = options && typeof options === 'object' ? options : {}
  let renderMetrics = null
  let renderError = null
  let screenshotError = null
  let exportMetrics = null
  let exportError = null

  try {
    renderMetrics = await page.evaluate(probeRenderInPage, { doc })
    if (screenshotPath) {
      try {
        const dir = path.dirname(screenshotPath)
        if (dir && dir !== '.') fs.mkdirSync(dir, { recursive: true })
        await page.locator('#' + PREVIEW_ID).screenshot({ path: screenshotPath, timeout: 15000 })
      } catch (err) {
        screenshotError = errorMessage(err)
      }
    }
  } catch (err) {
    renderError = errorMessage(err)
    renderMetrics = null
  } finally {
    try {
      await page.evaluate(id => {
        const el = document.getElementById(id)
        if (el) el.remove()
      }, PREVIEW_ID)
    } catch {}
  }

  try {
    exportMetrics = await page.evaluate(probeExportInPage, { doc })
  } catch (err) {
    exportError = errorMessage(err)
    exportMetrics = {
      ok: false,
      error: exportError,
      htmlLength: 0,
      brokenSrcCount: 0,
      rawTokenLeaks: [],
      inlineStyleCount: 0
    }
  }

  const result = { renderMetrics, exportMetrics }
  if (renderError) result.renderError = renderError
  if (screenshotError) result.screenshotError = screenshotError
  if (exportError) result.exportError = exportError
  return result
}

function errorMessage(err) {
  if (!err) return 'unknown error'
  if (typeof err === 'string') return err
  return err.message ? String(err.message) : String(err)
}

async function probeRenderInPage({ doc }) {
  const scanRawTokens = text => {
    if (typeof text !== 'string' || !text) return []
    const leaks = []
    const add = (label, re) => {
      if (!leaks.includes(label) && re.test(text)) leaks.push(label)
    }
    add('\\ce{', /\\ce\s*\{/)
    if (!leaks.includes('\\ce{')) add('\\ce', /\\ce/)
    add('_{', /_\{/)
    add('^{', /\^\{/)
    add('**', /\*\*/)
    add('[color=', /\[color=/i)
    add('[/color]', /\[\/color\]/i)
    add('[u]', /\[u\]/i)
    add('[/u]', /\[\/u\]/i)
    add('[b]', /\[b\]/i)
    add('[/b]', /\[\/b\]/i)
    return leaks
  }
  const modelMod = await import('/admin/model.js')
  const renderArticle = globalThis.renderArticle
  if (typeof renderArticle !== 'function') throw new Error('页面缺少全局 renderArticle')
  if (!doc || typeof doc !== 'object') throw new Error('doc 无效')
  const article = modelMod.assemble(doc)
  const settings = doc.settings && typeof doc.settings === 'object' ? doc.settings : {}
  const baseOptions = {
    fontFidelity: settings.fontFidelity ?? true,
    brandFonts: true,
    pangu: settings.pangu ?? false,
    headFont: settings.headFont ?? ''
  }

  let html = ''
  let lastError = null
  for (const mode of ['preview', 'export']) {
    try {
      const out = renderArticle(article, { ...baseOptions, mode })
      const candidate = typeof out === 'string' ? out : (out && typeof out.html === 'string' ? out.html : '')
      if (candidate) {
        html = candidate
        break
      }
    } catch (err) {
      lastError = err
    }
  }
  if (!html) throw new Error('renderArticle 未返回 HTML：' + (lastError && lastError.message ? lastError.message : 'unknown'))

  const old = document.getElementById('__render_export_probe__')
  if (old) old.remove()

  const container = document.createElement('div')
  container.id = '__render_export_probe__'
  container.setAttribute('data-probe', 'render-preview')
  container.style.cssText = [
    'position:fixed',
    'left:0',
    'top:0',
    'width:390px',
    'min-width:390px',
    'max-width:390px',
    'height:auto',
    'overflow-y:visible',
    'overflow-x:auto',
    'display:block',
    'visibility:visible',
    'opacity:1',
    'pointer-events:none',
    'z-index:2147483647',
    'background:#ffffff',
    'box-sizing:border-box',
    'margin:0',
    'padding:0'
  ].join(';')
  container.innerHTML = html
  document.body.appendChild(container)

  const waitImages = async () => {
    const imgs = Array.from(container.querySelectorAll('img'))
    await Promise.all(imgs.map(img => new Promise(resolve => {
      if (img.complete && img.naturalWidth > 0) return resolve()
      let done = false
      const finish = () => {
        if (done) return
        done = true
        img.removeEventListener('load', finish)
        img.removeEventListener('error', finish)
        resolve()
      }
      img.addEventListener('load', finish)
      img.addEventListener('error', finish)
      setTimeout(finish, 4000)
    })))
  }
  await waitImages()
  try {
    if (document.fonts && document.fonts.ready) {
      await Promise.race([document.fonts.ready, new Promise(resolve => setTimeout(resolve, 1500))])
    }
  } catch {}

  const overflowX = Math.max(0, Number(container.scrollWidth || 0) - Number(container.clientWidth || 0))
  const brokenImages = Array.from(container.querySelectorAll('img')).filter(
    img => img.complete === false || Number(img.naturalWidth || 0) === 0
  ).length
  const visibleText = typeof container.innerText === 'string'
    ? container.innerText
    : String(container.textContent || '')
  const visibleTextLength = visibleText.trim().length

  const blockSelector = 'p,h1,h2,h3,h4,h5,h6,li,blockquote,figcaption,pre'
  const emptyVisibleBlocks = Array.from(container.querySelectorAll(blockSelector)).filter(el => {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false
    const rect = el.getBoundingClientRect()
    if (rect.width <= 0 || rect.height <= 0) return false
    if (el.querySelector('img,video,svg,canvas,iframe,hr,table')) return false
    const text = typeof el.innerText === 'string' ? el.innerText : String(el.textContent || '')
    return !text.trim()
  }).length

  const rawSyntaxLeaks = scanRawTokens(visibleText)
  return {
    overflowX,
    brokenImages,
    visibleTextLength,
    emptyVisibleBlocks,
    rawSyntaxLeaks
  }
}

async function probeExportInPage({ doc }) {
  const scanRawTokens = text => {
    if (typeof text !== 'string' || !text) return []
    const leaks = []
    const add = (label, re) => {
      if (!leaks.includes(label) && re.test(text)) leaks.push(label)
    }
    add('\\ce{', /\\ce\s*\{/)
    if (!leaks.includes('\\ce{')) add('\\ce', /\\ce/)
    add('_{', /_\{/)
    add('^{', /\^\{/)
    add('**', /\*\*/)
    add('[color=', /\[color=/i)
    add('[/color]', /\[\/color\]/i)
    add('[u]', /\[u\]/i)
    add('[/u]', /\[\/u\]/i)
    add('[b]', /\[b\]/i)
    add('[/b]', /\[\/b\]/i)
    return leaks
  }
  const fallback = {
    ok: false,
    error: null,
    htmlLength: 0,
    brokenSrcCount: 0,
    rawTokenLeaks: [],
    inlineStyleCount: 0
  }
  try {
    if (!doc || typeof doc !== 'object') throw new Error('doc 无效')
    const delivery = await import('/admin/delivery.js')
    if (!delivery || typeof delivery.build !== 'function') throw new Error('delivery.build 不可用')
    const signal = new AbortController().signal
    const output = await delivery.build(doc, () => {}, signal)
    const html = typeof output === 'string'
      ? output
      : (output && typeof output.html === 'string' ? output.html : '')
    if (!html) throw new Error('delivery.build 未返回 HTML')

    const parsed = new DOMParser().parseFromString(html, 'text/html')
    const isValidSrc = raw => {
      if (typeof raw !== 'string') return false
      const s = raw.trim()
      if (!s || s === '#' || /^(?:null|undefined)$/i.test(s)) return false
      if (/^(?:about:|javascript:)/i.test(s)) return false
      if (/^data:image\//i.test(s)) {
        const comma = s.indexOf(',')
        if (comma < 0) return false
        return s.slice(comma + 1).trim().length > 0
      }
      if (/^https?:\/\//i.test(s)) return true
      if (/^blob:/i.test(s)) return true
      if (/^\/\//.test(s)) return true
      if (/^\/media\//.test(s)) return true
      if (s.startsWith(location.origin + '/media/')) return true
      return false
    }

    let brokenSrcCount = 0
    for (const img of Array.from(parsed.querySelectorAll('img'))) {
      if (!isValidSrc(img.getAttribute('src'))) brokenSrcCount++
    }
    const inlineStyleCount = parsed.querySelectorAll('[style]').length

    const root = parsed.body ? parsed.body.cloneNode(true) : parsed.documentElement.cloneNode(true)
    for (const node of Array.from(root.querySelectorAll('script,style,noscript,template'))) node.remove()
    const text = String(root.textContent || '')
    const rawTokenLeaks = scanRawTokens(text)
    const noEscapedDollar = text.replace(/\\\$/g, '')
    if ((noEscapedDollar.match(/\$/g) || []).length > 0 && !rawTokenLeaks.includes('$...$')) {
      rawTokenLeaks.push('$...$')
    }

    return {
      ok: true,
      error: null,
      htmlLength: html.length,
      brokenSrcCount,
      rawTokenLeaks,
      inlineStyleCount
    }
  } catch (err) {
    return {
      ...fallback,
      error: err && err.message ? String(err.message) : String(err)
    }
  }
}

module.exports = { probeRenderAndExport }
