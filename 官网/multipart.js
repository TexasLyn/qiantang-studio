// 解析 multipart/form-data（工作台与蓝奏适配服务共用，不依赖第三方库）
export function parseMultipartAll(body, boundary) {
  const parts = []
  const delimiter = Buffer.from('--' + boundary)
  let pos = body.indexOf(delimiter)
  while (pos >= 0) {
    let start = pos + delimiter.length
    if (body.subarray(start, start + 2).toString() === '--') break
    const next = body.indexOf(delimiter, start)
    if (next < 0) break
    let part = body.subarray(start, next)
    if (part.subarray(0, 2).toString() === '\r\n') part = part.subarray(2)
    if (part.subarray(part.length - 2).toString() === '\r\n') part = part.subarray(0, part.length - 2)
    const sep = part.indexOf('\r\n\r\n')
    if (sep >= 0) {
      const head = part.subarray(0, sep).toString('utf8')
      const disposition = /content-disposition:([^\r\n]*)/i.exec(head)?.[1] || ''
      const name = /name="([^"]*)"/.exec(disposition)?.[1]
      if (name !== undefined) {
        const filename = (/filename="([^"]*)"/.exec(disposition)?.[1] || '').replace(/[\r\n]/g, '').trim()
        const contentType = (/content-type:\s*([^\r\n]*)/i.exec(head)?.[1] || '').trim()
        parts.push({name, filename, contentType, data: part.subarray(sep + 4)})
      }
    }
    pos = next
  }
  return parts
}

export function parseMultipartField(body, boundary, field) {
  return parseMultipartAll(body, boundary).find(p => p.name === field && !p.filename) || null
}
