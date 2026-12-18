/* ==========================================================================
   10-brand.js —— 品牌令牌、图片处理、二维码、示例插图
   色彩与字体全部取自《钱塘化韵官方网站 · 设计规范》v2.0 第 3、5 节，未做任何重新设计。
   ========================================================================== */

const C = {
  teal: '#007E6C', teal700: '#006456', teal100: '#CFE7E1', teal50: '#E9F4F1',
  blue: '#1B6CB3', blue700: '#154F88', blue50: '#E9F1F9',
  seal: '#E60012',
  ink: '#10201D', ink700: '#344846', ink500: '#5D706E', ink300: '#B3C0BE',
  paper: '#FFFFFF', paper2: '#F4F8F7', paper3: '#E7EFED',
  line: '#D9E2E0', lineStrong: '#B9C6C4',
  okFg: '#0A6B4F', okBg: '#E6F4EE', okLine: '#9FD0BF',
  warnFg: '#7A5200', warnBg: '#FFF4D9', warnLine: '#E6C06A',
  errFg: '#A61B14', errBg: '#FDECEA', errLine: '#EFB3AF',
  infoFg: '#154F88', infoBg: '#E9F1F9', infoLine: '#A9C7E6'
};

/* 导出用字体栈：只用系统字体，不依赖任何自定义 Web Font（公众号后台会丢弃 @font-face） */
const F = {
  /* 剪贴板导出用：只用系统字体，不依赖任何自定义 Web Font */
  hei: "-apple-system,BlinkMacSystemFont,'PingFang SC','HarmonyOS Sans SC','MiSans','Microsoft YaHei UI','Microsoft YaHei','Noto Sans CJK SC','Source Han Sans SC',sans-serif",
  song: "'Songti SC','STSong','Noto Serif CJK SC','Source Han Serif SC','SimSun',serif",
  num: "'Helvetica Neue',Arial,'PingFang SC','Microsoft YaHei',sans-serif",
  /* 编辑器预览与导出的 HTML 文件用：优先内嵌的品牌字体子集（西文族故意不以通用族结尾，见字体方案说明 4.6） */
  heiBrand: "-apple-system,BlinkMacSystemFont,'PingFang SC','HarmonyOS Sans SC','MiSans','Microsoft YaHei UI','Microsoft YaHei','Noto Sans CJK SC','Source Han Sans SC','QTH Latin Sans',sans-serif",
  songBrand: "'QTH Latin Serif',Georgia,'Times New Roman','QTH Song','QTH Song Fallback','Songti SC','STSong','Noto Serif CJK SC','Source Han Serif SC',SimSun,serif",
  numBrand: "'QTH Latin Sans','Helvetica Neue',Arial,'PingFang SC','Microsoft YaHei',sans-serif"
};

const TONES = {
  key: { fg: C.teal700, bg: C.teal50, line: C.teal100, tag: '重点' },
  info: { fg: C.infoFg, bg: C.infoBg, line: C.infoLine, tag: '提示' },
  warn: { fg: C.warnFg, bg: C.warnBg, line: C.warnLine, tag: '注意' },
  err: { fg: C.errFg, bg: C.errBg, line: C.errLine, tag: '易错' }
};

/* 富文本里允许出现的文字颜色（品牌色 + 墨色 + 状态色） */
const TEXT_COLORS = [
  { v: '#10201D', n: '正文墨色' },
  { v: '#344846', n: '次要墨色' },
  { v: '#006456', n: '品牌青·深' },
  { v: '#007E6C', n: '品牌青' },
  { v: '#154F88', n: '品牌蓝·深' },
  { v: '#7A5200', n: '提示棕' },
  { v: '#A61B14', n: '错误红' }
];

/* ---------- 图片地址判定 ---------- */
const isDataImg = (s) => /^data:image\//i.test(s || '');
const isRemoteImg = (s) => /^https?:\/\//i.test(s || '');
const isBlobUrl = (s) => /^blob:/i.test(s || '');
const isUsableSrc = (s) => isDataImg(s) || isRemoteImg(s);

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const im = new Image();
    im.onload = () => resolve(im);
    im.onerror = () => reject(new Error('图片解码失败'));
    im.src = src;
  });
}

/* 把任意图片地址转成「可导出的位图 data URI」：
   - blob: 一律拒绝（公众号后台无法访问，编辑器里也不允许留下 blob 地址）
   - 远程地址原样返回（后台会自行抓取）
   - 本地 data URI：按最大宽度重绘，SVG 顺带转成 PNG */
async function rasterize(src, maxW, opts) {
  opts = opts || {};
  if (isRemoteImg(src)) return { src: src, w: 0, h: 0, remote: true, ok: true };
  if (!isDataImg(src)) return { src: '', w: 0, h: 0, remote: false, ok: false, reason: isBlobUrl(src) ? 'blob 地址不可导出' : '图片地址无效' };
  const im = await loadImage(src);
  const w0 = im.naturalWidth || im.width;
  const h0 = im.naturalHeight || im.height;
  if (!w0 || !h0) return { src: '', w: 0, h: 0, remote: false, ok: false, reason: '图片尺寸为 0' };
  let w = w0, h = h0;
  if (maxW && w0 > maxW) { w = maxW; h = Math.round(h0 * maxW / w0); }
  const maybeAlpha = /^data:image\/(png|svg\+xml|gif|webp)/i.test(src);
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const cx = cv.getContext('2d');
  if (!maybeAlpha) { cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, w, h); }
  cx.drawImage(im, 0, 0, w, h);
  let keepAlpha = maybeAlpha;
  if (maybeAlpha && !opts.forcePng) {
    /* 抽检透明度：整幅不透明就转 JPEG，剪贴板体积能小一大截 */
    try {
      const data = cx.getImageData(0, 0, w, h).data;
      let opaque = true;
      for (let i = 3; i < data.length; i += 16) { if (data[i] < 250) { opaque = false; break; } }
      keepAlpha = !opaque;
    } catch (e) { keepAlpha = true; }
  }
  if (!keepAlpha) { cx.fillStyle = '#FFFFFF'; cx.fillRect(0, 0, w, h); cx.drawImage(im, 0, 0, w, h); }
  const type = keepAlpha ? 'image/png' : 'image/jpeg';
  let out;
  try { out = cv.toDataURL(type, type === 'image/jpeg' ? 0.86 : undefined); }
  catch (e) { return { src: '', w: 0, h: 0, remote: false, ok: false, reason: '画布导出失败（可能是跨域图片）' }; }
  return { src: out, w: w, h: h, remote: false, ok: true };
}

/* 读入用户选择的图片文件：统一转成 data URI 存储，绝不保留 blob: */
async function fileToImage(file, maxStoreW) {
  const dataURL = await new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error('读取文件失败'));
    fr.readAsDataURL(file);
  });
  let natW = 0, natH = 0, src = dataURL;
  try {
    const im = await loadImage(dataURL);
    natW = im.naturalWidth || im.width;
    natH = im.naturalHeight || im.height;
    const limit = maxStoreW || 1600;
    if (natW > limit) {
      const r = await rasterize(dataURL, limit);
      if (r.ok) { src = r.src; natW = r.w; natH = r.h; }
    }
  } catch (e) { /* 尺寸读不到不致命，导出时会重绘 */ }
  return {
    src: src,
    name: file.name || '未命名图片',
    natW: natW,
    natH: natH,
    bytes: Math.round((src.length * 3) / 4),
    mime: (file.type || 'image/png')
  };
}

/* ---------- 二维码（qrcode-generator，MIT） ---------- */
function makeQRDataURL(text, opts) {
  opts = opts || {};
  if (!text) return '';
  try {
    const qr = QRGen(0, opts.ecc || 'M');
    qr.addData(String(text));
    qr.make();
    const n = qr.getModuleCount();
    const quiet = 4;
    const scale = opts.scale || 8;
    const size = (n + quiet * 2) * scale;
    const cv = document.createElement('canvas');
    cv.width = size; cv.height = size;
    const cx = cv.getContext('2d');
    cx.fillStyle = '#FFFFFF';
    cx.fillRect(0, 0, size, size);
    cx.fillStyle = opts.color || C.ink;
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        if (qr.isDark(y, x)) cx.fillRect((quiet + x) * scale, (quiet + y) * scale, scale, scale);
      }
    }
    const url = cv.toDataURL('image/png');
    makeQRDataURL.lastSize = size;
    return url;
  } catch (e) {
    return '';
  }
}

/* ---------- 示例插图：用 canvas 现画，输出 PNG data URI ---------- */
const FIG_FONT = "-apple-system,BlinkMacSystemFont,'PingFang SC','Microsoft YaHei',sans-serif";

function figBase(w, h) {
  const cv = document.createElement('canvas');
  cv.width = w; cv.height = h;
  const cx = cv.getContext('2d');
  cx.fillStyle = '#FFFFFF';
  cx.fillRect(0, 0, w, h);
  cx.textBaseline = 'middle';
  return { cv: cv, cx: cx };
}

/* 图 1：0.1000 mol/L Ce(SO4)2 滴定 20.00 mL 0.1000 mol/L Fe2+ 的电位滴定曲线（1 mol/L H2SO4） */
function drawTitrationCurve() {
  const W = 1080, H = 700;
  const { cv, cx } = figBase(W, H);
  const L = 110, R = W - 60, T = 90, B = H - 110;
  const E0 = 0.5, E1 = 1.7, V0 = 0, V1 = 40;
  const X = (v) => L + ((v - V0) / (V1 - V0)) * (R - L);
  const Y = (e) => B - ((e - E0) / (E1 - E0)) * (B - T);
  const EFe = 0.77, ECe = 1.44, Veq = 20;

  cx.strokeStyle = C.teal100;
  cx.lineWidth = 1;
  cx.fillStyle = C.teal50;
  cx.fillRect(L, Y(1.263), R - L, Y(0.947) - Y(1.263));

  cx.strokeStyle = C.line;
  cx.lineWidth = 1.5;
  for (let e = 0.6; e <= 1.61; e += 0.2) {
    cx.beginPath(); cx.moveTo(L, Y(e)); cx.lineTo(R, Y(e)); cx.stroke();
    cx.fillStyle = C.ink500;
    cx.font = '28px ' + FIG_FONT;
    cx.textAlign = 'right';
    cx.fillText(e.toFixed(1), L - 14, Y(e));
  }
  for (let v = 0; v <= 40; v += 5) {
    cx.beginPath(); cx.moveTo(X(v), B); cx.lineTo(X(v), B + 8); cx.stroke();
    cx.fillStyle = C.ink500;
    cx.font = '28px ' + FIG_FONT;
    cx.textAlign = 'center';
    cx.fillText(String(v), X(v), B + 32);
  }

  cx.strokeStyle = C.ink700;
  cx.lineWidth = 2.5;
  cx.beginPath(); cx.moveTo(L, T - 10); cx.lineTo(L, B); cx.lineTo(R, B); cx.stroke();

  cx.fillStyle = C.ink;
  cx.font = '30px ' + FIG_FONT;
  cx.textAlign = 'center';
  cx.fillText('V(Ce⁴⁺) / mL', (L + R) / 2, B + 72);
  cx.save();
  cx.translate(34, (T + B) / 2);
  cx.rotate(-Math.PI / 2);
  cx.fillText('E / V', 0, 0);
  cx.restore();

  cx.strokeStyle = C.teal;
  cx.lineWidth = 5;
  cx.lineJoin = 'round';
  cx.beginPath();
  for (let i = 0; i <= 800; i++) {
    const v = (i / 800) * 40;
    let e;
    if (Math.abs(v - Veq) < 0.02) e = (EFe + ECe) / 2;
    else if (v < Veq) e = EFe + 0.059 * Math.log10(v / (Veq - v));
    else e = ECe + 0.059 * Math.log10((v - Veq) / Veq);
    const x = X(v), y = Y(clamp(e, E0, E1));
    if (i === 0) cx.moveTo(x, y); else cx.lineTo(x, y);
  }
  cx.stroke();

  cx.strokeStyle = C.ink300;
  cx.lineWidth = 2;
  cx.setLineDash([10, 8]);
  cx.beginPath(); cx.moveTo(X(Veq), T); cx.lineTo(X(Veq), B); cx.stroke();
  cx.setLineDash([]);
  cx.fillStyle = C.ink700;
  cx.font = '28px ' + FIG_FONT;
  cx.textAlign = 'center';
  cx.fillText('化学计量点 20.00 mL', X(Veq), T + 6);

  cx.strokeStyle = C.warnFg;
  cx.lineWidth = 2;
  cx.setLineDash([6, 6]);
  cx.beginPath(); cx.moveTo(L, Y(1.06)); cx.lineTo(R, Y(1.06)); cx.stroke();
  cx.setLineDash([]);
  cx.fillStyle = C.warnFg;
  cx.font = '28px ' + FIG_FONT;
  cx.textAlign = 'right';
  cx.fillText('邻二氮菲亚铁 1.06 V', R - 8, Y(1.06) - 24);

  cx.fillStyle = C.teal700;
  cx.font = '600 30px ' + FIG_FONT;
  cx.textAlign = 'left';
  cx.fillText('突跃范围 0.95 – 1.26 V', L + 16, Y(1.263) - 26);

  cx.fillStyle = C.ink;
  cx.font = '600 34px ' + FIG_FONT;
  cx.textAlign = 'left';
  cx.fillText('Ce⁴⁺ 滴定 Fe²⁺ 的电位滴定曲线', L - 40, 44);
  cx.fillStyle = C.ink500;
  cx.font = '26px ' + FIG_FONT;
  cx.fillText('0.1000 mol/L Ce(SO₄)₂ 滴定 20.00 mL 0.1000 mol/L Fe²⁺，1 mol/L H₂SO₄', L - 40, H - 30);
  return cv.toDataURL('image/png');
}

/* 试卷图片版的示意页：只用来演示「图片组」，不是真实试卷 */
function drawExamPage(n) {
  const W = 760, H = 1040;
  const { cv, cx } = figBase(W, H);
  cx.fillStyle = C.ink;
  cx.font = '600 32px ' + FIG_FONT;
  cx.textAlign = 'center';
  cx.fillText('配套练习（示例图片）', W / 2, 62);
  cx.font = '22px ' + FIG_FONT;
  cx.fillStyle = C.ink500;
  cx.fillText('第 ' + n + ' 页', W / 2, H - 44);
  let y = 140;
  for (let q = 1; q <= 4; q++) {
    cx.fillStyle = C.ink;
    cx.font = '600 24px ' + FIG_FONT;
    cx.textAlign = 'left';
    cx.fillText((n * 10 + q) + '.', 60, y);
    cx.strokeStyle = C.line;
    cx.lineWidth = 2;
    for (let l = 0; l < 4; l++) {
      cx.beginPath();
      cx.moveTo(112, y + 14 + l * 34);
      cx.lineTo(W - 60 - (l === 3 ? 240 : 0), y + 14 + l * 34);
      cx.stroke();
    }
    y += 190;
  }
  return cv.toDataURL('image/png');
}

/* 图 2：常用氧化还原指示剂的变色电势与滴定突跃范围对照 */
function drawIndicatorBand() {
  const W = 1080, H = 560;
  const { cv, cx } = figBase(W, H);
  const L = 150, R = W - 70, T = 96, B = H - 96;
  const E0 = 0.4, E1 = 1.8;
  const X = (e) => L + ((e - E0) / (E1 - E0)) * (R - L);

  cx.fillStyle = C.teal50;
  cx.fillRect(X(0.947), T, X(1.263) - X(0.947), B - T);
  cx.strokeStyle = C.teal100;
  cx.lineWidth = 1;
  cx.strokeRect(X(0.947), T, X(1.263) - X(0.947), B - T);
  cx.fillStyle = C.teal700;
  cx.font = '600 28px ' + FIG_FONT;
  cx.textAlign = 'center';
  cx.fillText('突跃范围', (X(0.947) + X(1.263)) / 2, T - 26);

  cx.strokeStyle = C.ink700;
  cx.lineWidth = 2.5;
  cx.beginPath(); cx.moveTo(L, B); cx.lineTo(R, B); cx.stroke();
  for (let e = 0.4; e <= 1.81; e += 0.2) {
    cx.beginPath(); cx.moveTo(X(e), B); cx.lineTo(X(e), B + 8); cx.stroke();
    cx.fillStyle = C.ink500;
    cx.font = '26px ' + FIG_FONT;
    cx.textAlign = 'center';
    cx.fillText(e.toFixed(1), X(e), B + 32);
  }
  cx.fillStyle = C.ink;
  cx.font = '28px ' + FIG_FONT;
  cx.fillText('条件电势 E / V', (L + R) / 2, B + 70);

  const rows = [
    { n: '二苯胺磺酸钠', e: 0.85, c: C.blue },
    { n: '邻二氮菲亚铁', e: 1.06, c: C.teal },
    { n: 'KMnO₄（自身）', e: 1.51, c: C.ink700 }
  ];
  rows.forEach((r, i) => {
    const y = T + 50 + i * 92;
    cx.fillStyle = C.ink700;
    cx.font = '28px ' + FIG_FONT;
    cx.textAlign = 'right';
    cx.fillText(r.n, L - 18, y);
    cx.strokeStyle = r.c;
    cx.lineWidth = 4;
    cx.beginPath(); cx.moveTo(X(r.e), y - 26); cx.lineTo(X(r.e), y + 26); cx.stroke();
    cx.fillStyle = r.c;
    cx.beginPath(); cx.arc(X(r.e), y, 9, 0, Math.PI * 2); cx.fill();
    cx.font = '600 26px ' + FIG_FONT;
    cx.textAlign = 'left';
    cx.fillText(r.e.toFixed(2) + ' V', X(r.e) + 16, y);
  });

  cx.fillStyle = C.ink;
  cx.font = '600 34px ' + FIG_FONT;
  cx.textAlign = 'left';
  cx.fillText('指示剂变色电势与突跃范围', 60, 44);
  return cv.toDataURL('image/png');
}
