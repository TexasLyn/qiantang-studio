// 仅校验批量上传 API 的结构化响应；不访问分享页或任何外部网页。
export function validateLanzouResult(response, expectedFiles) {
  const links = Array.isArray(response) ? response : response?.links
  const files = (Array.isArray(links) ? links : []).flatMap(link =>
    (Array.isArray(link?.files) ? link.files : []))
  const issues = []
  if (!Array.isArray(links) || !links.length) {
    issues.push({code: 'missing_link', message: '上传响应缺少分享链接'})
  } else links.forEach((link, linkIndex) => {
    if (!String(link?.url || '').trim()) issues.push({code: 'missing_link', linkIndex, message: `第 ${linkIndex + 1} 个下载项缺少分享链接`})
  })
  files.forEach(file => {
    if (!String(file?.fileId ?? '').trim()) issues.push({code: 'missing_file_id', name: String(file?.name || ''), message: `响应文件缺少 fileId：${file?.name || '未命名文件'}`})
  })
  const expectedList = Array.isArray(expectedFiles) ? expectedFiles : []
  const matched = new Set()
  const matches = expectedList.map(() => -1)
  const claim = (expectedIndex, predicate) => {
    const index = files.findIndex((file, i) => !matched.has(i) && predicate(file))
    if (index >= 0) {
      matches[expectedIndex] = index
      matched.add(index)
    }
  }
  // fileId（若调用方提供）优先于名称；名称相同也按出现次数一一匹配。
  expectedList.forEach((expected, i) => {
    const id = String(expected?.fileId ?? '').trim()
    if (id) claim(i, file => String(file?.fileId ?? '').trim() === id)
  })
  expectedList.forEach((expected, i) => {
    const name = String(expected?.name || '')
    const id = String(expected?.fileId ?? '').trim()
    if (matches[i] < 0 && name && !id) claim(i, file => String(file?.name || '') === name)
  })
  // 任一方未提供名称时只允许按剩余顺序对应，绝不编造名称或访问网页补全。
  expectedList.forEach((expected, i) => {
    const id = String(expected?.fileId ?? '').trim()
    if (matches[i] < 0 && !id) claim(i, file => !String(expected?.name || '') || !String(file?.name || ''))
  })
  expectedList.forEach((expected, expectedIndex) => {
    const index = matches[expectedIndex]
    if (index < 0) {
      issues.push({code: 'missing_file', expectedIndex, name: String(expected?.name || ''), message: `缺少文件：${expected?.name || '第 ' + (expectedIndex + 1) + ' 项'}`})
      return
    }
    const actual = files[index]
    if (expected?.size != null && (actual?.size == null || Number(actual.size) !== Number(expected.size))) {
      issues.push({code: 'size_mismatch', expectedIndex, name: String(expected?.name || actual?.name || ''), expected: Number(expected.size), actual: Number(actual?.size), message: `文件大小不符：${expected?.name || actual?.name || '未命名文件'}`})
    }
    const expectedHash = String(expected?.sha256 || '').trim().toLowerCase()
    const actualHash = String(actual?.sha256 || '').trim().toLowerCase()
    if (expectedHash && actualHash !== expectedHash) {
      issues.push({code: 'sha256_mismatch', expectedIndex, name: String(expected?.name || actual?.name || ''), expected: expectedHash, actual: actualHash, message: `文件 SHA-256 不符或响应缺少哈希：${expected?.name || actual?.name || '未命名文件'}`})
    }
  })
  files.forEach((file, index) => {
    if (!matched.has(index)) issues.push({code: 'unexpected_file', name: String(file?.name || ''), message: `返回了清单外文件：${file?.name || '未命名文件'}`})
  })
  return {ok: issues.length === 0, issues}
}
