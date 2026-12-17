// PDF로 저장 (2026-12-13)
// 휴대폰 앱 안 브라우저(카카오톡 등)처럼 인쇄 화면이 열리지 않는 곳에서도 연습지·도전지·보고서를 PDF로 받을 수 있게 합니다.
// 외부 라이브러리 없이 브라우저 기능만 씁니다:
//  1) 인쇄할 쪽의 HTML과 이 앱의 CSS를 SVG(foreignObject)에 담아 그림으로 그리고
//  2) 그 그림(JPEG)을 A4 쪽마다 한 장씩 넣은 PDF 파일을 직접 만듭니다.
// 글꼴: SVG 그림 안에서는 웹 글꼴(Noto Sans KR)을 못 불러 기기 기본 한글 글꼴로 그려집니다.
(function () {
  const MM = 96 / 25.4;              // CSS px / mm
  const PT = 72 / 25.4;              // PDF pt / mm
  const A4 = { width: 210, height: 297 };
  // 보고서처럼 길게 이어지는 글은 이 여백 안에 나눠 담습니다(인쇄의 @page 여백과 같게).
  const REPORT_MARGIN = { top: 16, right: 15, bottom: 18, left: 15 };

  // 이 앱의 CSS를 모읍니다. 인쇄 전용 규칙(@media print)은 조건을 벗겨 그대로 넣어, PDF가 인쇄 결과와 같게 보이게 합니다.
  let cssCache = '';
  function appCSS() {
    if (cssCache) return cssCache;
    const parts = [];
    const take = (rules) => {
      for (const rule of rules) {
        if (rule.type === CSSRule.IMPORT_RULE || rule.type === CSSRule.FONT_FACE_RULE || rule.type === CSSRule.PAGE_RULE) continue;
        if (rule.type === CSSRule.MEDIA_RULE) {
          const media = rule.media.mediaText;
          if (/\bprint\b/.test(media) && !/\bscreen\b/.test(media)) take(rule.cssRules);
          continue; // 화면 크기·터치 조건 규칙은 종이에 필요 없습니다.
        }
        if (/url\((['"]?)https?:/i.test(rule.cssText) || /^\s*(html|body)\b/.test(rule.selectorText || '')) continue;
        parts.push(rule.cssText);
      }
    };
    for (const sheet of document.styleSheets) {
      let rules;
      try { rules = sheet.cssRules; } catch { continue; } // 다른 주소의 글꼴 CSS는 읽을 수 없어 건너뜁니다.
      take(rules);
    }
    cssCache = parts.join('\n').replace(/<\/style/gi, '<\\/style');
    return cssCache;
  }

  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const stageHTML = (html, kind, widthPx) => `<div id="printStage" data-kind="${kind}" style="display:block !important;position:static;width:${widthPx}px;margin:0;background:#fff">${html}</div>`;

  // 높이 재기: SVG 그림과 똑같은 CSS(글꼴도 같은 기기 기본 글꼴)를 쓰는 숨은 iframe에 놓고 잽니다.
  async function measure(html, kind, widthPx) {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.style.cssText = `position:fixed;left:-30000px;top:0;width:${widthPx}px;height:200px;border:0;visibility:hidden`;
    const loaded = new Promise((resolve) => { frame.onload = resolve; });
    frame.srcdoc = `<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;padding:0;background:#fff}${appCSS()}</style></head><body>${stageHTML(html, kind, widthPx)}</body></html>`;
    document.body.append(frame);
    try {
      await loaded;
      const doc = frame.contentDocument;
      await Promise.all([...doc.images].map((img) => (img.complete ? null : new Promise((resolve) => { img.onload = img.onerror = resolve; }))));
      const stage = doc.querySelector('#printStage');
      return Math.ceil(stage.getBoundingClientRect().height);
    } finally {
      frame.remove();
    }
  }

  // HTML을 SVG 그림(Image)으로 만듭니다. 쪽마다 이 그림의 일부를 잘라 그립니다(아주 큰 캔버스를 만들지 않으려고).
  async function htmlImage(html, kind, widthPx, heightPx) {
    const holder = document.createElement('div');
    holder.innerHTML = stageHTML(html, kind, widthPx);
    const markup = new XMLSerializer().serializeToString(holder.firstElementChild);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${widthPx}" height="${heightPx}"><foreignObject x="0" y="0" width="100%" height="100%"><div xmlns="http://www.w3.org/1999/xhtml" style="width:${widthPx}px;height:${heightPx}px;background:#fff"><style>${appCSS()}</style>${markup}</div></foreignObject></svg>`;
    const image = new Image();
    const loaded = new Promise((resolve, reject) => { image.onload = resolve; image.onerror = () => reject(new Error('쪽을 그림으로 바꾸지 못했어요.')); });
    image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await loaded;
    return image;
  }

  // 그림의 (0, top)부터 폭 widthPx × 높이 heightPx(CSS px)를 scale배 캔버스에 그립니다.
  async function paint(image, top, widthPx, heightPx, scale) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(widthPx * scale);
    canvas.height = Math.max(1, Math.round(heightPx * scale));
    const context = canvas.getContext('2d');
    const draw = () => {
      context.fillStyle = '#fff';
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, top, widthPx, heightPx, 0, 0, canvas.width, canvas.height);
    };
    draw();
    // Safari는 SVG 안의 그림을 처음 그릴 때 빠뜨리는 일이 있어 한 번 더 그립니다.
    await wait(40);
    draw();
    return canvas;
  }

  function canvasToJPEG(canvas, quality = 0.9) {
    return new Promise((resolve, reject) => {
      try {
        canvas.toBlob(async (blob) => {
          if (!blob) return reject(new Error('그림을 저장하지 못했어요.'));
          resolve(new Uint8Array(await blob.arrayBuffer()));
        }, 'image/jpeg', quality);
      } catch {
        reject(new Error('이 브라우저는 PDF 만들기를 막고 있어요. Chrome이나 Safari에서 열어 주세요.'));
      }
    });
  }

  // 쪽 끝 근처에서 빈 줄(흰 줄)을 찾아, 글줄이 반으로 잘리지 않는 곳에서 쪽을 나눕니다. 못 찾으면 쪽 끝에서 나눕니다.
  function blankRowFromBottom(canvas, minRow) {
    const context = canvas.getContext('2d');
    const band = context.getImageData(0, minRow, canvas.width, canvas.height - minRow).data;
    const rows = canvas.height - minRow;
    for (let row = rows - 1; row >= 0; row -= 1) {
      let blank = true;
      for (let x = 0; x < canvas.width; x += 2) {
        const i = (row * canvas.width + x) * 4;
        if (band[i] < 240 || band[i + 1] < 240 || band[i + 2] < 240) { blank = false; break; }
      }
      if (blank) return minRow + row;
    }
    return canvas.height;
  }

  // JPEG 그림을 쪽마다 한 장씩 넣은 PDF(1.4)를 만듭니다. pages: [{ jpeg, pixelWidth, pixelHeight, x, y, width, height }] (mm)
  function buildPDF(pages) {
    const encoder = new TextEncoder();
    const chunks = [];
    const offsets = [];
    let length = 0;
    const push = (data) => {
      const bytes = typeof data === 'string' ? encoder.encode(data) : data;
      chunks.push(bytes);
      length += bytes.length;
    };
    const object = (id, body, stream) => {
      offsets[id] = length;
      push(`${id} 0 obj\n${body}\n`);
      if (stream) {
        push('stream\n');
        push(stream);
        push('\nendstream\n');
      }
      push('endobj\n');
    };
    push('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
    const pageIds = pages.map((_, index) => 3 + index * 3);
    object(1, '<< /Type /Catalog /Pages 2 0 R >>');
    object(2, `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`);
    pages.forEach((page, index) => {
      const pageId = pageIds[index];
      const contentId = pageId + 1;
      const imageId = pageId + 2;
      const w = (page.width * PT).toFixed(2);
      const h = (page.height * PT).toFixed(2);
      const x = (page.x * PT).toFixed(2);
      const y = ((A4.height - page.y - page.height) * PT).toFixed(2);
      const content = encoder.encode(`q ${w} 0 0 ${h} ${x} ${y} cm /Im0 Do Q`);
      object(pageId, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${(A4.width * PT).toFixed(2)} ${(A4.height * PT).toFixed(2)}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`);
      object(contentId, `<< /Length ${content.length} >>`, content);
      object(imageId, `<< /Type /XObject /Subtype /Image /Width ${page.pixelWidth} /Height ${page.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>`, page.jpeg);
    });
    const xref = length;
    const count = 3 + pages.length * 3;
    let table = `xref\n0 ${count}\n0000000000 65535 f \n`;
    for (let id = 1; id < count; id += 1) table += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
    push(table);
    push(`trailer\n<< /Size ${count} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(chunks, { type: 'application/pdf' });
  }

  // kind: 'fixed'(연습지·도전지처럼 쪽이 정해진 A4) 또는 'report'(길게 이어지는 보고서)
  async function make({ kind, html, onProgress = () => {} }) {
    const scale = 2;
    const pages = [];
    if (kind === 'report') {
      const widthMm = A4.width - REPORT_MARGIN.left - REPORT_MARGIN.right;
      const widthPx = Math.round(widthMm * MM);
      const pagePx = Math.floor((A4.height - REPORT_MARGIN.top - REPORT_MARGIN.bottom) * MM);
      onProgress('보고서를 그리고 있어요…');
      const total = await measure(html, kind, widthPx);
      const image = await htmlImage(html, kind, widthPx, total);
      for (let top = 0; top < total - 2;) {
        onProgress(`PDF ${pages.length + 1}쪽을 만들고 있어요…`);
        const height = Math.min(pagePx, total - top);
        let canvas = await paint(image, top, widthPx, height, scale);
        let used = height;
        if (top + height < total) {
          const cut = blankRowFromBottom(canvas, Math.round(canvas.height * 0.7));
          used = Math.max(1, Math.floor(cut / scale));
          if (used < height) canvas = await paint(image, top, widthPx, used, scale);
        }
        pages.push({ jpeg: await canvasToJPEG(canvas), pixelWidth: canvas.width, pixelHeight: canvas.height, x: REPORT_MARGIN.left, y: REPORT_MARGIN.top, width: widthMm, height: canvas.height / scale / MM });
        top += used;
        if (pages.length > 60) break; // 너무 길면 멈춥니다.
      }
    } else {
      const holder = document.createElement('div');
      holder.innerHTML = html;
      const list = [...holder.children].filter((node) => node.classList.contains('print-page'));
      const widthPx = Math.round(A4.width * MM);
      const heightPx = Math.round(A4.height * MM);
      for (const [index, page] of list.entries()) {
        onProgress(`PDF ${index + 1}/${list.length}쪽을 만들고 있어요…`);
        const image = await htmlImage(page.outerHTML, kind, widthPx, heightPx);
        const canvas = await paint(image, 0, widthPx, heightPx, scale);
        pages.push({ jpeg: await canvasToJPEG(canvas), pixelWidth: canvas.width, pixelHeight: canvas.height, x: 0, y: 0, width: A4.width, height: A4.height });
      }
    }
    if (!pages.length) throw new Error('PDF에 넣을 쪽이 없어요.');
    return buildPDF(pages);
  }

  window.PdfExport = { make, REPORT_MARGIN };
})();
