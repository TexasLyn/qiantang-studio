/* ==========================================================================
   05-icons.js —— 细线图标
   按 VI 第 8 节：24 栅格、线宽 1.6、圆头、圆角连接；界面里 16–22px。
   全部内联，不依赖任何图标库。
   ========================================================================== */

const ICONS = {
  drag: '<circle cx="9" cy="6" r="1.2"/><circle cx="15" cy="6" r="1.2"/><circle cx="9" cy="12" r="1.2"/><circle cx="15" cy="12" r="1.2"/><circle cx="9" cy="18" r="1.2"/><circle cx="15" cy="18" r="1.2"/>',
  more: '<circle cx="5.5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="18.5" cy="12" r="1.3"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  x: '<path d="M6 6l12 12M18 6L6 18"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  undo: '<path d="M9 7 4 12l5 5"/><path d="M4 12h10a5.5 5.5 0 0 1 0 11h-2"/>',
  redo: '<path d="M15 7l5 5-5 5"/><path d="M20 12H10a5.5 5.5 0 0 0 0 11h2"/>',
  bold: '<path d="M7 5h5.5a3.5 3.5 0 0 1 0 7H7z"/><path d="M7 12h6.5a3.5 3.5 0 0 1 0 7H7z"/>',
  italic: '<path d="M15 5h-4M13 19H9M13.5 5l-3 14"/>',
  underline: '<path d="M7 5v6.5a5 5 0 0 0 10 0V5"/><path d="M6 20h12"/>',
  sup: '<path d="M5 19l6-9 4 6"/><path d="M16.5 5.5h4.5M16.5 8.5h4.5"/>',
  sub: '<path d="M5 15l6-9 4 6"/><path d="M16.5 15.5h4.5M16.5 18.5h4.5"/>',
  clear: '<path d="M5 7h14"/><path d="M10 7V5h4v2"/><path d="M7 7l1 12h8l1-12"/><path d="M10 11v5M14 11v5"/>',
  heading: '<path d="M5 6v12M13 6v12M5 12h8"/>',
  text: '<path d="M5 7h14M5 12h14M5 17h9"/>',
  list: '<circle cx="6" cy="8" r="1"/><circle cx="6" cy="12" r="1"/><circle cx="6" cy="16" r="1"/><path d="M10 8h9M10 12h9M10 16h9"/>',
  divider: '<path d="M4 12h16"/>',
  callout: '<circle cx="12" cy="12" r="8"/><path d="M12 11v5"/><circle cx="12" cy="8" r="0.9"/>',
  card: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 9.5h16"/><path d="M8 13h8"/>',
  quote: '<path d="M9 7H6.5A1.5 1.5 0 0 0 5 8.5V11a1.5 1.5 0 0 0 1.5 1.5H9V7z"/><path d="M19 7h-2.5A1.5 1.5 0 0 0 15 8.5V11a1.5 1.5 0 0 0 1.5 1.5H19V7z"/><path d="M9 12.5c0 2-1 3.5-3 4.5M19 12.5c0 2-1 3.5-3 4.5"/>',
  code: '<path d="M9 8l-4 4 4 4M15 8l4 4-4 4"/>',
  image: '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.4"/><path d="M5 17l4.5-4.5 3.5 3.5 2.5-2.5L20 17"/>',
  gallery: '<rect x="3" y="7" width="13" height="11" rx="2"/><path d="M7 7V5.5A1.5 1.5 0 0 1 8.5 4h10A1.5 1.5 0 0 1 20 5.5v9a1.5 1.5 0 0 1-1.5 1.5H16"/><path d="M5 16l3-3 2.5 2.5L13 13l3 3"/>',
  table: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 10h16M4 14.5h16M10 5v14"/>',
  caption: '<rect x="4" y="5" width="16" height="9" rx="1.5"/><path d="M7 18h10"/>',
  preface: '<path d="M12 6.5c-1.8-1.4-4.2-2-7-1.5v12c2.8-.5 5.2.1 7 1.5 1.8-1.4 4.2-2 7-1.5V5c-2.8-.5-5.2.1-7 1.5z"/><path d="M12 6.5v12"/>',
  conclusion: '<path d="M5 21V4"/><path d="M5 5h11l-2 3.5 2 3.5H5"/>',
  downloads: '<path d="M12 4v10"/><path d="M8 11l4 4 4-4"/><path d="M5 19h14"/>',
  header: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 9.5h16"/>',
  footer: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M4 14.5h16"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="M20 20l-3.5-3.5"/>',
  trash: '<path d="M5 7h14"/><path d="M10 7V5h4v2"/><path d="M7 7l1 12h8l1-12"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  up: '<path d="M12 19V5"/><path d="M6 11l6-6 6 6"/>',
  down: '<path d="M12 5v14"/><path d="M6 13l6 6 6-6"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M4 4l16 16"/><path d="M9.5 5.8A9.6 9.6 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-3.3 4"/><path d="M6.3 7.8A16.7 16.7 0 0 0 2.5 12s3.5 6.5 9.5 6.5a9.7 9.7 0 0 0 3.6-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4"/>',
  moon: '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/>',
  file: '<path d="M14 4H7a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9z"/><path d="M14 4v5h5"/>',
  upload: '<path d="M12 15V5"/><path d="M8 9l4-4 4 4"/><path d="M5 19h14"/>',
  download: '<path d="M12 5v10"/><path d="M8 11l4 4 4-4"/><path d="M5 19h14"/>',
  template: '<rect x="4" y="4" width="16" height="16" rx="2"/><path d="M4 9h16M9 9v11"/>',
  focus: '<path d="M4 9V5h4M20 9V5h-4M4 15v4h4M20 15v4h-4"/><circle cx="12" cy="12" r="2.5"/>',
  sidebar: '<rect x="4" y="5" width="16" height="14" rx="2"/><path d="M9.5 5v14"/>',
  sparkle: '<path d="M12 4l1.6 4.4L18 10l-4.4 1.6L12 16l-1.6-4.4L6 10l4.4-1.6z"/><path d="M18.5 15.5l.7 1.8 1.8.7-1.8.7-.7 1.8-.7-1.8-1.8-.7 1.8-.7z"/>',
  chevronRight: '<path d="M9 6l6 6-6 6"/>',
  chevronLeft: '<path d="M15 6l-6 6 6 6"/>',
  link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
  qr: '<rect x="4" y="4" width="6" height="6" rx="1"/><rect x="14" y="4" width="6" height="6" rx="1"/><rect x="4" y="14" width="6" height="6" rx="1"/><path d="M14 14h2v2h-2zM18 14h2M14 18h2M18 18h2v2h-2z"/>',
  publish: '<path d="M5 12l14-7-4 14-3-5z"/><path d="M12 14l7-9"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8"/>',
  word: '<path d="M4 6h16v12H4z"/><path d="M8 9l1.5 6L11 10l1.5 5L14 9"/>',
  markdown: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M6.5 15V9l2.5 3 2.5-3v6M15 9v6M15 15l-2-2M15 15l2-2"/>',
  clock: '<circle cx="12" cy="12" r="8"/><path d="M12 8v4l2.5 2"/>',
  pin: '<path d="M12 21v-7"/><path d="M8 4h8l-1 6 2 3H7l2-3z"/>'
};

/* 组件类型 → 图标 */
const TYPE_ICONS = {
  h1: 'heading', h2: 'heading', p: 'text', list: 'list', divider: 'divider',
  callout: 'callout', card: 'card', quote: 'quote', code: 'code',
  image: 'image', gallery: 'gallery', table: 'table', caption: 'caption',
  preface: 'preface', conclusion: 'conclusion', downloads: 'downloads',
  header: 'header', footer: 'footer'
};

function icon(name, size) {
  const body = ICONS[name] || '';
  const s = size || 16;
  return '<svg class="ic" width="' + s + '" height="' + s + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + body + '</svg>';
}

/* 把静态标记里的 <span data-ic="name"></span> 换成真实图标 */
function hydrateIcons(root) {
  $$('[data-ic]', root || document).forEach(function (el) {
    const size = Number(el.dataset.icSize) || 16;
    el.innerHTML = icon(el.dataset.ic, size);
    el.classList.add('ic-wrap');
  });
}
