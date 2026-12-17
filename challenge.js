// 또박또박 — 바른 글씨 도전
// 도전지(A4)를 인쇄해 쓰고 스캔·사진을 올리거나, 화면 칸에 바로 써서 100점 만점으로 채점합니다. 90점 이상이면 도전 성공.
// 점수는 연습을 돕는 참고 점수입니다(공식 평가 아님).
// 기준: 읽힘 40 · 칸 안에 쓰기 20 · 크기와 가운데 맞춤 20 · 고른 크기 10 · 띄어쓰기와 빠짐없이 쓰기 10.
// (2.42) 읽힘은 '얼마나 또렷하게 읽혔나'로 매기고, 본보기와 다르게 읽힌 글자는 점수 대신 말로 알려 줍니다(scoreChallenge의 contentAsFeedback).
// app.js(일반 스크립트)의 함수(recognizeImageWithProvider, characterErrorRate, showToast, escapeHTML, allowPointer 등)를 함께 씁니다.
(() => {
  'use strict';

  // ---------- 도전지 좌표(mm). styles.css의 .challenge-sheet 인쇄 규칙과 스캔 채점이 이 값을 함께 씁니다. ----------
  const SHEET = {
    markerSize: 8,
    // 네 모서리 검은 네모의 중심
    markers: { tl: [16, 66], tr: [194, 66], br: [194, 281], bl: [16, 281] },
    gridX: 27, // 첫 칸 왼쪽
    gridY: 74, // 첫 줄 본보기 위쪽
    cols: 12,
    cell: 13,
    modelH: 7, // 칸 위 본보기 글자 줄 높이
    rowPitch: 24, // 본보기 7 + 칸 13 + 간격 4
    maxRows: 8
  };
  const PX_PER_MM = 6; // 채점용 이미지 해상도
  const PASS_SCORE = 90;
  const MIN_INK = 40; // 이 픽셀 수(약 1.1mm²)보다 적으면 빈칸으로 봅니다.
  const LIMITS = { minSize: 0.45, maxSize: 1.05, maxOffset: 0.14, maxOverflow: 0.05 }; // 칸 연습과 같은 기준
  const WEIGHTS = { read: 40, inside: 20, shape: 20, even: 10, spacing: 10 };
  const RECORD_KEY = 'ttoBakChallenges';
  const SELECT_KEY = 'ttoBakChallengeSelected';
  const CUSTOM_KEY = 'ttoBakChallengeCustom';

  const CHALLENGES = [
    { id: 'lv1', level: 1, title: '낱말', desc: '두 글자 낱말 네 개', lines: ['바다 하늘', '나무 구름'] },
    { id: 'lv2', level: 2, title: '짧은 문장', desc: '받침이 적은 문장', lines: ['봄이 오면', '꽃이 핍니다.'] },
    { id: 'lv3', level: 3, title: '받침 글자', desc: '받침이 많은 문장', lines: ['햇살이 밝게', '빛나는 아침'] },
    { id: 'lv4', level: 4, title: '겹받침', desc: '어려운 겹받침 글자', lines: ['닭이 울고', '흙을 밟았다.'] },
    { id: 'lv5', level: 5, title: '긴 문장', desc: '세 줄 문장', lines: ['친구와 함께', '책을 읽으며', '웃었습니다.'] },
    { id: 'lv6', level: 6, title: '시 한 편', desc: '김소월 「엄마야 누나야」', lines: ['엄마야 누나야', '강변 살자', '뜰에는 반짝이는', '금모래 빛', '뒷문 밖에는', '갈잎의 노래', '엄마야 누나야', '강변 살자'] }
  ];

  // ---------- 칸 나누기 ----------
  function cellType(character) {
    if (character === ' ') return 'space';
    if (/[가-힣]/.test(character)) return 'hangul';
    if (/[0-9A-Za-z]/.test(character)) return 'other';
    return 'mark'; // 문장 부호: 써도 되고 안 써도 돼요.
  }
  // 원고지처럼 한 글자에 한 칸, 띄어 쓰는 곳은 한 칸을 비웁니다. 줄 첫머리에는 빈칸을 두지 않습니다.
  function wrapRows(lines, cols) {
    const rows = [];
    // 새 낱말로 시작하는 줄(첫 줄 빼고)은 앞 줄과 띄어 읽습니다(2.42, 읽힌 글을 칸에서 다시 맞출 때 씀).
    const push = (characters, wordStart) => {
      const row = characters.slice();
      row.spaceBefore = wordStart && rows.length > 0;
      rows.push(row);
    };
    lines.forEach((line) => {
      const words = String(line).replace(/\s+/g, ' ').trim().split(' ').filter(Boolean).map((word) => Array.from(word));
      let current = [];
      let currentStart = true;
      words.forEach((word) => {
        if (current.length && current.length + 1 + word.length <= cols) {
          current.push(' ', ...word);
          return;
        }
        if (current.length) push(current, currentStart);
        let rest = word;
        let start = true;
        while (rest.length > cols) {
          push(rest.slice(0, cols), start);
          start = false;
          rest = rest.slice(cols);
        }
        current = rest;
        currentStart = start;
      });
      if (current.length) push(current, currentStart);
    });
    return rows.map(toCells);
  }
  function toCells(characters) {
    const cells = characters.map((character) => ({ ch: character, type: cellType(character) }));
    if (characters.spaceBefore && cells.length) cells[0].spaceBefore = true;
    return cells;
  }

  // (2026-12-14, 2.40) 도전지: 줄마다 끊어 쓰면 칸이 반 넘게 비어 쓰는 양이 적었습니다(2단계는 24칸 중 12칸만 씀).
  // 원고지처럼 줄 끝까지 이어 쓰고(줄 첫머리에 오는 띄어쓰기 칸은 뺍니다), 8줄 안에 들어가는 만큼 문장을 통째로 되풀이합니다.
  // 한 번도 다 들어가지 않는 긴 글은 들어가는 데까지만 씁니다. 화면에 쓰는 판(board)은 예전처럼 한 번만 씁니다.
  function flowRows(characters, cols) {
    const rows = [];
    let current = [];
    let droppedSpace = false;
    characters.forEach((character) => {
      if (character === ' ' && !current.length) {
        droppedSpace = rows.length > 0; // 줄 첫머리에서 뺀 띄어쓰기 칸: 읽을 때는 앞 줄과 띄웁니다(2.42).
        return;
      }
      if (!current.length && droppedSpace) current.spaceBefore = true;
      droppedSpace = false;
      current.push(character);
      if (current.length === cols) {
        rows.push(current);
        current = [];
      }
    });
    if (current.length) rows.push(current);
    while (rows.length && rows[rows.length - 1].every((character) => character === ' ')) rows.pop();
    return rows;
  }
  function sheetRows(challenge) {
    const once = Array.from(challenge.lines.map((line) => String(line).replace(/\s+/g, ' ').trim()).filter(Boolean).join(' '));
    let repeat = 1;
    let best = flowRows(once, SHEET.cols);
    for (let count = 2; count <= 20; count += 1) {
      const rows = flowRows(Array.from({ length: count }, () => once.join('')).join(' ').split(''), SHEET.cols);
      if (rows.length > SHEET.maxRows) break;
      best = rows;
      repeat = count;
    }
    return {
      repeat,
      rows: best.slice(0, SHEET.maxRows).map(toCells)
    };
  }

  // 채점 이미지(mm 기준) 안에서 칸의 위치
  function makeLayout(rows, cols, gridX, firstCellTop, width, height) {
    return {
      rows,
      cols,
      cell: SHEET.cell,
      gridX,
      cellTop: (row) => firstCellTop + row * SHEET.rowPitch,
      width,
      height
    };
  }
  // 스캔: 도전지에서 칸 둘레만 펴서 채점합니다(위 3mm, 좌우 6mm 여유).
  const SCAN_REGION_X0 = SHEET.gridX - 6;
  const SCAN_REGION_Y0 = SHEET.gridY - 3;
  function sheetLayout(rows) {
    const width = SHEET.cols * SHEET.cell + 12;
    const height = 3 + rows.length * SHEET.rowPitch;
    // (2026-12-14, 2.42) 칸 위에 인쇄된 연한 본보기 글자·∨ 표시 띠(높이 modelH)를 analyzeCells가 글씨에서 뺍니다.
    return { ...makeLayout(rows, SHEET.cols, 6, 3 + SHEET.modelH, width, height), modelAbove: SHEET.modelH };
  }
  // 화면에 쓰기: 여백 4mm
  function boardLayout(rows, cols) {
    return makeLayout(rows, cols, 4, 4 + SHEET.modelH, cols * SHEET.cell + 8, 4 + rows.length * SHEET.rowPitch);
  }

  // ---------- 잉크 찾기 ----------
  function grayAndChroma(imageData) {
    const { width, height, data } = imageData;
    const count = width * height;
    const gray = new Uint8Array(count);
    const chroma = new Uint8Array(count);
    for (let index = 0, offset = 0; index < count; index += 1, offset += 4) {
      const red = data[offset];
      const green = data[offset + 1];
      const blue = data[offset + 2];
      gray[index] = (red * 299 + green * 587 + blue * 114) / 1000;
      chroma[index] = Math.max(red, green, blue) - Math.min(red, green, blue);
    }
    return { gray, chroma };
  }

  // 사진은 그림자 때문에 밝기가 고르지 않아, 10mm 구역마다 종이 밝기를 따로 재서 그보다 충분히 어두운 곳만 글씨로 봅니다.
  // 연한 초록 칸선·본보기 글자는 종이보다 조금만 어두워 글씨로 잡히지 않습니다.
  function inkMask(imageData, adaptive = true) {
    const { width, height } = imageData;
    const { gray, chroma } = grayAndChroma(imageData);
    const mask = new Uint8Array(width * height);
    if (!adaptive) {
      for (let index = 0; index < mask.length; index += 1) mask[index] = gray[index] < 160 ? 1 : 0;
      return mask;
    }
    const block = 10 * PX_PER_MM;
    const blocksX = Math.ceil(width / block);
    const blocksY = Math.ceil(height / block);
    const background = new Float32Array(blocksX * blocksY);
    const histogram = new Uint32Array(256);
    for (let by = 0; by < blocksY; by += 1) {
      for (let bx = 0; bx < blocksX; bx += 1) {
        histogram.fill(0);
        let count = 0;
        for (let y = by * block; y < Math.min(height, (by + 1) * block); y += 2) {
          for (let x = bx * block; x < Math.min(width, (bx + 1) * block); x += 2) {
            histogram[gray[y * width + x]] += 1;
            count += 1;
          }
        }
        let accumulated = 0;
        let level = 255;
        for (let value = 0; value < 256; value += 1) {
          accumulated += histogram[value];
          if (accumulated >= count * 0.8) { level = value; break; }
        }
        background[by * blocksX + bx] = level;
      }
    }
    const closed = closeGray(gray, width, height, Math.round(3 * PX_PER_MM));
    for (let y = 0; y < height; y += 1) {
      const fy = Math.min(blocksY - 1, Math.max(0, (y + 0.5) / block - 0.5));
      const y0 = Math.floor(fy);
      const y1 = Math.min(blocksY - 1, y0 + 1);
      const ty = fy - y0;
      for (let x = 0; x < width; x += 1) {
        const fx = Math.min(blocksX - 1, Math.max(0, (x + 0.5) / block - 0.5));
        const x0 = Math.floor(fx);
        const x1 = Math.min(blocksX - 1, x0 + 1);
        const tx = fx - x0;
        const top = background[y0 * blocksX + x0] * (1 - tx) + background[y0 * blocksX + x1] * tx;
        const bottom = background[y1 * blocksX + x0] * (1 - tx) + background[y1 * blocksX + x1] * tx;
        const index = y * width + x;
        // 경계가 또렷한 그림자(폰·손 그림자)는 10mm 조각 안에서 밝은 쪽 값이 종이 밝기로 잡혀 그늘진 쪽이 '글씨'가 되었습니다.
        // 3mm 닫기(closing) 배경은 연필 획은 지우고 그림자 경계는 남기므로 둘 중 어두운 값을 종이 밝기로 씁니다(2026-12-14, 2.37).
        const paper = Math.min(top * (1 - ty) + bottom * ty, closed[index]);
        const limit = paper - Math.max(40, paper * 0.27);
        // 형광펜처럼 밝고 색이 진한 자국은 뺍니다(파란·빨간 볼펜 글씨는 어두워서 남습니다).
        mask[index] = gray[index] < limit && !(chroma[index] >= 40 && gray[index] >= 105) ? 1 : 0;
      }
    }
    return mask;
  }

  // 회색조 닫기(closing): 가로·세로로 size 폭의 최댓값을 구한 뒤 같은 폭의 최솟값을 구합니다.
  // size보다 가는 어두운 획은 종이색으로 메워지고, 그보다 넓은 그림자는 경계까지 그대로 남습니다.
  function slidingExtreme(source, width, height, size, horizontal, useMax) {
    const output = new Uint8Array(source.length);
    const half = Math.floor(size / 2);
    const lineCount = horizontal ? height : width;
    const length = horizontal ? width : height;
    const line = new Uint8Array(length);
    const deque = new Int32Array(length);
    for (let l = 0; l < lineCount; l += 1) {
      for (let i = 0; i < length; i += 1) line[i] = source[horizontal ? l * width + i : i * width + l];
      let head = 0;
      let tail = 0;
      let next = 0;
      for (let i = 0; i < length; i += 1) {
        const end = Math.min(length - 1, i + half);
        while (next <= end) {
          while (tail > head && (useMax ? line[deque[tail - 1]] <= line[next] : line[deque[tail - 1]] >= line[next])) tail -= 1;
          deque[tail] = next;
          tail += 1;
          next += 1;
        }
        while (deque[head] < i - half) head += 1;
        output[horizontal ? l * width + i : i * width + l] = line[deque[head]];
      }
    }
    return output;
  }
  function closeGray(gray, width, height, size) {
    const dilated = slidingExtreme(slidingExtreme(gray, width, height, size, true, true), width, height, size, false, true);
    return slidingExtreme(slidingExtreme(dilated, width, height, size, true, false), width, height, size, false, false);
  }

  // 이어진 잉크 덩어리(8방향) 찾기
  function findComponents(mask, width, height) {
    const count = width * height;
    const labels = new Int32Array(count);
    const stack = new Int32Array(count);
    const order = new Int32Array(count);
    const components = [];
    let orderLength = 0;
    for (let start = 0; start < count; start += 1) {
      if (!mask[start] || labels[start]) continue;
      const id = components.length + 1;
      let pointer = 0;
      stack[pointer++] = start;
      labels[start] = id;
      const first = orderLength;
      let minX = width; let minY = height; let maxX = 0; let maxY = 0; let sumX = 0; let sumY = 0;
      while (pointer) {
        const index = stack[--pointer];
        order[orderLength++] = index;
        const x = index % width;
        const y = (index - x) / width;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        sumX += x;
        sumY += y;
        for (let dy = -1; dy <= 1; dy += 1) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -1; dx <= 1; dx += 1) {
            const nx = x + dx;
            if (nx < 0 || nx >= width || (!dx && !dy)) continue;
            const next = ny * width + nx;
            if (mask[next] && !labels[next]) {
              labels[next] = id;
              stack[pointer++] = next;
            }
          }
        }
      }
      const area = orderLength - first;
      components.push({ id, start: first, end: orderLength, area, minX, minY, maxX, maxY, cx: sumX / area, cy: sumY / area });
    }
    return { components, order };
  }

  // 잉크 덩어리를 가장 가까운 칸에 나눠 담고, 칸마다 크기·가운데·칸 밖 비율을 잽니다.
  function analyzeCells(mask, width, height, layout) {
    const scale = PX_PER_MM;
    const { components, order } = findComponents(mask, width, height);
    const cellPx = layout.cell * scale;
    const cells = layout.rows.map((row, rowIndex) => Array.from({ length: layout.cols }, (_, column) => ({
      r: rowIndex,
      c: column,
      ch: row[column]?.ch || '',
      type: row[column]?.type || 'none',
      spaceBefore: Boolean(row[column]?.spaceBefore),
      comps: [],
      ink: 0,
      inside: 0
    })));
    let strayInk = 0;
    const lineTolerance = 0.8 * scale;
    const horizontalLines = layout.rows.flatMap((_, row) => [layout.cellTop(row) * scale, layout.cellTop(row) * scale + cellPx]);
    // (2026-12-14, 2.39) 연습지 사각 칸의 가운데 점선 십자(layout.centerGuides)도 선으로 봅니다.
    // 그늘진 사진에서는 점선 조각이 글씨로 잡혀 글씨 읽기가 '오면-끌아'처럼 흐트러졌습니다.
    if (layout.centerGuides) layout.rows.forEach((_, row) => horizontalLines.push((layout.cellTop(row) + layout.cell / 2) * scale));
    const step = layout.centerGuides ? 0.5 : 1;
    const onGridLine = (x, y) => {
      const column = Math.round((x / scale - layout.gridX) / (layout.cell * step)) * step;
      if (column >= 0 && column <= layout.cols && Math.abs(x - (layout.gridX + column * layout.cell) * scale) <= lineTolerance) return true;
      return horizontalLines.some((lineY) => Math.abs(y - lineY) <= lineTolerance);
    };
    const gridLineShare = (component) => {
      let on = 0;
      for (let k = component.start; k < component.end; k += 1) {
        const index = order[k];
        const x = index % width;
        if (onGridLine(x, (index - x) / width)) on += 1;
      }
      return on / Math.max(1, component.area);
    };
    components.forEach((component) => {
      if (component.area < 12) return; // 먼지
      if (component.maxX - component.minX > cellPx * 2.2 || component.maxY - component.minY > cellPx * 2.2) return; // 긴 줄·얼룩
      // 인쇄된 칸 선 조각: 두께 2px(0.3mm) 이하로 곧고 긴 덩어리는 글씨가 아닙니다.
      // (2026-12-14, 2.37) 따라 쓰기 연습지는 칸 선이 두 줄 묶음마다 끊겨 짧은 조각이 생기고, 빈 줄이 쓴 줄로 잡혔습니다.
      const boxWidth = component.maxX - component.minX + 1;
      const boxHeight = component.maxY - component.minY + 1;
      if (Math.min(boxWidth, boxHeight) <= 2 && Math.max(boxWidth, boxHeight) >= cellPx * 0.3 && component.area >= boxWidth * boxHeight * 0.6) return;
      // 사진·PDF에서는 선이 짧게 끊기거나 칸 모서리에서 ㄱ·ㅏ·+자 그물 조각이 됩니다.
      // 가늘거나 속이 성긴 덩어리 중 점의 85% 이상이 칸 선 위(0.8mm 안)에 있으면 인쇄된 선으로 보고 뺍니다.
      if ((component.area <= 2.2 * Math.max(boxWidth, boxHeight) || component.area < boxWidth * boxHeight * 0.25) && gridLineShare(component) >= 0.85) return;
      const x = component.cx / scale;
      const y = component.cy / scale;
      // (2026-12-14, 2.42) 도전지 본보기 띠: 칸 윗선보다 위(0.8mm 여유)에만 있는 덩어리는 인쇄된 본보기 글자나 ∨ 표시입니다.
      // 실제 휴대폰 사진에서는 연한 본보기도 잉크로 잡혀, 칸마다 본보기와 학생 글씨가 한 글자로 묶였습니다.
      // 그래서 모든 글자가 '칸 밖·가운데에서 벗어남'이 되고, 글씨 읽기에 본보기 줄이 섞여 순서가 뒤엉켰습니다(6단계 시 사진 14점).
      if (layout.modelAbove) {
        const bottom = (component.maxY + 1) / scale;
        const minY = component.minY / scale;
        if (layout.rows.some((_, row) => bottom <= layout.cellTop(row) + 0.8 && minY >= layout.cellTop(row) - layout.modelAbove - 1.5)) return;
      }
      let rowIndex = -1;
      // 줄 사이가 붙은 칸(연습지 사각 칸)은 layout.rowAt으로 가장 가까운 줄을 고릅니다(2.37).
      if (layout.rowAt) rowIndex = layout.rowAt(y);
      else for (let row = 0; row < layout.rows.length; row += 1) {
        const top = layout.cellTop(row);
        if (y >= top - 0.3 * layout.cell && y <= top + 1.3 * layout.cell) { rowIndex = row; break; }
      }
      const left = layout.gridX;
      const right = layout.gridX + layout.cols * layout.cell;
      if (rowIndex < 0 || x < left - 0.3 * layout.cell || x > right + 0.3 * layout.cell) {
        strayInk += component.area;
        return;
      }
      const column = Math.max(0, Math.min(layout.cols - 1, Math.floor((x - left) / layout.cell)));
      cells[rowIndex][column].comps.push(component);
    });
    cells.flat().forEach((cell) => {
      const left = (layout.gridX + cell.c * layout.cell) * scale;
      const top = layout.cellTop(cell.r) * scale;
      const right = left + cellPx;
      const bottom = top + cellPx;
      const total = cell.comps.reduce((sum, component) => sum + component.area, 0);
      let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity; let inside = 0;
      cell.comps.forEach((component) => {
        for (let k = component.start; k < component.end; k += 1) {
          const index = order[k];
          const x = index % width;
          const y = (index - x) / width;
          if (x >= left && x < right && y >= top && y < bottom) inside += 1;
        }
        if (component.area < total * 0.02) return; // 작은 점은 크기 계산에서 뺍니다.
        minX = Math.min(minX, component.minX);
        minY = Math.min(minY, component.minY);
        maxX = Math.max(maxX, component.maxX + 1);
        maxY = Math.max(maxY, component.maxY + 1);
      });
      cell.ink = total;
      cell.inside = inside;
      if (total >= MIN_INK && Number.isFinite(minX)) {
        cell.box = { minX, minY, maxX, maxY };
        cell.size = Math.max(maxX - minX, maxY - minY) / cellPx;
        cell.dx = ((minX + maxX) / 2 - (left + cellPx / 2)) / cellPx;
        cell.dy = ((minY + maxY) / 2 - (top + cellPx / 2)) / cellPx;
        cell.overflow = Math.max(0, left - minX, maxX - right, top - minY, maxY - bottom) / cellPx;
      }
    });
    return { cells, order, strayInk };
  }

  // 채점한 칸의 잉크만 줄별로 모아 OCR에 넘길 깨끗한 이미지를 만듭니다(칸선·본보기·먼지 제외).
  // (2026-12-14, 2.42) 칸 자리 그대로 두면 글자 사이가 칸 너비만큼 떨어져 글씨 읽기 엔진이 글자를 통째로 놓쳤습니다(6단계 시 사진).
  // 연습지 검사(worksheet-scan.js readSquareRows)처럼 한 줄의 글자를 바짝 붙이고(빈칸 자리만 0.55칸 띄움),
  // 읽힌 낱말의 x 자리로 글자를 칸에 다시 짝짓습니다(readCells). 칸마다 무엇으로 읽혔는지 알아야 '다르게 읽힌 글자'를 말로 알려 줄 수 있습니다.
  function buildOcrCanvas(width, analysis, layout) {
    const scale = PX_PER_MM;
    const cellPx = layout.cell * scale;
    const pad = Math.round(0.3 * cellPx);
    const lineHeight = Math.round(1.6 * cellPx);
    const gap = Math.round(0.9 * cellPx);
    const near = Math.round(0.12 * cellPx);
    const far = Math.round(0.55 * cellPx);
    const lines = [];
    analysis.cells.forEach((rowCells, rowIndex) => {
      // (2026-12-14, 2.37) 본보기가 없는 칸(목표 뒤에 더 쓴 글자)은 읽지 않습니다. '더 쓴 칸'으로만 알려 줍니다.
      const letters = rowCells.filter((cell) => cell.type !== 'none' && cell.ink >= MIN_INK && cell.box);
      if (!letters.length) return;
      let cursor = pad;
      const slots = letters.map((cell, index) => {
        if (index) cursor += cell.c > letters[index - 1].c + 1 ? far : near;
        const slot = { cell, x0: cursor, x1: cursor + (cell.box.maxX - cell.box.minX), shift: cursor - cell.box.minX };
        cursor = slot.x1;
        return slot;
      });
      lines.push({ rowIndex, slots, right: cursor });
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(4 * pad, ...lines.map((line) => line.right + pad * 2));
    canvas.height = Math.max(1, lines.length) * (lineHeight + gap) + pad * 2;
    const context = canvas.getContext('2d');
    const image = context.createImageData(canvas.width, canvas.height);
    image.data.fill(255);
    lines.forEach((line, lineIndex) => {
      const sourceTop = Math.round(layout.cellTop(line.rowIndex) * scale);
      const targetTop = pad + lineIndex * (lineHeight + gap) + Math.round(0.3 * cellPx);
      line.slots.forEach((slot) => slot.cell.comps.forEach((component) => {
        for (let k = component.start; k < component.end; k += 1) {
          const index = analysis.order[k];
          const x = index % width;
          const y = (index - x) / width;
          const tx = x + slot.shift;
          const ty = y - sourceTop + targetTop;
          if (tx < 0 || ty < 0 || tx >= canvas.width || ty >= canvas.height) continue;
          const offset = (ty * canvas.width + tx) * 4;
          image.data[offset] = 20;
          image.data[offset + 1] = 20;
          image.data[offset + 2] = 20;
        }
      }));
    });
    context.putImageData(image, 0, 0);
    canvas.reading = { lines, pad, lineHeight, gap, cellPx };
    return canvas;
  }

  // 읽힌 낱말(poly 위치)을 줄·칸에 나눠 cell.read(읽힌 한글)·cell.readConf(확신도)에 적습니다.
  // 위치를 주지 않는 엔진(기기 내 Tesseract 등)이면 false를 돌려주고, 채점은 읽힌 글 전체로 어림합니다.
  function readCells(ocr, canvas) {
    const reading = canvas.reading;
    const placed = (ocr?.words || []).filter((word) => Array.isArray(word.poly) && word.poly.length);
    if (!reading || !placed.length) return false;
    const { lines, pad, lineHeight, gap, cellPx } = reading;
    const yScale = ocr.imageSize?.height ? canvas.height / ocr.imageSize.height : 1;
    const xScale = ocr.imageSize?.width ? canvas.width / ocr.imageSize.width : yScale;
    const fallbackConf = Number.isFinite(ocr.confidence) ? ocr.confidence : 0.7;
    const words = lines.map(() => []);
    placed.forEach((word) => {
      const xs = word.poly.map((point) => point[0]);
      const ys = word.poly.map((point) => point[1]);
      const cy = ((Math.min(...ys) + Math.max(...ys)) / 2) * yScale;
      const line = Math.max(0, Math.min(lines.length - 1, Math.floor((cy - pad) / (lineHeight + gap))));
      words[line]?.push({ text: word.text, conf: Number.isFinite(word.confidence) ? word.confidence : fallbackConf, x0: Math.min(...xs) * xScale, x1: Math.max(...xs) * xScale });
    });
    const centerOf = (slot) => (slot.x0 + slot.x1) / 2;
    lines.forEach((line, index) => {
      line.slots.forEach((slot) => { slot.cell.read = ''; slot.cell.readConf = null; });
      words[index].sort((a, b) => a.x0 - b.x0).forEach((word) => {
        const characters = Array.from(String(word.text || '')).filter((character) => /[가-힣]/.test(character));
        if (!characters.length) return;
        const margin = 0.3 * cellPx;
        const inside = line.slots.filter((slot) => centerOf(slot) >= word.x0 - margin && centerOf(slot) <= word.x1 + margin);
        const candidates = inside.length ? inside : line.slots;
        characters.forEach((character, k) => {
          let slot;
          if (characters.length === inside.length) slot = inside[k];
          else {
            const x = word.x0 + ((k + 0.5) * (word.x1 - word.x0)) / characters.length;
            slot = candidates.reduce((best, item) => (Math.abs(centerOf(item) - x) < Math.abs(centerOf(best) - x) ? item : best));
          }
          slot.cell.read += character;
          slot.cell.readConf = slot.cell.readConf === null ? word.conf : Math.min(slot.cell.readConf, word.conf);
        });
      });
    });
    return true;
  }

  // 칸 순서대로 글을 이어 붙입니다. 줄 첫머리에서 뺀 띄어쓰기는 다시 넣어, 줄이 바뀐 곳이 띄어쓰기 잘못으로 보이지 않게 합니다.
  function cellsText(cells, pick) {
    let text = '';
    cells.forEach((row) => row.forEach((cell, index) => {
      if (cell.type === 'none') return;
      if (index === 0 && cell.spaceBefore && text && !text.endsWith(' ')) text += ' ';
      text += pick(cell);
    }));
    return text.replace(/\s+/g, ' ').trim();
  }
  // 읽힌 글: 글자 칸은 읽힌 글자(비었거나 못 읽으면 없음), ∨ 칸은 비었으면 띄어쓰기, 무언가 썼으면 읽힌 글자.
  const readTextOf = (cells) => cellsText(cells, (cell) => (cell.type === 'space' ? (cell.read || ' ') : cell.type === 'mark' ? '' : (cell.read || '')));
  const targetTextOfCells = (cells) => cellsText(cells, (cell) => cell.ch);

  const clamp01 = (value) => Math.max(0, Math.min(1, value));
  // (2026-12-14, 2.42) 쓴 글자를 평균 85% 넘게 또렷하게 읽으면 읽힘 점수를 다 줍니다.
  const READ_FULL = 0.85;

  // options.contentAsFeedback (2.42, 도전 채점): 읽힘 점수는 '글씨가 얼마나 또렷하게 읽혔나'로 매기고,
  // 본보기와 다르게 읽힌 글자는 점수를 깎지 않고 말로 알려 줍니다. 칸 안·모양·고르기·띄어쓰기 점수도 문장 일치로 줄이지 않습니다.
  // 옵션이 없으면 예전처럼(연습지 검사의 따라 쓰기 줄) 읽힘 = 1 − 글자 오류율이고, 모양 점수를 문장 일치로 묶습니다.
  function scoreChallenge(analysis, ocrText, targetText, options = {}) {
    const all = analysis.cells.flat();
    const hangul = all.filter((cell) => cell.type === 'hangul');
    const written = hangul.filter((cell) => cell.ink >= MIN_INK && cell.box);
    const inked = all.filter((cell) => cell.ink >= MIN_INK);
    if (!inked.length) return { empty: true, total: 0, parts: null };
    const cer = characterErrorRate(targetText, ocrText);
    const contentAsFeedback = Boolean(options.contentAsFeedback);
    const perCell = contentAsFeedback && written.some((cell) => typeof cell.read === 'string');
    const inkTotal = inked.reduce((sum, cell) => sum + cell.ink, 0);
    const insideTotal = inked.reduce((sum, cell) => sum + cell.inside, 0);
    const insideRatio = inkTotal ? insideTotal / inkTotal : 0;
    const inside = WEIGHTS.inside * clamp01((insideRatio - 0.75) / 0.22);
    const centered = written.filter((cell) => Math.abs(cell.dx) <= LIMITS.maxOffset && Math.abs(cell.dy) <= LIMITS.maxOffset);
    const sized = written.filter((cell) => cell.size >= LIMITS.minSize && cell.size <= LIMITS.maxSize);
    const shape = hangul.length ? (WEIGHTS.shape / 2) * (centered.length / hangul.length) + (WEIGHTS.shape / 2) * (sized.length / hangul.length) : WEIGHTS.shape;
    let variation = null;
    if (written.length >= 2) {
      const mean = written.reduce((sum, cell) => sum + cell.size, 0) / written.length;
      const deviation = Math.sqrt(written.reduce((sum, cell) => sum + (cell.size - mean) ** 2, 0) / written.length);
      variation = mean ? deviation / mean : 0;
    }
    const even = variation === null ? (written.length ? WEIGHTS.even : 0) : WEIGHTS.even * clamp01((0.4 - variation) / 0.28);
    let needed = 0;
    let matched = 0;
    const missing = [];
    const filledSpaces = [];
    const extra = [];
    all.forEach((cell) => {
      const hasInk = cell.ink >= MIN_INK;
      if (cell.type === 'hangul' || cell.type === 'other') {
        needed += 1;
        if (hasInk) matched += 1; else missing.push(cell);
      } else if (cell.type === 'space') {
        needed += 1;
        if (!hasInk) matched += 1; else filledSpaces.push(cell);
      } else if (cell.type === 'none' && hasInk) {
        extra.push(cell); // 더 쓴 칸은 점수에서 빼고 알려만 줍니다.
      }
    });
    const spacing = needed ? WEIGHTS.spacing * (matched / needed) : 0;
    const match = clamp01(1 - (cer ?? 1));
    const writtenTarget = all.filter((cell) => (cell.type === 'hangul' || cell.type === 'other') && cell.ink >= MIN_INK).map((cell) => cell.ch).join('');
    const writtenCer = writtenTarget ? characterErrorRate(writtenTarget, ocrText) : null;
    let writtenMatch = clamp01(1 - (writtenCer ?? 1));
    let read;
    let matchFactor;
    let misread = [];
    let unreadCells = [];
    if (contentAsFeedback) {
      // (2026-12-14, 2.42) 바르게 쓴 6단계 시 사진이 14점이었습니다. 글씨 읽기 엔진이 연필 글씨를 몇 자 잘못 읽거나 순서를 섞으면
      // 읽힘 40점이 깎이고, 문장 일치 40% 아래라 나머지 60점(띄어쓰기·빠짐없이까지)이 모두 0이 되었습니다.
      // 이제 칸마다: 본보기 글자로 읽혔으면 1, 다른 글자로 읽혔으면 엔진의 확신도(또렷하게 읽혔는가), 못 읽었으면 0.
      // 평균이 READ_FULL(85%) 이상이면 읽힘 40점을 다 줍니다. 다르게 읽힌 글자는 아래 피드백에서 말로 알려 줍니다.
      let legibility;
      if (perCell) {
        misread = written.filter((cell) => cell.read && cell.read !== cell.ch);
        unreadCells = written.filter((cell) => !cell.read);
        const credits = written.map((cell) => (!cell.read ? 0 : cell.read === cell.ch ? 1 : (cell.readConf ?? 0.6)));
        legibility = credits.length ? credits.reduce((sum, value) => sum + value, 0) / credits.length : 0;
        if (written.length) writtenMatch = written.filter((cell) => cell.read === cell.ch).length / written.length;
      } else {
        // 위치를 주지 않는 엔진: 읽힌 한글 수 × 평균 확신도와 문장 일치 중 큰 값으로 어림합니다.
        const readCount = (String(ocrText || '').match(/[가-힣]/g) || []).length;
        const coverage = written.length ? Math.min(1, readCount / written.length) : 0;
        legibility = Math.max(writtenMatch, coverage * (Number.isFinite(options.confidence) ? options.confidence : 0.7));
      }
      read = WEIGHTS.read * clamp01(legibility / READ_FULL);
      matchFactor = 1;
    } else {
      // (2026-12-14, 2.37) 문장 일치로 점수 묶기(연습지 검사의 따라 쓰기 줄이 씁니다). 일치 90% 이상이면 모양 점수를 다 주고,
      // 40% 이하면 주지 않으며, 그 사이는 비례해 줄입니다.
      read = WEIGHTS.read * match;
      matchFactor = clamp01((writtenMatch - 0.4) / 0.5);
    }
    const parts = { read, inside: inside * matchFactor, shape: shape * matchFactor, even: even * matchFactor, spacing: spacing * matchFactor };
    const total = Math.round(Object.values(parts).reduce((sum, value) => sum + value, 0));
    // 빈칸이 하나라도 있으면 미완성: 점수는 보여 주되 도전 성공은 아닙니다(예전에는 한 칸 비워도 92점으로 성공).
    const incomplete = missing.length > 0;
    const offTarget = Boolean(String(ocrText || '').trim()) && writtenMatch < 0.5;
    const unread = perCell
      ? [...new Set([...unreadCells, ...misread].map((cell) => cell.ch))]
      : findUnrecognizedExpectedCharacters(writtenTarget, String(ocrText || '').replace(/\s/g, ''));
    return {
      empty: false,
      total,
      // (2.42) 점수는 그대로 보여 주되, 쓴 칸의 절반 넘게 다른 글자로 읽히면(다른 문장) 도전 성공 배지는 주지 않습니다.
      passed: total >= PASS_SCORE && !incomplete && !offTarget,
      incomplete,
      contentAsFeedback,
      perCell,
      match,
      matchFactor,
      writtenMatch,
      misread,
      unreadCells,
      allReadRight: perCell ? !misread.length && !unreadCells.length && written.length === hangul.length : cer === 0,
      offTarget,
      unreadable: !String(ocrText || '').trim(),
      parts,
      cer,
      insideRatio,
      variation,
      hangulCount: hangul.length,
      writtenCount: written.length,
      outside: written.filter((cell) => cell.overflow > LIMITS.maxOverflow),
      small: written.filter((cell) => cell.size < LIMITS.minSize),
      offCenter: written.filter((cell) => !(Math.abs(cell.dx) <= LIMITS.maxOffset && Math.abs(cell.dy) <= LIMITS.maxOffset)),
      missing,
      filledSpaces,
      extra,
      writtenCer,
      // 빈칸의 글자는 '알아보기 어려운 글자'가 아니라 '비어 있는 칸'으로 알려 줍니다.
      unread
    };
  }

  // ---------- 스캔·사진에서 도전지 찾기 ----------
  // 네 모서리 검은 네모(8mm)를 찾습니다: 아주 어둡고, 네모나고, 속이 꽉 찬 덩어리.
  // (2026-12-14, 2.37) 먼저 종이 전체 밝기로 찾고, 못 찾으면 둘레 종이 밝기(그림자 보정)로 다시 찾습니다.
  // 예전에는 전체 기준 하나뿐이라 진한 그림자가 진 쪽 종이까지 '검은색'이 되어 모서리 네모가 묻혔습니다.
  function detectMarkers(imageData) {
    const { width, height } = imageData;
    const { gray } = grayAndChroma(imageData);
    return findMarkersInMask(globalDarkMask(gray), width, height) || findMarkersInMask(localDarkMask(gray, width, height), width, height);
  }
  function globalDarkMask(gray) {
    const histogram = new Uint32Array(256);
    gray.forEach((value) => { histogram[value] += 1; });
    let accumulated = 0;
    let paper = 255;
    for (let value = 0; value < 256; value += 1) {
      accumulated += histogram[value];
      if (accumulated >= gray.length * 0.9) { paper = value; break; }
    }
    const threshold = Math.max(40, paper * 0.5);
    const mask = new Uint8Array(gray.length);
    for (let index = 0; index < gray.length; index += 1) mask[index] = gray[index] < threshold ? 1 : 0;
    return mask;
  }
  // 이미지를 긴 변의 1/24 크기 조각으로 나눠 조각마다 종이 밝기(밝은 쪽 85%)를 재고, 그 사이는 부드럽게 이어
  // '둘레 종이의 절반보다 어두운 곳'만 검은색으로 봅니다. 모서리 네모(8mm)는 조각보다 작아 종이 밝기에 섞이지 않습니다.
  function localDarkMask(gray, width, height) {
    const block = Math.max(16, Math.round(Math.max(width, height) / 24));
    const columns = Math.ceil(width / block);
    const rows = Math.ceil(height / block);
    const paper = new Float32Array(columns * rows);
    const histogram = new Uint32Array(256);
    for (let by = 0; by < rows; by += 1) {
      for (let bx = 0; bx < columns; bx += 1) {
        histogram.fill(0);
        let count = 0;
        for (let y = by * block; y < Math.min(height, (by + 1) * block); y += 1) {
          for (let x = bx * block; x < Math.min(width, (bx + 1) * block); x += 1) { histogram[gray[y * width + x]] += 1; count += 1; }
        }
        let accumulated = 0;
        let value = 255;
        for (let level = 0; level < 256; level += 1) {
          accumulated += histogram[level];
          if (accumulated >= count * 0.85) { value = level; break; }
        }
        paper[by * columns + bx] = value;
      }
    }
    const mask = new Uint8Array(gray.length);
    for (let y = 0; y < height; y += 1) {
      const fy = Math.min(rows - 1, Math.max(0, (y + 0.5) / block - 0.5));
      const y0 = Math.floor(fy);
      const y1 = Math.min(rows - 1, y0 + 1);
      const ty = fy - y0;
      for (let x = 0; x < width; x += 1) {
        const fx = Math.min(columns - 1, Math.max(0, (x + 0.5) / block - 0.5));
        const x0 = Math.floor(fx);
        const x1 = Math.min(columns - 1, x0 + 1);
        const tx = fx - x0;
        const top = paper[y0 * columns + x0] * (1 - tx) + paper[y0 * columns + x1] * tx;
        const bottom = paper[y1 * columns + x0] * (1 - tx) + paper[y1 * columns + x1] * tx;
        const local = top * (1 - ty) + bottom * ty;
        mask[y * width + x] = gray[y * width + x] < Math.max(28, local * 0.5) ? 1 : 0;
      }
    }
    return mask;
  }
  function findMarkersInMask(mask, width, height) {
    const { components } = findComponents(mask, width, height);
    const maxSide = Math.max(width, height);
    const candidates = components.filter((component) => {
      const boxWidth = component.maxX - component.minX + 1;
      const boxHeight = component.maxY - component.minY + 1;
      if (boxWidth < maxSide * 0.008 || boxHeight < maxSide * 0.008 || boxWidth > maxSide * 0.09 || boxHeight > maxSide * 0.09) return false;
      const aspect = boxWidth / boxHeight;
      if (aspect < 0.6 || aspect > 1.65) return false;
      if (component.area / (boxWidth * boxHeight) < 0.62) return false;
      // 가운데 부분까지 꽉 차 있어야 합니다(글자·숫자는 속이 비어 있음).
      let core = 0;
      let dark = 0;
      for (let y = Math.round(component.minY + boxHeight * 0.3); y <= component.maxY - boxHeight * 0.3; y += 1) {
        for (let x = Math.round(component.minX + boxWidth * 0.3); x <= component.maxX - boxWidth * 0.3; x += 1) {
          core += 1;
          dark += mask[y * width + x];
        }
      }
      return core > 0 && dark / core >= 0.92;
    }).sort((a, b) => b.area - a.area).slice(0, 12);
    if (candidates.length < 4) return null;
    let best = null;
    const n = candidates.length;
    for (let a = 0; a < n; a += 1) for (let b = a + 1; b < n; b += 1) for (let c = b + 1; c < n; c += 1) for (let d = c + 1; d < n; d += 1) {
      const group = [candidates[a], candidates[b], candidates[c], candidates[d]];
      const areas = group.map((component) => component.area);
      const spread = Math.max(...areas) / Math.min(...areas);
      if (spread > 2.6) continue;
      const points = orderClockwise(group.map((component) => ({ x: component.cx, y: component.cy })));
      const quadArea = polygonArea(points);
      if (quadArea < width * height * 0.08) continue;
      const score = quadArea / (1 + (spread - 1) * 0.5);
      if (!best || score > best.score) best = { score, points };
    }
    return best?.points || null;
  }

  function orderClockwise(points) {
    const cx = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const cy = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));
    // 화면 좌표(아래가 +y)에서 각도 오름차순은 시계 방향입니다. 왼쪽 위(x+y 최소)부터 시작합니다.
    const start = sorted.reduce((bestIndex, point, index) => (point.x + point.y < sorted[bestIndex].x + sorted[bestIndex].y ? index : bestIndex), 0);
    return [...sorted.slice(start), ...sorted.slice(0, start)];
  }
  function polygonArea(points) {
    let area = 0;
    points.forEach((point, index) => {
      const next = points[(index + 1) % points.length];
      area += point.x * next.y - next.x * point.y;
    });
    return Math.abs(area) / 2;
  }

  // mm → 이미지 픽셀 원근 변환(호모그래피)
  function solveHomography(from, to) {
    const matrix = [];
    from.forEach(([x, y], index) => {
      const [u, v] = to[index];
      matrix.push([x, y, 1, 0, 0, 0, -x * u, -y * u, u]);
      matrix.push([0, 0, 0, x, y, 1, -x * v, -y * v, v]);
    });
    for (let column = 0; column < 8; column += 1) {
      let pivot = column;
      for (let row = column + 1; row < 8; row += 1) if (Math.abs(matrix[row][column]) > Math.abs(matrix[pivot][column])) pivot = row;
      if (Math.abs(matrix[pivot][column]) < 1e-12) return null;
      [matrix[column], matrix[pivot]] = [matrix[pivot], matrix[column]];
      for (let row = 0; row < 8; row += 1) {
        if (row === column) continue;
        const factor = matrix[row][column] / matrix[column][column];
        for (let k = column; k < 9; k += 1) matrix[row][k] -= factor * matrix[column][k];
      }
    }
    return matrix.map((row, index) => row[8] / row[index]);
  }
  function project(h, x, y) {
    const denominator = h[6] * x + h[7] * y + 1;
    return [(h[0] * x + h[1] * y + h[2]) / denominator, (h[3] * x + h[4] * y + h[5]) / denominator];
  }

  // 네 점을 도전지의 어느 모서리에 맞출지 정합니다: 가로·세로 비율이 맞고, 위쪽 제목 부분에 글자가 가장 많은 방향.
  // 덕분에 종이를 거꾸로 또는 옆으로 찍어도 바르게 펼 수 있습니다.
  function chooseOrientation(points, source) {
    const { width, height } = source;
    const { gray } = grayAndChroma(source);
    const corners = SHEET.markers;
    const mm = [corners.tl, corners.tr, corners.br, corners.bl];
    const expected = (corners.tr[0] - corners.tl[0]) / (corners.bl[1] - corners.tl[1]);
    let best = null;
    for (let shift = 0; shift < 4; shift += 1) {
      const image = [0, 1, 2, 3].map((index) => points[(index + shift) % 4]);
      const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
      const ratio = (distance(image[0], image[1]) + distance(image[2], image[3])) / (distance(image[1], image[2]) + distance(image[3], image[0]));
      if (ratio < expected * 0.7 || ratio > expected * 1.35) continue;
      const h = solveHomography(mm, image.map((point) => [point.x, point.y]));
      if (!h) continue;
      // 글자는 밝고 어두운 경계가 촘촘합니다. 종이 밖의 어두운 책상처럼 고르게 어두운 곳은 경계가 거의 없어 세지 않습니다.
      let edges = 0;
      for (let y = 15; y <= 55; y += 0.8) {
        let previous = -1;
        for (let x = 18; x <= 192; x += 0.35) {
          const [u, v] = project(h, x, y);
          if (u < 0 || v < 0 || u >= width || v >= height) { previous = -1; continue; }
          const value = gray[Math.floor(v) * width + Math.floor(u)];
          if (previous >= 0 && Math.abs(value - previous) > 55) edges += 1;
          previous = value;
        }
      }
      if (!best || edges > best.density) best = { density: edges, h };
    }
    return best?.h || null;
  }

  // 원근 변환으로 칸 둘레를 반듯하게 펴서 6px/mm 이미지로 만듭니다.
  function warpSheet(source, h, rowsCount) {
    return warpMm(source, h, SCAN_REGION_X0, SCAN_REGION_Y0, SHEET.cols * SHEET.cell + 12, 3 + rowsCount * SHEET.rowPitch, PX_PER_MM);
  }
  // 종이의 (x0, y0)mm부터 가로 w·세로 hMm 만큼을 1mm에 scale px로 폅니다.
  function warpMm(source, h, x0Mm, y0Mm, wMm, hMm, scale) {
    const width = Math.round(wMm * scale);
    const height = Math.round(hMm * scale);
    const output = new ImageData(width, height);
    const { data } = source;
    const sourceWidth = source.width;
    const sourceHeight = source.height;
    for (let y = 0; y < height; y += 1) {
      const mmY = y0Mm + (y + 0.5) / scale;
      for (let x = 0; x < width; x += 1) {
        const mmX = x0Mm + (x + 0.5) / scale;
        const [u, v] = project(h, mmX, mmY);
        const offset = (y * width + x) * 4;
        output.data[offset + 3] = 255;
        if (u < 0 || v < 0 || u >= sourceWidth - 1 || v >= sourceHeight - 1) {
          output.data[offset] = 255; output.data[offset + 1] = 255; output.data[offset + 2] = 255;
          continue;
        }
        const x0 = Math.floor(u);
        const y0 = Math.floor(v);
        const tx = u - x0;
        const ty = v - y0;
        const i00 = (y0 * sourceWidth + x0) * 4;
        const i10 = i00 + 4;
        const i01 = i00 + sourceWidth * 4;
        const i11 = i01 + 4;
        for (let channel = 0; channel < 3; channel += 1) {
          const top = data[i00 + channel] * (1 - tx) + data[i10 + channel] * tx;
          const bottom = data[i01 + channel] * (1 - tx) + data[i11 + channel] * tx;
          output.data[offset + channel] = top * (1 - ty) + bottom * ty;
        }
      }
    }
    return output;
  }

  function loadImageElement(source) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('이미지를 열 수 없어요. 다른 사진을 올려 주세요.'));
      image.src = source;
    });
  }
  function imageToData(image, maxSide) {
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return context.getImageData(0, 0, canvas.width, canvas.height);
  }

  // 사진 한 장 → 펴진 칸 이미지
  // 도전지 네 모서리 네모를 찾아, 종이(mm) → 사진(px) 변환 h를 구합니다.
  async function locateSheet(source) {
    const image = await loadImageElement(source);
    const full = imageToData(image, 2600);
    const small = imageToData(image, 1200);
    const found = detectMarkers(small);
    if (!found) return { error: 'markers' };
    const factor = full.width / small.width;
    const points = found.map((point) => ({ x: point.x * factor, y: point.y * factor }));
    const h = chooseOrientation(points, full);
    if (!h) return { error: 'markers' };
    const [ax, ay] = project(h, SHEET.markers.tl[0], SHEET.markers.tl[1]);
    const [bx, by] = project(h, SHEET.markers.tr[0], SHEET.markers.tr[1]);
    const pxPerMm = Math.hypot(bx - ax, by - ay) / (SHEET.markers.tr[0] - SHEET.markers.tl[0]);
    return { full, h, pxPerMm };
  }
  async function rectifyScan(source, rowsCount) {
    const located = await locateSheet(source);
    if (located.error) return located;
    return { warped: warpSheet(located.full, located.h, rowsCount), pxPerMm: located.pxPerMm };
  }

  // (2026-12-15, 2.45) 도전지 머리(제목 옆 단계 · 인쇄된 도전 문장)를 읽어 어떤 도전의 종이인지 알아냅니다.
  // 도전지에는 번호 띠가 없어 예전에는 '지금 고른 도전'으로만 채점했고, 다른 단계를 고른 채 올리면 엉뚱한 칸으로 채점됐습니다.
  // 머리는 인쇄 글씨라 기기 안 글씨 읽기(PaddleOCR)로도 잘 읽힙니다. 손글씨 칸은 여기서 읽지 않습니다.
  // 읽힌 글(text) 어딘가에 goal의 앞부분이 얼마나 비슷하게 들어 있는지: 앞 i글자(i ≥ minLength)를 견준 틀린 글자 비율 중 가장 작은 값.
  // 그림자 진 쪽은 머리 글이 뒤에서 끊겨 읽히므로, 앞부분만 맞아도 알아보게 합니다.
  function prefixDistance(goal, text, minLength) {
    let previous = new Array(text.length + 1).fill(0);
    let best = Infinity;
    for (let i = 1; i <= goal.length; i += 1) {
      const current = [i];
      for (let j = 1; j <= text.length; j += 1) {
        current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + (goal[i - 1] === text[j - 1] ? 0 : 1));
      }
      previous = current;
      if (i >= minLength) best = Math.min(best, Math.min(...current) / i);
    }
    return best;
  }
  // 종이 머리를 읽어 { text, printed }를 돌려줍니다. printed는 인쇄된 도전(못 알아보면 null).
  async function readHeader(located, onProgress = () => {}) {
    // 그림자에도 읽히게, 채점과 같은 잉크 찾기로 검은 글씨만 남긴 흑백 그림을 읽습니다.
    const header = warpMm(located.full, located.h, 10, 8, 190, 52, PX_PER_MM);
    const mask = inkMask(header, true);
    for (let index = 0; index < mask.length; index += 1) {
      const value = mask[index] ? 20 : 255;
      header.data[index * 4] = value;
      header.data[index * 4 + 1] = value;
      header.data[index * 4 + 2] = value;
    }
    let text = '';
    try {
      const ocr = await recognizeImageWithProvider(imageDataToCanvas(header).toDataURL('image/png'), 'paddle', onProgress, { photoCrop: false, removeGuides: false });
      text = String(ocr?.text || '');
    } catch (error) {
      return { text: '', printed: null };
    }
    const read = comparisonText(text);
    if (read.length < 4) return { text, printed: null };
    const level = Number((text.match(/([1-6])\s*단\s*계/) || [])[1]) || null;
    const custom = /내\s*문장\s*도전/.test(text);
    let best = null;
    [...CHALLENGES, customChallenge()].filter(Boolean).forEach((challenge) => {
      // 인쇄된 문장은 두 줄까지만 보이므로 앞 40글자로 견줍니다.
      const goal = comparisonText(targetTextOf(challenge)).slice(0, 40);
      if (goal.length < 2) return;
      let cost = prefixDistance(goal, read, Math.min(goal.length, 10));
      if (level && !challenge.custom && challenge.level === level) cost -= 0.25;
      if (custom && challenge.custom) cost -= 0.25;
      // 비슷하면 지금 고른 도전을 앞세웁니다(같은 문장을 내 문장으로도 만든 경우).
      if (challenge.id === selectedId) cost -= 0.01;
      if (!best || cost < best.cost) best = { challenge, cost };
    });
    return { text, printed: best && best.cost <= 0.35 ? best.challenge : null };
  }
  async function challengeFromHeader(located, onProgress) {
    return (await readHeader(located, onProgress)).printed;
  }
  // 쓰기 화면에서 올린 사진이 도전지인지: 네 모서리 네모가 있고, 머리에 '바른 글씨 도전지'나 안내 글·도전 문장이 읽혀야 합니다.
  // 연습지도 모서리 네모가 있어 네모만으로는 가르지 못합니다(연습지 알아보기가 실패한 사진이 도전 채점으로 가지 않게).
  // 읽은 결과는 바로 이어지는 gradeScan이 다시 읽지 않게 남겨 둡니다.
  const HEADER_SIGN = /도\s*전\s*지|도전\s*전에|본\s*보\s*기\s*글\s*자/;
  let headerCache = null;
  async function isChallengeSheet(source) {
    headerCache = null;
    const located = await locateSheet(source).catch(() => ({ error: true }));
    if (located.error) return false;
    const header = await readHeader(located);
    if (!header.printed && !HEADER_SIGN.test(header.text)) return false;
    headerCache = { source, located, header };
    return true;
  }

  // ---------- 상태 ----------
  const $ = (selector) => document.querySelector(selector);
  let selectedId = localStorage.getItem(SELECT_KEY) || 'lv1';
  let customText = localStorage.getItem(CUSTOM_KEY) || '';
  let busy = false;
  let lastAttempt = null;

  function hashText(text) {
    let hash = 5381;
    for (const character of text) hash = ((hash << 5) + hash + character.codePointAt(0)) >>> 0;
    return hash.toString(36);
  }
  function customChallenge() {
    if (!customText) return null;
    return { id: `custom-${hashText(customText)}`, level: 0, title: '내가 만든 문장', desc: customText, lines: customText.split('\n'), custom: true };
  }
  function currentChallenge() {
    if (selectedId.startsWith('custom') && customChallenge()) return customChallenge();
    return CHALLENGES.find((challenge) => challenge.id === selectedId) || CHALLENGES[0];
  }
  function levelLabel(challenge) {
    return challenge.custom ? '내 문장 도전' : `${challenge.level}단계 · ${challenge.title}`;
  }
  function targetTextOf(challenge) {
    return challenge.lines.join(' ');
  }

  function loadRecords() {
    try {
      const value = JSON.parse(localStorage.getItem(RECORD_KEY) || '{}');
      return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
    } catch {
      return {};
    }
  }
  function saveRecord(challenge, result, mode, image) {
    const records = loadRecords();
    const previous = records[challenge.id] || { attempts: 0, best: 0, passed: false, history: [] };
    const isBest = result.total >= (previous.best || 0);
    const record = {
      title: challenge.custom ? challenge.desc.slice(0, 40) : challenge.title,
      level: challenge.level,
      custom: Boolean(challenge.custom),
      attempts: (previous.attempts || 0) + 1,
      best: Math.max(previous.best || 0, result.total),
      passed: Boolean(previous.passed) || result.passed,
      passedAt: previous.passedAt || (result.passed ? new Date().toISOString() : null),
      lastScore: result.total,
      lastAt: new Date().toISOString(),
      bestImage: isBest && image ? image : (previous.bestImage || ''),
      history: [{ score: result.total, at: new Date().toISOString(), mode }, ...(previous.history || [])].slice(0, 10)
    };
    records[challenge.id] = record;
    // 내 문장 기록은 최근 10개만 남깁니다.
    const customs = Object.entries(records).filter(([, value]) => value.custom).sort((a, b) => String(b[1].lastAt).localeCompare(String(a[1].lastAt)));
    customs.slice(10).forEach(([key]) => delete records[key]);
    try {
      localStorage.setItem(RECORD_KEY, JSON.stringify(records));
    } catch {
      // 저장 공간이 모자라면 이미지를 빼고 다시 저장합니다.
      Object.values(records).forEach((value) => { value.bestImage = ''; });
      try { localStorage.setItem(RECORD_KEY, JSON.stringify(records)); } catch { /* 기록 저장 실패는 채점에 영향 없음 */ }
    }
    return { record, firstPass: result.passed && !previous.passed };
  }

  // ---------- 도전 목록 ----------
  function renderList() {
    const list = $('#challengeList');
    const records = loadRecords();
    const items = [...CHALLENGES];
    const custom = customChallenge();
    if (custom) items.push(custom);
    list.replaceChildren(...items.map((challenge) => {
      const record = records[challenge.id];
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'challenge-item';
      button.setAttribute('role', 'radio');
      button.dataset.id = challenge.id;
      const checked = challenge.id === currentChallenge().id;
      button.setAttribute('aria-checked', String(checked));
      button.tabIndex = checked ? 0 : -1;
      const level = document.createElement('span');
      level.className = 'challenge-level';
      level.textContent = challenge.custom ? '내 문장' : `${challenge.level}단계`;
      const text = document.createElement('span');
      const title = document.createElement('b');
      title.textContent = challenge.custom ? '내가 만든 문장' : challenge.title;
      const desc = document.createElement('small');
      desc.textContent = challenge.custom ? challenge.desc : `${challenge.desc} · ${challenge.lines.slice(0, 2).join(' ')}${challenge.lines.length > 2 ? ' …' : ''}`;
      text.append(title, desc);
      const best = document.createElement('span');
      best.className = `challenge-best${record?.passed ? ' passed' : ''}`;
      best.textContent = record ? `${record.passed ? '🏅 ' : ''}${record.best}점` : '도전 전';
      button.append(level, text, best);
      return button;
    }));
  }

  function renderTarget() {
    const challenge = currentChallenge();
    const record = loadRecords()[challenge.id];
    $('#challengeLevelLabel').textContent = levelLabel(challenge);
    $('#challengeTargetText').textContent = challenge.lines.join('\n');
    $('#challengeBest').textContent = record
      ? `최고 ${record.best}점 · ${record.attempts}번 도전${record.passed ? ' · 도전 성공 🏅' : ''}`
      : '아직 도전 기록이 없어요. 90점을 넘겨 보세요!';
  }

  function selectChallenge(id) {
    selectedId = id;
    localStorage.setItem(SELECT_KEY, id);
    renderList();
    renderTarget();
  }

  $('#challengeList').addEventListener('click', (event) => {
    const item = event.target.closest('.challenge-item');
    if (item) selectChallenge(item.dataset.id);
  });
  // 라디오 그룹: 방향키로 고르기
  $('#challengeList').addEventListener('keydown', (event) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowRight', 'ArrowLeft'].includes(event.key)) return;
    event.preventDefault();
    const items = [...document.querySelectorAll('#challengeList .challenge-item')];
    const index = items.findIndex((item) => item.getAttribute('aria-checked') === 'true');
    const next = items[(index + (event.key === 'ArrowDown' || event.key === 'ArrowRight' ? 1 : items.length - 1)) % items.length];
    selectChallenge(next.dataset.id);
    document.querySelector(`#challengeList [data-id="${CSS.escape(next.dataset.id)}"]`)?.focus();
  });

  $('#challengeCustomApply').addEventListener('click', () => {
    const raw = $('#challengeCustomText').value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 96);
    if ((raw.match(/[가-힣]/g) || []).length < 2) return showToast('한글을 두 글자 이상 써 주세요.');
    const rows = wrapRows([raw], SHEET.cols);
    if (rows.length > SHEET.maxRows) return showToast(`도전지에는 ${SHEET.maxRows}줄(약 ${SHEET.maxRows * SHEET.cols}칸)까지 들어가요. 조금 줄여 주세요.`);
    customText = rows.map((row) => row.map((cell) => cell.ch).join('')).join('\n');
    localStorage.setItem(CUSTOM_KEY, customText);
    selectChallenge(customChallenge().id);
    showToast('내 문장으로 도전해요!');
  });

  // (2026-12-14, 2.37) 내 문장: 저장한 글을 골라 도전 문장 칸에 채우고, 입력한 도전 문장을 내 문장에 저장합니다.
  // 도전지에 들어가지 않는 긴 글(8줄 × 12칸 초과)은 고를 수 없게 표시합니다.
  function populateMySentences() {
    const field = $('#challengeMyField');
    const select = $('#challengeMySelect');
    const saved = window.MySentences ? window.MySentences.list() : [];
    field.classList.toggle('hidden', !saved.length);
    select.replaceChildren(new Option(`저장한 문장 ${saved.length}개`, ''));
    saved.forEach((item) => {
      const oneLine = item.text.replace(/\s*\n\s*/g, ' ');
      const fits = oneLine.length <= 96 && wrapRows([oneLine], SHEET.cols).length <= SHEET.maxRows;
      const option = new Option(`${window.MySentences.label(item.text, 26)}${fits ? '' : ' (도전지에 넣기엔 길어요)'}`, item.id);
      option.disabled = !fits;
      select.append(option);
    });
  }
  $('#challengeMySelect').addEventListener('change', (event) => {
    const item = window.MySentences?.get(event.target.value);
    if (item) $('#challengeCustomText').value = item.text.replace(/\s*\n\s*/g, ' ');
    event.target.value = '';
  });
  $('#challengeCustomSave').addEventListener('click', () => {
    if (!window.MySentences) return;
    showToast(window.MySentences.add($('#challengeCustomText').value).message);
  });
  window.addEventListener('mysentences-change', populateMySentences);
  populateMySentences();

  // ---------- 도전지 인쇄 ----------
  function buildSheetHTML(challenge) {
    const { rows, repeat } = sheetRows(challenge);
    const markerHTML = Object.values(SHEET.markers).map(([x, y]) => `<div class="cs-marker" style="left:${x - SHEET.markerSize / 2}mm;top:${y - SHEET.markerSize / 2}mm"></div>`).join('');
    const rowsHTML = rows.map((row, rowIndex) => {
      const top = SHEET.gridY + rowIndex * SHEET.rowPitch;
      return Array.from({ length: SHEET.cols }, (_, column) => {
        const cell = row[column];
        const left = SHEET.gridX + column * SHEET.cell;
        const model = cell ? (cell.type === 'space' ? '<span class="cs-space">∨</span>' : escapeHTML(cell.ch)) : '';
        return `<div class="cs-model" style="left:${left}mm;top:${top}mm">${model}</div><div class="cs-cell${column === SHEET.cols - 1 ? ' last' : ''}" style="left:${left}mm;top:${top + SHEET.modelH}mm"></div>`;
      }).join('');
    }).join('');
    // 2026-12-13 추가: 줄이 적은 도전은 아래쪽이 비어 종이가 낭비되므로, 채점 칸 아래에 '연습 칸'을 채웁니다.
    // 채점은 도전 줄 둘레(warpSheet 영역)만 펴서 하므로 6mm 이상 떨어진 연습 칸은 점수에 들어가지 않습니다.
    // 180° 방향 판별(chooseOrientation)은 머리말 띠(y 15~55mm)만 보고, 뒤집으면 그 띠는 종이 밖(292mm 아래)이라 영향이 없습니다.
    const scanBottom = SCAN_REGION_Y0 + 3 + rows.length * SHEET.rowPitch;
    const practiceLabelTop = scanBottom + 6;
    const practiceTop = practiceLabelTop + 7;
    const practiceLimit = SHEET.markers.bl[1] - SHEET.markerSize / 2 - 2;
    const practiceCount = Math.max(0, Math.floor((practiceLimit - SHEET.modelH - SHEET.cell - practiceTop) / SHEET.rowPitch) + 1);
    const practiceHTML = practiceCount ? `<div class="cs-practice-label" style="left:${SHEET.gridX}mm;top:${practiceLabelTop}mm;width:${SHEET.cols * SHEET.cell}mm">연습 칸 · 도전 전에 먼저 써 봐요 (채점하지 않아요)</div>${Array.from({ length: practiceCount }, (_, index) => {
      const row = rows[index % rows.length];
      const top = practiceTop + index * SHEET.rowPitch;
      return Array.from({ length: SHEET.cols }, (_, column) => {
        const cell = row[column];
        const left = SHEET.gridX + column * SHEET.cell;
        const model = cell && cell.type !== 'space' ? escapeHTML(cell.ch) : '';
        return `<div class="cs-model practice" style="left:${left}mm;top:${top}mm">${model}</div><div class="cs-cell practice${column === SHEET.cols - 1 ? ' last' : ''}" style="left:${left}mm;top:${top + SHEET.modelH}mm"></div>`;
      }).join('');
    }).join('')}` : '';
    return `<div class="print-page challenge-sheet">${markerHTML}
      <div class="cs-head">
        <div class="cs-title">바른 글씨 도전지 <small>${escapeHTML(levelLabel(challenge))}</small></div>
        <div class="cs-meta">이름 <span></span> 날짜 <span></span></div>
        <p class="cs-guide">연한 본보기 글자 바로 아래 칸에 한 글자씩 또박또박 써요. <b>∨</b> 표시가 있는 칸은 띄어 쓰는 곳이라 비워 둬요.<br>${repeat > 1 ? `문장을 줄 끝까지 이어 <b>${repeat}번</b> 써요. ` : ''}다 쓰면 <b>네 모서리의 검은 네모</b>가 모두 보이게 찍거나 스캔해서 올려요.</p>
        <p class="cs-target">${escapeHTML(challenge.lines.join(' '))}</p>
      </div>
      ${rowsHTML}${practiceHTML}
      <div class="cs-foot">또박또박 · 바른 글씨 도전 — 90점 이상이면 도전 성공! (연습용 참고 점수)</div>
    </div>`;
  }
  $('#challengePrint').addEventListener('click', () => {
    const challenge = currentChallenge();
    printDocument({ kind: 'fixed', fileName: `또박또박-도전지-${challenge.id || 'sheet'}.pdf`, build: () => buildSheetHTML(challenge) });
  });

  // ---------- 진행 표시 ----------
  function showProgress(message) {
    const box = $('#challengeResult');
    box.classList.remove('hidden', 'passed');
    box.innerHTML = `<div class="challenge-progress"><span class="spinner" aria-hidden="true"></span><p id="challengeResultTitle">${escapeHTML(message)}</p></div>`;
  }
  function showError(title, tips = []) {
    const box = $('#challengeResult');
    box.classList.remove('hidden', 'passed');
    box.innerHTML = `<div class="challenge-error"><h2 id="challengeResultTitle">${escapeHTML(title)}</h2>${tips.length ? `<ul>${tips.map((tip) => `<li>${escapeHTML(tip)}</li>`).join('')}</ul>` : ''}</div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- 채점 공통 ----------
  async function gradeInk({ challenge, layout, imageData, adaptive, mode, baseImage }) {
    const mask = inkMask(imageData, adaptive);
    const analysis = analyzeCells(mask, imageData.width, imageData.height, layout);
    const inked = analysis.cells.flat().filter((cell) => cell.ink >= MIN_INK);
    if (!inked.length) {
      showError(mode === '도전지' ? '칸에서 글씨를 찾지 못했어요.' : '칸에 쓴 글씨가 없어요.', mode === '도전지'
        ? ['위쪽 도전 칸(본보기 바로 아래)에 썼는지 확인해 주세요. 아래쪽 연습 칸은 채점하지 않아요.', '연필을 조금 진하게 써 주세요.', '고른 도전 문장과 인쇄한 도전지가 같은지 확인해 주세요.']
        : ['본보기 아래 칸에 한 글자씩 써 주세요.']);
      return;
    }
    showProgress('글씨를 읽는 중이에요… (처음에는 조금 걸려요)');
    const ocrCanvas = buildOcrCanvas(imageData.width, analysis, layout);
    let ocr;
    try {
      ocr = await recognizeImageWithProvider(ocrCanvas.toDataURL('image/png'), $('#analysisProvider').value, (message) => {
        const label = document.querySelector('#challengeResult .challenge-progress p');
        if (label) label.textContent = message;
      }, { photoCrop: false, removeGuides: false });
    } catch (error) {
      lastAttempt = { challenge, layout, imageData, adaptive, mode, baseImage };
      showError('글씨 읽기 엔진을 쓸 수 없어요.', [error.message || '잠시 후 다시 시도해 주세요.', '설정(⚙)에서 다른 글씨 읽기 엔진을 골라 볼 수 있어요.']);
      const box = $('#challengeResult .challenge-error');
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'btn primary';
      retry.textContent = '다시 채점하기';
      retry.addEventListener('click', () => { if (lastAttempt) runGrade(() => gradeInk(lastAttempt)); });
      box.append(retry);
      return;
    }
    const rawText = String(ocr?.text || '').trim();
    // (2026-12-14, 2.42) 읽힌 낱말을 칸마다 나눠 두면, 읽힌 글을 칸 순서대로 다시 이어 붙여 본보기(칸 글자)와 글자끼리 견줍니다.
    // 엔진이 돌려준 글 순서가 섞여도, 줄이 바뀐 곳(띄어쓰기 칸이 없는 곳)이 있어도 다른 글자만 빨간 펜으로 보입니다.
    const perCell = readCells(ocr, ocrCanvas);
    const ocrText = perCell ? readTextOf(analysis.cells) : rawText;
    // 도전지는 되풀이해 쓴 글 전체(칸의 본보기 글자)와 견줍니다(2.40). 한글만 견주므로 줄 끝에서 낱말이 나뉘어도 괜찮습니다.
    const target = mode === '도전지' ? layout.rows.map((row) => row.map((cell) => cell.ch).join('')).join('') : targetTextOf(challenge);
    const result = scoreChallenge(analysis, ocrText, target, { contentAsFeedback: true, confidence: ocr?.confidence });
    const resultImage = drawResultImage(baseImage, layout, analysis);
    const thumbnail = await shrinkDataURL(resultImage, 520);
    const { record, firstPass } = saveRecord(challenge, result, mode, thumbnail);
    renderResult({ challenge, result, ocrText, redPenTarget: targetTextOfCells(analysis.cells), mode, resultImage, record, firstPass });
    renderList();
    renderTarget();
    renderBadges();
    if (result.passed) celebrate(challenge, result, firstPass);
  }

  async function runGrade(task) {
    if (busy) return showToast('채점하고 있어요. 잠시만 기다려 주세요.');
    busy = true;
    try {
      await task();
    } catch (error) {
      showError('채점하지 못했어요.', [error.message || '잠시 후 다시 시도해 주세요.']);
    } finally {
      busy = false;
    }
  }

  // ---------- 도전지 스캔·사진 채점 ----------
  // from: 어느 화면에서 왔는지('challenge' | 'write'). 결과 화면의 '다시 하기' 단추가 그 화면으로 돌아갑니다.
  async function gradeScan(source, { from = 'challenge' } = {}) {
    // (2026-12-14, 2.37) 연습지(번호 띠가 있는 사각 칸·따라 쓰기)를 도전 쪽에 올리면 연습지 검사로 보냅니다.
    const sheet = window.WorksheetScan ? await window.WorksheetScan.identify(source).catch(() => null) : null;
    if (sheet) {
      showToast('도전지가 아니라 또박또박 연습지예요. 연습지 검사에서 칸마다 살펴볼게요.');
      window.WorksheetScan.checkPhoto(source, { identified: sheet, from });
      return;
    }
    // (2026-12-15, 2.49) 결과는 '결과' 화면에서 봅니다.
    window.showResult?.('challenge', { from, image: source, label: '바른 글씨 도전 · 도전지', figureTitle: '올린 도전지' });
    showProgress('도전지를 찾는 중이에요…');
    await new Promise((resolve) => setTimeout(resolve, 30)); // 진행 표시를 먼저 그립니다.
    const cached = headerCache && headerCache.source === source ? headerCache : null;
    headerCache = null;
    const located = cached ? cached.located : await locateSheet(source);
    if (located.error) {
      showError('도전지의 네 모서리를 찾지 못했어요.', [
        '종이 전체가 나오게, 네 모서리의 검은 네모가 모두 보이게 찍어 주세요.',
        '그림자나 빛 반사가 없는 밝은 곳에서 찍어 주세요.',
        '이 앱에서 인쇄한 도전지에 써야 채점할 수 있어요.'
      ]);
      return;
    }
    // (2026-12-15, 2.45) 종이 머리에 인쇄된 도전이 지금 고른 도전과 다르면 그 도전으로 바꿔 채점합니다. 머리를 못 읽으면 고른 도전 그대로.
    showProgress('어떤 도전의 도전지인지 살펴보는 중이에요…');
    let challenge = currentChallenge();
    const printed = cached ? cached.header.printed : await challengeFromHeader(located, (message) => showProgress(message));
    if (printed && printed.id !== challenge.id) {
      selectChallenge(printed.id);
      challenge = printed;
      showToast(`${levelLabel(printed)} 도전지예요. 이 도전으로 채점할게요.`);
    }
    const { rows } = sheetRows(challenge);
    if (located.pxPerMm < 2.5) showToast('사진이 작아서 채점이 정확하지 않을 수 있어요. 더 가까이 찍어 주세요.');
    const warped = warpSheet(located.full, located.h, rows.length);
    const layout = sheetLayout(rows);
    await gradeInk({ challenge, layout, imageData: warped, adaptive: true, mode: '도전지', baseImage: imageDataToCanvas(warped) });
  }

  function readFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !file.type.startsWith('image/')) return reject(new Error('이미지 파일을 골라 주세요.'));
      if (file.size > 15 * 1024 * 1024) return reject(new Error('15MB 이하의 사진을 올려 주세요.'));
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(new Error('파일을 읽지 못했어요.'));
      reader.readAsDataURL(file);
    });
  }
  $('#challengeScanInput').addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const source = await readFile(file);
      runGrade(() => gradeScan(source));
    } catch (error) {
      showToast(error.message);
    }
  });
  $('#challengeCamera').addEventListener('click', async () => {
    if (!navigator.mediaDevices?.getUserMedia) return showToast('이 브라우저는 카메라를 쓸 수 없어요. 사진을 올려 주세요.');
    $('#cameraHint').textContent = '도전지 네 모서리의 검은 네모가 모두 화면에 들어오게 찍어 주세요.';
    $('#captureButton').disabled = false;
    cameraDialog.showModal();
    cameraCaptureHandler = (shot) => runGrade(() => gradeScan(shot));
    await startCamera();
  });

  // ---------- 결과 이미지·표시 ----------
  function imageDataToCanvas(imageData) {
    const canvas = document.createElement('canvas');
    canvas.width = imageData.width;
    canvas.height = imageData.height;
    canvas.getContext('2d').putImageData(imageData, 0, 0);
    return canvas;
  }
  // 칸마다 색으로 표시: 초록 = 잘 썼어요, 주황 = 고칠 점, 빨강 = 비었어요/띄어 쓸 칸에 썼어요
  function drawResultImage(baseCanvas, layout, analysis) {
    const scale = PX_PER_MM;
    const canvas = document.createElement('canvas');
    canvas.width = baseCanvas.width;
    canvas.height = baseCanvas.height;
    const context = canvas.getContext('2d');
    context.drawImage(baseCanvas, 0, 0);
    const cellPx = layout.cell * scale;
    analysis.cells.flat().forEach((cell) => {
      const x = (layout.gridX + cell.c * layout.cell) * scale;
      const y = layout.cellTop(cell.r) * scale;
      const hasInk = cell.ink >= MIN_INK;
      let color = null;
      if (cell.type === 'hangul' || cell.type === 'other') {
        if (!hasInk) color = '#d64541';
        else if (cell.type === 'hangul' && cell.box) {
          const good = cell.overflow <= LIMITS.maxOverflow && cell.size >= LIMITS.minSize && cell.size <= LIMITS.maxSize
            && Math.abs(cell.dx) <= LIMITS.maxOffset && Math.abs(cell.dy) <= LIMITS.maxOffset;
          color = good ? '#2f9e66' : '#ef9a1f';
        } else color = '#2f9e66';
      } else if ((cell.type === 'space' || cell.type === 'none') && hasInk) color = '#d64541';
      if (!color) return;
      context.strokeStyle = color;
      context.lineWidth = 4;
      context.setLineDash(hasInk ? [] : [10, 7]);
      context.strokeRect(x + 3, y + 3, cellPx - 6, cellPx - 6);
    });
    context.setLineDash([]);
    return canvas.toDataURL('image/jpeg', 0.85);
  }
  async function shrinkDataURL(source, maxSide) {
    try {
      const image = await loadImageElement(source);
      const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(image.naturalWidth * scale);
      canvas.height = Math.round(image.naturalHeight * scale);
      canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.toDataURL('image/jpeg', 0.72);
    } catch {
      return '';
    }
  }

  const characterList = (cells) => [...new Set(cells.map((cell) => cell.ch).filter((character) => /[가-힣0-9A-Za-z]/.test(character)))].join(' · ');

  function feedbackItems(result) {
    const items = [];
    const add = (kind, text) => items.push({ kind, text });
    if (result.perCell) {
      // (2026-12-14, 2.42) 내용 차이는 점수 대신 말로: 칸마다 무엇으로 읽혔는지 알려 줍니다.
      if (result.allReadRight) add('good', '모든 글자를 본보기와 똑같이 읽었어요.');
      else if (!result.misread.length && !result.unreadCells.length) add('good', '쓴 글자는 모두 본보기와 똑같이 읽었어요.');
      if (result.misread.length) {
        const pairs = result.misread.slice(0, 8).map((cell) => `${cell.ch}→${cell.read}`).join(' · ');
        add('warn', `본보기와 다르게 읽힌 글자 ${result.misread.length}개: ${pairs}${result.misread.length > 8 ? ' …' : ''} — 본보기와 같게 썼는지 살펴봐요. 맞게 썼다면 글씨 읽기 엔진이 잘못 읽었을 수 있어요(읽힘 점수는 내용이 아니라 얼마나 또렷하게 읽혔는지로 매겨요).`);
      }
      if (result.unreadCells.length) add('warn', `읽지 못한 글자: ${characterList(result.unreadCells)} — 획을 또렷하게 이어 써 봐요.`);
    } else if (result.cer === 0) add('good', '모든 글자를 바르게 읽었어요.');
    else if (result.writtenCer === 0) add('good', '쓴 글자는 모두 바르게 읽었어요.');
    else if (result.unread.length) add('warn', `알아보기 어려웠던 글자: ${result.unread.slice(0, 8).join(' · ')} — 획을 또렷하게 이어 써 봐요.`);
    else add('warn', '조금 읽기 어려운 부분이 있어요. 획을 또렷하게 써 봐요.');
    if (result.outside.length) add('warn', `칸 밖으로 나간 글자: ${characterList(result.outside)}`);
    else if (result.insideRatio >= 0.97) add('good', '글씨가 칸 안에 쏙 들어갔어요.');
    if (result.small.length) add('warn', `조금 작게 쓴 글자: ${characterList(result.small)} — 칸의 절반보다 크게 써요.`);
    if (result.offCenter.length) add('warn', `가운데에서 벗어난 글자: ${characterList(result.offCenter)} — 칸 가운데 십자선에 맞춰 봐요.`);
    else if (result.writtenCount) add('good', '글자를 칸 가운데에 잘 맞췄어요.');
    if (result.variation !== null) {
      if (result.variation <= 0.18) add('good', '글자 크기가 고르게 맞았어요.');
      else add('warn', '글자 크기가 들쭉날쭉해요. 모든 글자를 비슷한 크기로 써 봐요.');
    }
    if (result.missing.length) add('warn', `비어 있는 칸: ${characterList(result.missing)} — 본보기 바로 아래 칸에 써요.`);
    if (result.filledSpaces.length) add('warn', '∨ 표시가 있는 칸(띄어 쓰는 곳)에 글씨를 썼어요. 그 칸은 비워 둬요.');
    if (result.extra.length) add('warn', `본보기가 없는 칸에 더 쓴 글자가 ${result.extra.length}칸 있어요. 점수에는 넣지 않았어요. 한 칸씩 밀려 쓰지 않았는지 확인해요.`);
    if (result.offTarget) {
      items.unshift({ kind: 'warn', text: result.contentAsFeedback
        ? `읽힌 글이 도전 문장과 많이 달라요(쓴 칸의 ${Math.round(result.writtenMatch * 100)}%만 같게 읽힘). 본보기 글자 바로 아래 칸에 같은 문장을 썼는지 확인해요.`
        : '읽힌 글이 도전 문장과 많이 달라서 칸·모양 점수를 줄였어요. 본보기 글자 바로 아래 칸에 같은 문장을 써요.' });
    }
    if (!result.missing.length && !result.filledSpaces.length && !result.extra.length) add('good', '빠진 글자 없이 띄어쓰기를 지켰어요.');
    return items;
  }

  function renderResult({ challenge, result, ocrText, redPenTarget, mode, resultImage, record, firstPass }) {
    const box = $('#challengeResult');
    box.classList.remove('hidden');
    box.classList.toggle('passed', result.passed);
    const total = result.total;
    const ring = result.passed ? '#e9962e' : total >= 70 ? '#2f7d5b' : '#c94a44';
    const title = result.passed ? (firstPass ? '도전 성공! 배지를 얻었어요 🏅' : '도전 성공! 🎉')
      : result.offTarget ? (result.contentAsFeedback ? '도전 문장과 다르게 읽혔어요' : '고른 도전 문장과 달라요')
        : result.unreadable ? '글씨를 읽지 못했어요'
          : result.incomplete && total >= 80 ? '미완성 · 빈칸을 채워요'
            : total >= 80 ? '거의 다 왔어요!' : '다시 도전해 봐요!';
    const sub = result.passed ? `90점을 넘었어요. 최고 점수 ${record.best}점`
      : result.offTarget ? (result.contentAsFeedback
        ? `쓴 칸의 ${Math.round(result.writtenMatch * 100)}%만 본보기와 같게 읽혔어요. 점수는 글씨가 또렷한지와 칸·모양으로 매겼지만, 도전 성공은 본보기와 같은 문장을 써야 받을 수 있어요.`
        : `본보기와 다른 글을 쓴 것 같아요(쓴 칸의 문장 일치 ${Math.round(result.writtenMatch * 100)}%). 본보기 글자를 보고 같은 문장을 써야 점수를 받아요.`)
        : result.unreadable ? '또박또박 진하게 쓰면 점수를 받을 수 있어요. 아래 고칠 점을 살펴봐요.'
          : result.incomplete ? `아직 ${result.missing.length}칸이 비었어요 · 미완성이에요. 모든 칸을 채워야 도전 성공을 받을 수 있어요.`
            : `90점까지 ${PASS_SCORE - total}점 남았어요. 아래 고칠 점을 살펴봐요.`;
    const rows = [
      ['읽힘', result.parts.read, WEIGHTS.read],
      ['칸 안에 쓰기', result.parts.inside, WEIGHTS.inside],
      ['크기·가운데', result.parts.shape, WEIGHTS.shape],
      ['고른 크기', result.parts.even, WEIGHTS.even],
      ['띄어쓰기·빠짐없이', result.parts.spacing, WEIGHTS.spacing]
    ].map(([label, value, max]) => `<div class="breakdown-row"><b>${label}</b><div class="bar"><span style="width:${Math.round((value / max) * 100)}%"></span></div><span>${Math.round(value)} / ${max}</span></div>`).join('');
    const feedback = feedbackItems(result).map((item) => `<li class="${item.kind}">${escapeHTML(item.text)}</li>`).join('');
    const weak = [...new Set([...result.unread, ...[...result.outside, ...result.small, ...result.offCenter].map((cell) => cell.ch)].filter((character) => /[가-힣]/.test(character)))].slice(0, 12);
    box.innerHTML = `
      <div class="result-hero">
        <div class="score-ring" style="--value:${total};--ring:${ring}"><b>${total}</b><small>/ 100점</small></div>
        <div><span class="eyebrow">${escapeHTML(levelLabel(challenge))} · ${escapeHTML(mode)}</span><h2 id="challengeResultTitle">${title}</h2><p>${escapeHTML(sub)}</p></div>
      </div>
      <div class="breakdown">${rows}</div>
      <ul class="feedback-list">${feedback}</ul>
      <figure class="result-images"><img src="${resultImage}" alt="채점한 칸. 초록 테두리는 잘 쓴 칸, 주황은 고칠 점이 있는 칸, 빨강은 비었거나 비워야 할 칸이에요." /><figcaption class="muted small"><i class="legend good"></i>잘 썼어요 <i class="legend warn"></i>고칠 점 <i class="legend bad"></i>비었어요·비워야 해요</figcaption></figure>
      <div class="challenge-read"><b>읽힌 글 · 빨간 펜 교정</b><p class="recognized-text" data-redpen></p><p class="redpen-note hidden" data-redpen-note></p></div>
      <div class="button-row">
        <button class="btn primary" type="button" data-challenge-again>다시 도전</button>
        ${weak.length ? '<button class="btn soft" type="button" data-challenge-practice>어려운 글자 연습지</button>' : ''}
        ${result.passed && nextChallenge(challenge) ? '<button class="btn soft" type="button" data-challenge-next>다음 단계 도전</button>' : ''}
      </div>
      <details class="score-criteria"><summary>점수는 이렇게 매겨요</summary><ul>
        <li><b>읽힘 40점</b> — 글씨 읽기 엔진이 쓴 글자를 얼마나 또렷하게 읽었는지. 본보기 글자로 읽히면 그 칸은 만점, 다른 글자로 읽히면 엔진이 얼마나 확실하게 읽었는지만큼 받아요. 평균 85% 이상이면 40점이에요.</li>
        <li><b>칸 안에 쓰기 20점</b> — 글씨 획이 칸 안에 들어간 비율(97% 이상이면 만점).</li>
        <li><b>크기·가운데 20점</b> — 칸의 절반 이상 크기로, 칸 가운데에 맞춘 글자 수.</li>
        <li><b>고른 크기 10점</b> — 글자 크기가 서로 비슷한 정도.</li>
        <li><b>띄어쓰기·빠짐없이 10점</b> — 글자 칸은 채우고 ∨ 칸은 비웠는지. ∨ 칸과 본보기가 없는 칸은 비워 두는 게 맞아요.</li>
        <li><b>본보기와 다른 글자</b> — 점수를 깎지 않고, 어느 글자가 무엇으로 읽혔는지 말로 알려 줘요(글씨 읽기 엔진이 잘못 읽을 때도 있어서예요). 다만 쓴 칸의 절반 넘게 다른 글자로 읽히면 다른 문장으로 보고 도전 성공은 주지 않아요.</li>
        <li><b>빈칸</b> — 한 칸이라도 비면 ‘미완성’이라 90점을 넘어도 도전 성공이 아니에요. 본보기 없는 칸에 더 쓴 글자는 점수에 넣지 않아요.</li>
      </ul><p>연습을 돕는 참고 점수예요. 공식 평가 점수가 아니고, 사진 상태나 글씨 읽기 엔진에 따라 몇 점씩 달라질 수 있어요.</p></details>`;
    const readBox = box.querySelector('[data-redpen]');
    if (ocrText) showRedPen(ocrText, redPenTarget || targetTextOf(challenge), readBox, box.querySelector('[data-redpen-note]'));
    else readBox.textContent = '글씨를 읽지 못했어요.';
    box.querySelector('[data-challenge-again]').addEventListener('click', () => {
      if (mode === '화면') {
        board.strokes = [];
        openBoard();
      } else {
        showView('challenge');
        $('.challenge-do').scrollIntoView({ behavior: 'smooth', block: 'start' });
        showToast('도전지에 다시 쓰고 올려 주세요.');
      }
    });
    box.querySelector('[data-challenge-practice]')?.addEventListener('click', () => {
      worksheetType.value = 'weak';
      weakLetters.value = weak.join('、 ');
      showView('worksheet', { scroll: true });
    });
    box.querySelector('[data-challenge-next]')?.addEventListener('click', () => {
      selectChallenge(nextChallenge(challenge).id);
      showView('challenge');
      $('.challenge-do').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    // (2026-12-15, 2.50) 기록 화면의 '검사 기록'에도 남깁니다(도전 기록·배지는 원래대로 따로 있음).
    window.recordCheck?.({ mode: '바른 글씨 도전', text: ocrText || '', score: total, detail: `${levelLabel(challenge)} · ${mode === '화면' ? '화면에 쓰기' : '도전지'} · ${result.passed ? '도전 성공' : result.incomplete ? '미완성' : '도전 중'}`, target: targetTextOf(challenge), image: resultImage, weakCharacters: weak });
  }
  function nextChallenge(challenge) {
    if (challenge.custom) return null;
    return CHALLENGES.find((item) => item.level === challenge.level + 1) || null;
  }

  // ---------- 축하 ----------
  let confettiFrame = 0;
  function celebrate(challenge, result, firstPass) {
    const dialog = $('#celebrationDialog');
    $('#celebrationScore').textContent = String(result.total);
    $('#celebrationTitle').textContent = result.total >= 100 ? '완벽해요! 100점!' : '도전 성공!';
    const next = nextChallenge(challenge);
    $('#celebrationMessage').textContent = result.total >= 97
      ? '글씨 장인이에요! 한 글자 한 글자가 정말 반듯해요.'
      : firstPass
        ? `${levelLabel(challenge)} 배지를 얻었어요!${next ? ` 다음은 ${next.level}단계에 도전해 봐요.` : ' 모든 단계를 해냈어요!'}`
        : '바르고 또박또박한 글씨예요. 정말 멋져요!';
    if (!dialog.open) dialog.showModal();
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) runConfetti();
  }
  function runConfetti() {
    cancelAnimationFrame(confettiFrame);
    const canvas = $('#confettiCanvas');
    const ratio = window.devicePixelRatio || 1;
    canvas.width = window.innerWidth * ratio;
    canvas.height = window.innerHeight * ratio;
    const context = canvas.getContext('2d');
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const colors = ['#2f7d5b', '#e9962e', '#f2c14e', '#e86a5c', '#5aa9e6', '#9b7be0'];
    const pieces = Array.from({ length: 150 }, () => ({
      x: Math.random() * window.innerWidth,
      y: -20 - Math.random() * window.innerHeight * 0.6,
      vx: (Math.random() - 0.5) * 3,
      vy: 2 + Math.random() * 3,
      size: 6 + Math.random() * 7,
      angle: Math.random() * Math.PI,
      spin: (Math.random() - 0.5) * 0.3,
      color: colors[Math.floor(Math.random() * colors.length)]
    }));
    const started = performance.now();
    const step = (now) => {
      const elapsed = now - started;
      context.clearRect(0, 0, window.innerWidth, window.innerHeight);
      pieces.forEach((piece) => {
        piece.x += piece.vx + Math.sin((now + piece.size * 100) / 400) * 0.6;
        piece.y += piece.vy;
        piece.vy += 0.03;
        piece.angle += piece.spin;
        context.save();
        context.translate(piece.x, piece.y);
        context.rotate(piece.angle);
        context.globalAlpha = Math.max(0, 1 - Math.max(0, elapsed - 3200) / 800);
        context.fillStyle = piece.color;
        context.fillRect(-piece.size / 2, -piece.size / 4, piece.size, piece.size / 2);
        context.restore();
      });
      if (elapsed < 4000 && $('#celebrationDialog').open) confettiFrame = requestAnimationFrame(step);
      else context.clearRect(0, 0, window.innerWidth, window.innerHeight);
    };
    confettiFrame = requestAnimationFrame(step);
  }
  $('#celebrationClose').addEventListener('click', () => $('#celebrationDialog').close());
  $('#celebrationDialog').addEventListener('close', () => cancelAnimationFrame(confettiFrame));

  // ---------- 화면에 바로 쓰기 ----------
  const board = {
    dialog: $('#challengeBoardDialog'),
    canvas: $('#challengeBoardCanvas'),
    strokes: [],
    challengeId: null,
    cols: null,
    layout: null,
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    viewTop: 0,
    scrollable: false
  };
  const boardContext = board.canvas.getContext('2d');
  let boardInk = null;
  const BOARD_MIN_CELL_PX = 42;
  const BOARD_LINE_MM = 0.8;

  // 화면이 좁으면 한 줄 칸 수를 줄입니다(6~12칸, 칸 한 변 46px 이상).
  function layoutBoard() {
    const challenge = currentChallenge();
    const rect = board.canvas.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    if (!board.cols || !board.strokes.length) board.cols = Math.max(6, Math.min(12, Math.floor((rect.width - 8) / 46)));
    const rows = wrapRows(challenge.lines, board.cols);
    board.layout = boardLayout(rows, board.cols);
    let scale = Math.min(rect.width / board.layout.width, rect.height / board.layout.height);
    board.scrollable = false;
    if (scale * SHEET.cell < BOARD_MIN_CELL_PX) {
      // 줄이 많아 칸이 너무 작아지면, 칸 크기를 지키고 위아래로 넘겨 가며 씁니다.
      const widthScale = rect.width / board.layout.width;
      scale = Math.min(widthScale, Math.max(scale, BOARD_MIN_CELL_PX / SHEET.cell));
      board.scrollable = board.layout.height * scale > rect.height + 1;
    }
    board.scale = scale;
    board.offsetX = (rect.width - board.layout.width * scale) / 2;
    board.offsetY = board.scrollable ? 0 : Math.max(0, (rect.height - board.layout.height * scale) / 2);
    board.viewTop = Math.max(0, Math.min(board.viewTop, maxViewTop(rect)));
    const ratio = window.devicePixelRatio || 1;
    board.canvas.width = Math.round(rect.width * ratio);
    board.canvas.height = Math.round(rect.height * ratio);
    board.rect = rect;
    updateScrollButtons();
  }
  function maxViewTop(rect = board.canvas.getBoundingClientRect()) {
    return board.scrollable ? Math.max(0, board.layout.height - rect.height / board.scale) : 0;
  }
  function applyBoardTransform() {
    const ratio = window.devicePixelRatio || 1;
    boardContext.setTransform(ratio * board.scale, 0, 0, ratio * board.scale, ratio * board.offsetX, ratio * (board.offsetY - board.viewTop * board.scale));
  }

  // mm 단위로 칸·본보기·획을 그립니다. 채점 이미지(6px/mm)와 화면에 같은 함수를 씁니다.
  function paintBoard(context, layout, strokes, { guides = true } = {}) {
    context.fillStyle = '#fffefa';
    context.fillRect(0, 0, layout.width, layout.height);
    if (guides) {
      layout.rows.forEach((row, rowIndex) => {
        const top = layout.cellTop(rowIndex);
        for (let column = 0; column < layout.cols; column += 1) {
          const left = layout.gridX + column * layout.cell;
          const cell = row[column];
          if (cell) {
            context.fillStyle = cell.type === 'space' ? '#9fcfad' : '#8dbf9c';
            context.font = `500 ${cell.type === 'space' ? 4 : 5}px 'Noto Sans KR', sans-serif`;
            context.textAlign = 'center';
            context.textBaseline = 'middle';
            context.fillText(cell.type === 'space' ? '∨' : cell.ch, left + layout.cell / 2, top - SHEET.modelH / 2);
          }
          context.fillStyle = cell ? '#ffffff' : '#f6f8f4';
          context.fillRect(left, top, layout.cell, layout.cell);
          context.strokeStyle = '#dcebe0';
          context.lineWidth = 0.18;
          context.setLineDash([0.8, 0.8]);
          context.beginPath();
          context.moveTo(left + layout.cell / 2, top);
          context.lineTo(left + layout.cell / 2, top + layout.cell);
          context.moveTo(left, top + layout.cell / 2);
          context.lineTo(left + layout.cell, top + layout.cell / 2);
          context.stroke();
          context.setLineDash([]);
          context.strokeStyle = '#a9cdb1';
          context.lineWidth = 0.32;
          context.strokeRect(left, top, layout.cell, layout.cell);
        }
      });
    }
    strokes.forEach((stroke) => paintStroke(context, stroke));
  }
  function paintStroke(context, stroke, from = 1) {
    if (!stroke?.length) return;
    context.strokeStyle = '#1f2b24';
    context.lineCap = 'round';
    context.lineJoin = 'round';
    if (stroke.length === 1) {
      context.fillStyle = '#1f2b24';
      context.beginPath();
      context.arc(stroke[0].x, stroke[0].y, strokeWidth(BOARD_LINE_MM, stroke[0]) / 2, 0, Math.PI * 2);
      context.fill();
      return;
    }
    for (let index = Math.max(1, from); index < stroke.length; index += 1) {
      context.lineWidth = strokeWidth(BOARD_LINE_MM, stroke[index]);
      context.beginPath();
      context.moveTo(stroke[index - 1].x, stroke[index - 1].y);
      context.lineTo(stroke[index].x, stroke[index].y);
      context.stroke();
    }
  }
  function drawBoard() {
    if (!board.layout) return;
    boardContext.setTransform(1, 0, 0, 1, 0, 0);
    boardContext.fillStyle = '#f3f5f0';
    boardContext.fillRect(0, 0, board.canvas.width, board.canvas.height);
    applyBoardTransform();
    paintBoard(boardContext, board.layout, board.strokes);
    (boardInk?.live() || []).forEach((stroke) => paintStroke(boardContext, stroke));
  }

  function boardPoint(event) {
    const rect = board.canvas.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left - board.offsetX) / board.scale,
      y: (event.clientY - rect.top - board.offsetY) / board.scale + board.viewTop
    };
  }
  function eraseOnBoard(event) {
    const before = board.strokes.length;
    board.strokes = strokesAfterErase(board.strokes, boardPoint(event), 3, 3);
    if (board.strokes.length !== before) drawBoard();
  }
  // 손바닥·받친 손 거르기는 ink-guard.js가 합니다(쓰기 판·칸 연습과 같은 규칙).
  boardInk = InkGuard.attach(board.canvas, {
    ready: () => Boolean(board.layout),
    allow: allowPointer,
    point: (event) => withPressure(boardPoint(event), event),
    draw(points, from) {
      applyBoardTransform();
      paintStroke(boardContext, points, from === 0 ? 1 : from);
    },
    redraw: drawBoard,
    commit: (points) => board.strokes.push(points),
    erase: eraseOnBoard
  });

  // 줄이 많을 때 위아래로 넘기기(마우스 휠 · 버튼)
  board.canvas.addEventListener('wheel', (event) => {
    if (!board.scrollable) return;
    event.preventDefault();
    scrollBoard(event.deltaY / board.scale);
  }, { passive: false });
  function scrollBoard(deltaMm) {
    board.viewTop = Math.max(0, Math.min(maxViewTop(), board.viewTop + deltaMm));
    drawBoard();
    updateScrollButtons();
  }
  const scrollButtons = (() => {
    const group = document.querySelector('#challengeBoardDialog .board-foot .tool-group');
    const make = (label, text, delta) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'btn soft hidden';
      button.setAttribute('aria-label', label);
      button.textContent = text;
      button.addEventListener('click', () => scrollBoard(delta()));
      group.prepend(button);
      return button;
    };
    const down = make('아래 줄 보기', '▼ 아래 줄', () => SHEET.rowPitch * 2);
    const up = make('위 줄 보기', '▲ 위 줄', () => -SHEET.rowPitch * 2);
    return { up, down };
  })();
  function updateScrollButtons() {
    scrollButtons.up.classList.toggle('hidden', !board.scrollable);
    scrollButtons.down.classList.toggle('hidden', !board.scrollable);
    scrollButtons.up.disabled = board.viewTop <= 0.5;
    scrollButtons.down.disabled = board.viewTop >= maxViewTop() - 0.5;
  }

  function openBoard() {
    const challenge = currentChallenge();
    if (board.challengeId !== challenge.id) {
      board.strokes = [];
      board.cols = null;
      board.viewTop = 0;
      board.challengeId = challenge.id;
    }
    $('#challengeBoardTitle').textContent = `${levelLabel(challenge)} — 바로 쓰기`;
    if (!board.dialog.open) board.dialog.showModal();
    requestAnimationFrame(() => {
      layoutBoard();
      drawBoard();
    });
  }
  $('#challengeStartBoard').addEventListener('click', openBoard);
  $('#challengeBoardClose').addEventListener('click', () => board.dialog.close());
  board.dialog.addEventListener('close', () => boardInk.reset());
  $('#challengeBoardUndo').addEventListener('click', () => {
    board.strokes.pop();
    drawBoard();
  });
  $('#challengeBoardClear').addEventListener('click', () => {
    board.strokes = [];
    board.cols = null;
    layoutBoard();
    drawBoard();
  });
  let boardResizeTimer = 0;
  window.addEventListener('resize', () => {
    if (!board.dialog.open) return;
    clearTimeout(boardResizeTimer);
    boardResizeTimer = setTimeout(() => { layoutBoard(); drawBoard(); }, 120);
  });

  $('#challengeBoardSubmit').addEventListener('click', () => {
    if (!board.strokes.length) return showToast('칸에 글씨를 먼저 써 주세요.');
    const challenge = currentChallenge();
    const layout = board.layout;
    // 채점용: 같은 칸 배치로 6px/mm 이미지에 획만 그립니다.
    const ink = document.createElement('canvas');
    ink.width = Math.round(layout.width * PX_PER_MM);
    ink.height = Math.round(layout.height * PX_PER_MM);
    const inkContext = ink.getContext('2d', { willReadFrequently: true });
    inkContext.setTransform(PX_PER_MM, 0, 0, PX_PER_MM, 0, 0);
    paintBoard(inkContext, layout, board.strokes, { guides: false });
    const imageData = inkContext.getImageData(0, 0, ink.width, ink.height);
    // 결과 그림: 칸과 본보기까지 그린 이미지
    const base = document.createElement('canvas');
    base.width = ink.width;
    base.height = ink.height;
    const baseContext = base.getContext('2d');
    baseContext.setTransform(PX_PER_MM, 0, 0, PX_PER_MM, 0, 0);
    paintBoard(baseContext, layout, board.strokes);
    board.dialog.close();
    window.showResult?.('challenge', { from: 'challenge', image: base.toDataURL('image/png'), label: '바른 글씨 도전 · 화면에 쓰기', figureTitle: '쓴 칸' });
    showProgress('채점하는 중이에요…');
    runGrade(() => gradeInk({ challenge, layout, imageData, adaptive: false, mode: '화면', baseImage: base }));
  });

  // ---------- 배지(기록 화면)·보고서 ----------
  function renderBadges() {
    const grid = $('#challengeBadges');
    if (!grid) return;
    const records = loadRecords();
    const badges = CHALLENGES.map((challenge) => {
      const record = records[challenge.id];
      const badge = document.createElement('div');
      badge.className = `badge${record?.passed ? ' passed' : ''}`;
      const icon = document.createElement('span');
      icon.className = 'badge-icon';
      icon.setAttribute('aria-hidden', 'true');
      icon.textContent = '🏅';
      const title = document.createElement('b');
      title.textContent = `${challenge.level}단계 · ${challenge.title}`;
      const detail = document.createElement('small');
      detail.textContent = record ? `최고 ${record.best}점 · ${record.passed ? '도전 성공' : `${record.attempts}번 도전 중`}` : '아직 도전 전';
      badge.append(icon, title, detail);
      return badge;
    });
    const customs = Object.values(records).filter((record) => record.custom);
    if (customs.length) {
      const badge = document.createElement('div');
      badge.className = `badge${customs.some((record) => record.passed) ? ' passed' : ''}`;
      badge.innerHTML = '<span class="badge-icon" aria-hidden="true">✍️</span><b>내 문장 도전</b>';
      const detail = document.createElement('small');
      detail.textContent = `${customs.length}개 문장 · 성공 ${customs.filter((record) => record.passed).length}개`;
      badge.append(detail);
      badges.push(badge);
    }
    grid.replaceChildren(...badges);
  }

  // app.js의 보고서에 들어갈 도전 기록
  window.challengeReportHTML = () => {
    const records = loadRecords();
    const entries = Object.entries(records).sort((a, b) => (a[1].custom - b[1].custom) || ((a[1].level || 0) - (b[1].level || 0)));
    if (!entries.length) return '<section class="report-section"><h4>바른 글씨 도전</h4><p>아직 도전 기록이 없어요. ‘도전’ 화면에서 90점에 도전해 보세요.</p></section>';
    const passed = entries.filter(([, record]) => record.passed).length;
    const list = entries.map(([, record]) => `<li>${record.custom ? '내 문장' : `${record.level}단계`} · ${escapeHTML(record.title || '')} — 최고 ${Number(record.best) || 0}점 · ${Number(record.attempts) || 0}번 도전${record.passed ? ' · <b>도전 성공</b>' : ''}</li>`).join('');
    const best = entries.filter(([, record]) => record.passed && record.bestImage).slice(-1)[0]?.[1];
    return `<section class="report-section"><h4>바른 글씨 도전 · 성공 ${passed}개</h4><ul>${list}</ul>${best ? safeReportImage(best.bestImage, '가장 최근에 성공한 도전 글씨') : ''}</section>`;
  };
  window.renderChallengeBadges = renderBadges;
  window.onChallengeViewShown = () => {
    renderList();
    renderTarget();
  };

  // 시험·점검용(브라우저 콘솔에서 호출)
  window.ChallengeEngine = {
    SHEET, PX_PER_MM, CHALLENGES, WEIGHTS, LIMITS, MIN_INK, PASS_SCORE, wrapRows, sheetRows, sheetLayout, boardLayout, inkMask, analyzeCells, buildOcrCanvas, scoreChallenge, detectMarkers, chooseOrientation, rectifyScan, challengeFromHeader,
    isChallengeSheet, buildSheetHTML, gradeScan: (source, options) => runGrade(() => gradeScan(source, options)), paintBoard, board, openBoard,
    // 연습지 사진 검사(worksheet-scan.js)가 같은 사진 처리 도구를 씁니다.
    tools: { solveHomography, project, imageToData, loadImageElement, grayAndChroma, imageDataToCanvas, readFile, feedbackItems, cellType, readCells, readTextOf, targetTextOfCells }
  };

  if (customText) $('#challengeCustomText').value = customText.replace(/\n/g, ' ');
  renderList();
  renderTarget();
  renderBadges();
})();
