// 또박또박 — 다 쓴 연습지 사진 검사 (2026-12-14, HANDOFF 2.37)
// 사각 칸 공책·따라 쓰기 연습지에는 네 모서리 검은 네모와 맨 위 번호 띠가 찍혀 있습니다(app.js WorksheetCode).
// 1) 네모 네 개로 종이를 반듯하게 펴고 2) 번호 띠로 종류·칸 크기·연습할 내용·쪽을 알아낸 뒤 3) 칸마다 글씨를 살핍니다.
// 정한 규칙(2.37):
//  · 빈칸·빈 줄은 세지 않고, 쓴 칸만 봅니다.
//  · 사각 칸: 연습할 글을 몇 번 썼는지 한 번씩 따로 재고(바르게 쓴 횟수·가장 잘 쓴 것·평균), 다른 글은 따로 보여 줍니다.
//  · 따라 쓰기: 혼자 쓰는 줄(묶음의 두 번째 줄)을 줄마다 도전과 같은 기준으로 잽니다.
//  · 연습할 글과 많이 다르면(문장 일치 50% 아래) 점수에 넣지 않고 '연습할 내용과 다른 글'로 따로 알려 줍니다.
// app.js(WorksheetSpec, recognizeImageWithProvider, characterErrorRate, showToast, showView, escapeHTML)와
// challenge.js(ChallengeEngine)의 함수를 함께 씁니다. 두 파일 뒤에 불러와야 합니다.
(() => {
  const E = window.ChallengeEngine;
  const Spec = window.WorksheetSpec;
  if (!E || !Spec) return;
  const { solveHomography, project, imageToData, loadImageElement, grayAndChroma, imageDataToCanvas, readFile, cellType } = E.tools;
  const PX = E.PX_PER_MM;
  const { WEIGHTS, LIMITS, MIN_INK } = E;
  const REGION = { x0: 10, y0: 40, x1: 200, y1: 284 }; // 칸이 있는 쪽 몸통(mm)
  const clamp01 = (value) => Math.max(0, Math.min(1, value));
  const $ = (selector) => document.querySelector(selector);
  const isHangul = (character) => /[가-힣]/.test(character);
  const hangulOnly = (text) => Array.from(String(text || '')).filter(isHangul);
  let busy = false;
  let state = null; // 마지막으로 찾은 연습지(내용을 바꿔 다시 검사할 때 씁니다)

  // ---------- 1. 네모 찾기 + 번호 띠 읽기 ----------
  function sampleMean(gray, width, height, h, x0, y0, x1, y1) {
    let sum = 0;
    let count = 0;
    for (let i = 0; i < 4; i += 1) {
      for (let j = 0; j < 5; j += 1) {
        const [u, v] = project(h, x0 + ((x1 - x0) * (i + 0.5)) / 4, y0 + ((y1 - y0) * (j + 0.5)) / 5);
        if (!(u >= 0 && v >= 0 && u < width && v < height)) return null;
        sum += gray[Math.floor(v) * width + Math.floor(u)];
        count += 1;
      }
    }
    return sum / count;
  }
  // 비트마다 왼쪽·오른쪽 반 칸의 밝기를 견줍니다. 모든 비트에서 두 반 칸이 뚜렷하게 달라야 번호 띠로 인정합니다
  // (그래야 도전지나 다른 종이를 연습지로 잘못 알지 않습니다). 마지막 5비트는 CRC 검사 값입니다.
  function readStrip(gray, width, height, h) {
    const { x, y, half, height: barHeight } = Spec.code.strip;
    const pairs = [];
    for (let index = 0; index < 30; index += 1) {
      const left = x + index * 2 * half;
      const a = sampleMean(gray, width, height, h, left + half * 0.25, y + barHeight * 0.25, left + half * 0.75, y + barHeight * 0.75);
      const b = sampleMean(gray, width, height, h, left + half * 1.25, y + barHeight * 0.25, left + half * 1.75, y + barHeight * 0.75);
      if (a === null || b === null) return null;
      pairs.push([a, b]);
    }
    const dark = pairs.reduce((sum, [a, b]) => sum + Math.min(a, b), 0) / pairs.length;
    const light = pairs.reduce((sum, [a, b]) => sum + Math.max(a, b), 0) / pairs.length;
    const range = light - dark;
    if (range < 35 || pairs.some(([a, b]) => Math.abs(a - b) < range * 0.4)) return null;
    return Spec.code.decode(pairs.map(([a, b]) => (a < b ? 1 : 0)));
  }
  async function locate(source) {
    const image = await loadImageElement(source);
    const small = imageToData(image, 1200);
    const found = E.detectMarkers(small);
    if (!found) return null;
    const full = imageToData(image, 2600);
    const factor = full.width / small.width;
    const points = found.map((point) => ({ x: point.x * factor, y: point.y * factor }));
    const { gray } = grayAndChroma(full);
    const mm = Spec.code.marker.centers;
    const expected = (mm[1][0] - mm[0][0]) / (mm[3][1] - mm[0][1]);
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
    // 종이를 거꾸로·옆으로 찍어도 되도록 네 방향을 모두 해 보고, 번호 띠가 바르게 읽히는 방향을 고릅니다.
    for (let shift = 0; shift < 4; shift += 1) {
      const corners = [0, 1, 2, 3].map((index) => points[(index + shift) % 4]);
      const ratio = (distance(corners[0], corners[1]) + distance(corners[2], corners[3])) / (distance(corners[1], corners[2]) + distance(corners[3], corners[0]));
      if (ratio < expected * 0.7 || ratio > expected * 1.35) continue;
      const h = solveHomography(mm, corners.map((point) => [point.x, point.y]));
      if (!h) continue;
      const values = readStrip(gray, full.width, full.height, h);
      if (!values) continue;
      const [ax, ay] = project(h, mm[0][0], mm[0][1]);
      const [bx, by] = project(h, mm[1][0], mm[1][1]);
      return { values, h, full, pxPerMm: Math.hypot(bx - ax, by - ay) / (mm[1][0] - mm[0][0]) };
    }
    return null;
  }
  // 빠른 확인: 이 사진이 번호 띠가 있는 연습지인가요? (쓰기 화면·도전 화면에서 올린 사진을 이리로 보낼 때 씁니다.)
  async function identify(source) {
    try {
      return await locate(source);
    } catch {
      return null;
    }
  }

  // ---------- 2. 쪽 몸통을 6px/mm로 펴기 ----------
  function warpRegion(source, h) {
    const width = Math.round((REGION.x1 - REGION.x0) * PX);
    const height = Math.round((REGION.y1 - REGION.y0) * PX);
    const output = new ImageData(width, height);
    const { data } = source;
    const sourceWidth = source.width;
    const sourceHeight = source.height;
    for (let y = 0; y < height; y += 1) {
      const mmY = REGION.y0 + (y + 0.5) / PX;
      for (let x = 0; x < width; x += 1) {
        const [u, v] = project(h, REGION.x0 + (x + 0.5) / PX, mmY);
        const offset = (y * width + x) * 4;
        output.data[offset + 3] = 255;
        if (!(u >= 0 && v >= 0 && u < sourceWidth - 1 && v < sourceHeight - 1)) {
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

  // 펴진 이미지 안의 칸 위치(mm). analyzeCells가 쓰는 모양으로 만듭니다.
  function buildLayout(values, text) {
    if (values.kindName === 'square') {
      const geometry = Spec.squareGeometry(values.level, values.box + 14);
      const tops = geometry.rowTops.map((top) => top - REGION.y0);
      const cell = geometry.cell;
      return {
        kind: 'square',
        cols: geometry.columns,
        cell,
        gridX: geometry.gridX - REGION.x0,
        rows: tops.map(() => []),
        cellTop: (row) => tops[row],
        // 줄 사이가 붙어 있어 가장 가까운 줄로 나눕니다. 칸 둘레 바깥(위의 크기 안내 글, 아래 꼬리말)은 버립니다.
        // 안내 글은 칸 위 1.5mm부터 있어, 그보다 넓게 받으면 '2단계 칸 · 한 칸…'이 첫 줄 글씨로 읽힙니다.
        rowAt: (y) => {
          const margin = Math.min(0.15 * cell, 1.5);
          if (y < tops[0] - margin || y > tops[tops.length - 1] + cell + margin) return -1;
          return Math.max(0, Math.min(tops.length - 1, Math.floor((y - tops[0]) / cell)));
        }
      };
    }
    const geometry = Spec.traceGeometry(text, values.page);
    const tops = geometry.rows.map((row) => row.top - REGION.y0);
    const cell = geometry.cell;
    return {
      kind: 'trace',
      cols: geometry.columns,
      cell,
      gridX: geometry.gridX - REGION.x0,
      pageCount: geometry.pageCount,
      rowInfo: geometry.rows,
      rows: geometry.rows.map((row) => row.characters.map((character) => ({ ch: character, type: cellType(character) }))),
      cellTop: (row) => tops[row],
      // 혼자 쓰는 줄만 봅니다. 바로 위 따라 쓰는 줄(연한 본보기 글자 위에 쓴 획)과 아래 묶음의 진한 위 선(칸 아래 0.66mm)은 세지 않습니다.
      rowAt: (y) => tops.findIndex((top) => y >= top - 0.15 * cell && y <= top + cell + 0.4)
    };
  }

  // ---------- 3. 줄마다 글씨 읽기 ----------
  // 쓴 줄만 골라, 칸의 획만 깨끗한 바탕에 옮겨 줄 사이를 넉넉히 띄운 뒤 한 번에 읽고, 글자 상자의 높이로 줄을 나눕니다.
  async function readRows(analysis, layout, width, rowIndexes, onProgress) {
    const cellPx = layout.cell * PX;
    const pad = Math.round(0.3 * cellPx);
    const lineHeight = Math.round(1.6 * cellPx);
    const gap = Math.round(0.9 * cellPx);
    const sourceLeft = Math.round(layout.gridX * PX) - pad;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(layout.cols * cellPx) + pad * 4;
    canvas.height = rowIndexes.length * (lineHeight + gap) + pad * 2;
    const context = canvas.getContext('2d');
    const image = context.createImageData(canvas.width, canvas.height);
    image.data.fill(255);
    rowIndexes.forEach((rowIndex, line) => {
      const sourceTop = Math.round(layout.cellTop(rowIndex) * PX) - pad;
      const targetTop = pad + line * (lineHeight + gap) + Math.round(0.3 * cellPx);
      analysis.cells[rowIndex].forEach((cell) => cell.comps.forEach((component) => {
        for (let k = component.start; k < component.end; k += 1) {
          const index = analysis.order[k];
          const x = index % width;
          const y = (index - x) / width;
          const tx = x - sourceLeft + pad;
          const ty = y - sourceTop + targetTop - pad;
          if (tx < 0 || ty < 0 || tx >= canvas.width || ty >= canvas.height) continue;
          const offset = (ty * canvas.width + tx) * 4;
          image.data[offset] = 20;
          image.data[offset + 1] = 20;
          image.data[offset + 2] = 20;
        }
      }));
    });
    context.putImageData(image, 0, 0);
    const ocr = await recognizeImageWithProvider(canvas.toDataURL('image/png'), 'paddle', onProgress, { photoCrop: false, removeGuides: false });
    const lines = rowIndexes.map(() => []);
    const scale = ocr.imageSize?.height ? canvas.height / ocr.imageSize.height : 1;
    (ocr.words || []).forEach((word) => {
      if (!Array.isArray(word.poly) || !word.poly.length) {
        lines[0]?.push({ text: word.text, x: 0 });
        return;
      }
      const ys = word.poly.map((point) => point[1]);
      const xs = word.poly.map((point) => point[0]);
      const cy = ((Math.min(...ys) + Math.max(...ys)) / 2) * scale;
      const line = Math.max(0, Math.min(rowIndexes.length - 1, Math.floor((cy - pad) / (lineHeight + gap))));
      lines[line].push({ text: word.text, x: Math.min(...xs) });
    });
    return lines.map((words) => words.sort((a, b) => a.x - b.x).map((word) => word.text).join(' ').trim());
  }

  // ---------- 4. 모양 점수(도전과 같은 기준) ----------
  function shapeParts(cells) {
    const written = cells.filter((cell) => cell.box);
    const inkTotal = written.reduce((sum, cell) => sum + cell.ink, 0);
    const insideRatio = inkTotal ? written.reduce((sum, cell) => sum + cell.inside, 0) / inkTotal : 0;
    const centered = written.filter((cell) => Math.abs(cell.dx) <= LIMITS.maxOffset && Math.abs(cell.dy) <= LIMITS.maxOffset);
    const sized = written.filter((cell) => cell.size >= LIMITS.minSize && cell.size <= LIMITS.maxSize);
    let variation = null;
    if (written.length >= 2) {
      const mean = written.reduce((sum, cell) => sum + cell.size, 0) / written.length;
      const deviation = Math.sqrt(written.reduce((sum, cell) => sum + (cell.size - mean) ** 2, 0) / written.length);
      variation = mean ? deviation / mean : 0;
    }
    return {
      inside: written.length ? WEIGHTS.inside * clamp01((insideRatio - 0.75) / 0.22) : 0,
      shape: written.length ? (WEIGHTS.shape / 2) * (centered.length / written.length) + (WEIGHTS.shape / 2) * (sized.length / written.length) : 0,
      even: variation === null ? (written.length ? WEIGHTS.even : 0) : WEIGHTS.even * clamp01((0.4 - variation) / 0.28),
      outside: written.filter((cell) => cell.overflow > LIMITS.maxOverflow),
      small: written.filter((cell) => cell.size < LIMITS.minSize),
      offCenter: written.filter((cell) => !(Math.abs(cell.dx) <= LIMITS.maxOffset && Math.abs(cell.dy) <= LIMITS.maxOffset))
    };
  }

  // ---------- 5. 사각 칸: 몇 번 썼는지 나누기 ----------
  // 읽힌 글자를 칸에 하나씩 짝지어 늘어놓습니다(줄 순서대로). 마침표처럼 작은 칸은 글자에서 뺍니다.
  function letterSequence(analysis, layout, rowIndexes, lineTexts) {
    const sequence = [];
    rowIndexes.forEach((rowIndex, line) => {
      const cells = analysis.cells[rowIndex];
      const letters = cells.filter((cell) => cell.ink >= MIN_INK && cell.box && cell.size >= 0.3);
      const characters = hangulOnly(lineTexts[line]);
      if (!letters.length || !characters.length) return;
      characters.forEach((character, index) => {
        const cell = characters.length === letters.length ? letters[index]
          : letters[Math.min(letters.length - 1, Math.round((index * (letters.length - 1)) / Math.max(1, characters.length - 1)))];
        sequence.push({ ch: character, cell, row: rowIndex });
      });
    });
    return sequence;
  }
  function targetInfo(text) {
    const characters = [];
    const spaceAfter = [];
    let pendingSpace = false;
    Array.from(String(text || '')).forEach((character) => {
      if (isHangul(character)) {
        if (characters.length && pendingSpace) spaceAfter[characters.length - 1] = true;
        characters.push(character);
        spaceAfter.push(false);
        pendingSpace = false;
      } else if (/\s/.test(character)) pendingSpace = true;
    });
    return { characters, spaceAfter };
  }
  // 학생이 쓴 글자 줄(S)을 '연습할 글(T)을 처음부터 다시 쓰기'의 이어짐으로 맞춥니다.
  // 한 번 쓰기 = T의 앞부분을 비슷하게 베낀 구간(빠진 글자·틀린 글자·더 쓴 글자는 1점씩),
  // 그 밖의 글자는 '다른 글'(0.7점). 새로 쓰기 시작할 때 1.5점이라 두 글자 넘게 맞아야 한 번으로 셉니다.
  function alignRepetitions(sequence, target) {
    const n = sequence.length;
    const m = target.length;
    const JUNK = m + 1;
    const width = m + 2;
    const INF = 1e9;
    const START = 1.5;
    const JUNK_COST = 0.7;
    const cost = new Float64Array((n + 1) * width).fill(INF);
    const from = new Int32Array((n + 1) * width).fill(-1);
    const op = new Uint8Array((n + 1) * width); // 1 시작, 2 맞음, 3 틀림, 4 더 씀, 5 빠짐, 6 다른 글
    const relax = (key, value, previous, kind) => {
      if (value < cost[key] - 1e-9) {
        cost[key] = value;
        from[key] = previous;
        op[key] = kind;
      }
    };
    cost[JUNK] = 0;
    for (let i = 0; i <= n; i += 1) {
      const base = i * width;
      let best = INF;
      let bestState = -1;
      for (let s = 1; s < width; s += 1) if (cost[base + s] < best) { best = cost[base + s]; bestState = s; }
      if (bestState >= 0) relax(base, best + START, base + bestState, 1);
      for (let j = 0; j < m; j += 1) if (cost[base + j] < INF) relax(base + j + 1, cost[base + j] + 1, base + j, 5);
      if (i === n) break;
      const next = base + width;
      const character = sequence[i]; // 글자 하나(문자열)
      for (let s = 0; s < width; s += 1) {
        const value = cost[base + s];
        if (value >= INF) continue;
        relax(next + JUNK, value + JUNK_COST, base + s, 6);
        if (s < m) relax(next + s + 1, value + (character === target[s] ? 0 : 1), base + s, character === target[s] ? 2 : 3);
        if (s > 0 && s <= m) relax(next + s, value + 1, base + s, 4);
      }
    }
    let key = n * width;
    for (let s = 1; s < width; s += 1) if (cost[n * width + s] < cost[key]) key = n * width + s;
    const steps = [];
    while (from[key] >= 0) {
      steps.push({ key, kind: op[key], previous: from[key] });
      key = from[key];
    }
    steps.reverse();
    const repetitions = [];
    const junk = [];
    let current = null;
    steps.forEach(({ key: stepKey, kind, previous }) => {
      const i = Math.floor(stepKey / width);
      const s = stepKey % width;
      const previousState = previous % width;
      if (kind === 1) {
        current = { items: [], match: 0, sub: 0, ins: 0, del: 0, end: 0 };
        repetitions.push(current);
      } else if (kind === 6) {
        current = null;
        junk.push(i - 1);
      } else if (current) {
        if (kind === 2 || kind === 3) current.items.push({ index: i - 1, j: previousState });
        if (kind === 4) current.items.push({ index: i - 1, j: null });
        if (kind === 2) current.match += 1;
        if (kind === 3) current.sub += 1;
        if (kind === 4) current.ins += 1;
        if (kind === 5) current.del += 1;
        current.end = Math.max(current.end, s);
      }
    });
    return { repetitions: repetitions.filter((repetition) => repetition.items.length), junk };
  }
  function gapBetween(cells, a, b) {
    if (a.r !== b.r) return null;
    let empty = 0;
    for (let column = Math.min(a.c, b.c) + 1; column < Math.max(a.c, b.c); column += 1) if (cells[a.r][column].ink < MIN_INK) empty += 1;
    return empty;
  }
  function squareResult(analysis, layout, rowIndexes, lineTexts, text) {
    const sequence = letterSequence(analysis, layout, rowIndexes, lineTexts);
    const { characters: target, spaceAfter } = targetInfo(text);
    const writtenCells = analysis.cells.flat().filter((cell) => cell.ink >= MIN_INK);
    if (!target.length) {
      // 연습할 내용이 없는 연습지: 문장은 견주지 않고 줄마다 모양만 봅니다.
      const rows = rowIndexes.map((rowIndex, line) => {
        const cells = analysis.cells[rowIndex].filter((cell) => cell.ink >= MIN_INK);
        const parts = shapeParts(cells);
        return { label: `${rowIndex + 1}째 줄`, text: lineTexts[line], cells, parts, total: Math.round(((parts.inside + parts.shape + parts.even) / (WEIGHTS.inside + WEIGHTS.shape + WEIGHTS.even)) * 100), correct: null };
      });
      return { mode: 'free', units: rows, junkRuns: [], writtenCells };
    }
    const { repetitions, junk } = alignRepetitions(sequence.map((item) => item.ch), target);
    const m = target.length;
    const units = repetitions.map((repetition, index) => {
      const items = repetition.items.map((item) => ({ ...item, entry: sequence[item.index] }));
      const cells = [...new Set(items.map((item) => item.entry.cell))];
      const tolerance = Math.floor(m * 0.12);
      const complete = m - repetition.end <= tolerance;
      const errors = repetition.sub + repetition.ins + repetition.del + (complete ? m - repetition.end : 0);
      const match = clamp01(1 - errors / Math.max(1, complete ? m : repetition.end));
      const coverage = repetition.end / m;
      // 띄어쓰기: 같은 줄에서 이어 쓴 두 글자 사이에 빈칸이 있어야 할 곳(✓)과 없어야 할 곳을 봅니다.
      let spacingNeeded = 0;
      let spacingRight = 0;
      for (let k = 1; k < items.length; k += 1) {
        const a = items[k - 1];
        const b = items[k];
        if (a.j === null || b.j !== a.j + 1) continue;
        const gap = gapBetween(analysis.cells, a.entry.cell, b.entry.cell);
        if (gap === null) continue;
        spacingNeeded += 1;
        if (spaceAfter[a.j] ? gap >= 1 : gap === 0) spacingRight += 1;
      }
      const parts = shapeParts(cells);
      const matchFactor = clamp01((match - 0.4) / 0.5);
      const read = WEIGHTS.read * match * (complete ? 1 : coverage);
      const spacing = spacingNeeded ? WEIGHTS.spacing * (spacingRight / spacingNeeded) : WEIGHTS.spacing;
      const total = Math.round(read + (parts.inside + parts.shape + parts.even + spacing) * matchFactor);
      return {
        label: `${index + 1}번째`,
        // 같은 줄에서 칸을 비운 곳은 띄어서 보여 줍니다.
        text: items.map((item, k) => (k && gapBetween(analysis.cells, items[k - 1].entry.cell, item.entry.cell) > 0 ? ' ' : '') + item.entry.ch).join(''),
        cells,
        parts,
        total,
        complete,
        coverage,
        match,
        correct: complete && match >= 0.85,
        spacingWrong: spacingNeeded - spacingRight,
        startRow: items[0].entry.row
      };
    });
    // 다른 글: 이어진 글자끼리 묶고, 칸을 비운 곳·줄 바뀐 곳은 띄어서 보여 줍니다.
    const junkRuns = [];
    let run = null;
    junk.forEach((index) => {
      const entry = sequence[index];
      if (run && run.last === index - 1) {
        const gap = gapBetween(analysis.cells, sequence[index - 1].cell, entry.cell);
        run.text += gap === 0 ? entry.ch : ` ${entry.ch}`;
        run.cells.push(entry.cell);
      } else {
        run = { text: entry.ch, cells: [entry.cell] };
        junkRuns.push(run);
      }
      run.last = index;
    });
    return { mode: 'repeat', units, junkRuns, writtenCells, unreadCount: writtenCells.filter((cell) => cell.size >= 0.3 && !sequence.some((entry) => entry.cell === cell)).length };
  }

  // ---------- 6. 따라 쓰기: 혼자 쓰는 줄마다 ----------
  function traceResult(analysis, layout, rowIndexes, lineTexts) {
    const units = [];
    const junkRuns = [];
    rowIndexes.forEach((rowIndex, line) => {
      const rowCells = analysis.cells[rowIndex];
      const targetText = layout.rows[rowIndex].map((cell) => cell.ch).join('').trim();
      const result = E.scoreChallenge({ cells: [rowCells] }, lineTexts[line], targetText);
      const info = layout.rowInfo[rowIndex];
      const unit = {
        label: `${rowIndex + 1}째 줄${info.own ? '' : ' (이어 둔 연습 문장)'}`,
        target: targetText,
        text: lineTexts[line],
        cells: rowCells.filter((cell) => cell.ink >= MIN_INK),
        parts: { inside: result.parts.inside, shape: result.parts.shape, even: result.parts.even, outside: result.outside, small: result.small, offCenter: result.offCenter },
        total: result.total,
        complete: !result.incomplete,
        missing: result.missing.length,
        extra: result.extra.length,
        match: result.writtenMatch,
        correct: !result.incomplete && result.writtenMatch >= 0.85,
        spacingWrong: result.filledSpaces.length,
        result
      };
      if (result.offTarget) junkRuns.push({ text: lineTexts[line] || '(읽지 못함)', cells: unit.cells, label: unit.label });
      else units.push(unit);
    });
    return { mode: 'rows', units, junkRuns, writtenCells: analysis.cells.flat().filter((cell) => cell.ink >= MIN_INK) };
  }

  // ---------- 7. 결과 그리기 ----------
  function annotate(warped, layout, report) {
    const base = imageDataToCanvas(warped);
    const top = Math.max(0, Math.round((layout.cellTop(0) - 4) * PX));
    const bottom = Math.min(base.height, Math.round((layout.cellTop(layout.rows.length - 1) + layout.cell + 4) * PX));
    const scale = Math.min(1, 900 / base.width);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(base.width * scale);
    canvas.height = Math.round((bottom - top) * scale);
    const context = canvas.getContext('2d');
    context.drawImage(base, 0, top, base.width, bottom - top, 0, 0, canvas.width, canvas.height);
    const box = (cell, color, dashed = false) => {
      const x = (layout.gridX + cell.c * layout.cell) * PX * scale;
      const y = (layout.cellTop(cell.r) * PX - top) * scale;
      const size = layout.cell * PX * scale;
      context.save();
      context.strokeStyle = color;
      context.lineWidth = Math.max(2, size * 0.06);
      if (dashed) context.setLineDash([size * 0.15, size * 0.1]);
      context.strokeRect(x + 2, y + 2, size - 4, size - 4);
      context.restore();
    };
    report.junkRuns.forEach((run) => run.cells.forEach((cell) => box(cell, '#d64541', true)));
    report.units.forEach((unit, index) => {
      const warn = new Set([...unit.parts.outside, ...unit.parts.small, ...unit.parts.offCenter]);
      unit.cells.forEach((cell) => box(cell, unit.correct === false ? '#ef9a1f' : warn.has(cell) ? '#ef9a1f' : '#2f9e66'));
      const first = unit.cells[0];
      if (!first || report.mode === 'free') return;
      const size = layout.cell * PX * scale;
      const x = (layout.gridX + first.c * layout.cell) * PX * scale;
      const y = (layout.cellTop(first.r) * PX - top) * scale;
      const radius = Math.max(9, size * 0.16);
      context.fillStyle = '#2f6a4f';
      context.beginPath();
      context.arc(x + radius * 0.7, y + radius * 0.7, radius, 0, Math.PI * 2);
      context.fill();
      context.fillStyle = '#fff';
      context.font = `700 ${Math.round(radius * 1.2)}px sans-serif`;
      context.textAlign = 'center';
      context.textBaseline = 'middle';
      context.fillText(String(report.mode === 'rows' ? first.r + 1 : index + 1), x + radius * 0.7, y + radius * 0.75);
    });
    return canvas.toDataURL('image/jpeg', 0.85);
  }
  function unitNotes(unit, mode) {
    const notes = [];
    if (mode === 'repeat') {
      notes.push(unit.complete ? (unit.correct ? '바르게 썼어요' : '다른 글자가 섞였어요') : `덜 썼어요(${Math.round(unit.coverage * 100)}%)`);
    } else if (mode === 'rows') {
      notes.push(unit.correct ? '바르게 썼어요' : unit.complete ? '다른 글자가 섞였어요' : `빈칸 ${unit.missing}칸`);
      if (unit.extra) notes.push(`본보기 없는 칸에 ${unit.extra}칸 더 씀`);
    }
    if (unit.parts.outside.length) notes.push(`칸 밖 ${unit.parts.outside.length}`);
    if (unit.parts.small.length) notes.push(`작게 ${unit.parts.small.length}`);
    if (unit.parts.offCenter.length) notes.push(`가운데서 벗어남 ${unit.parts.offCenter.length}`);
    if (unit.spacingWrong) notes.push(`띄어쓰기 ${unit.spacingWrong}곳`);
    return notes.join(' · ');
  }
  function render({ values, content, report, image, pxPerMm }) {
    const box = $('#worksheetCheckResult');
    box.classList.remove('hidden');
    const kindLabel = values.kindName === 'square' ? `사각 칸 공책 ${values.level + 1}단계` : `따라 쓰기 연습지${values.page ? ` ${values.page + 1}쪽` : ''}`;
    const units = report.units;
    const unitWord = report.mode === 'repeat' ? '번' : '줄';
    const scored = units.length ? units : [];
    const best = scored.length ? Math.max(...scored.map((unit) => unit.total)) : 0;
    const average = scored.length ? Math.round(scored.reduce((sum, unit) => sum + unit.total, 0) / scored.length) : 0;
    const correct = units.filter((unit) => unit.correct).length;
    let title;
    let sub;
    if (report.mode === 'free') {
      title = units.length ? `${units.length}줄을 살펴봤어요` : '칸에서 글씨를 찾지 못했어요';
      sub = '연습할 내용이 정해지지 않은 연습지라 문장은 견주지 않고 글씨 모양(칸 안·크기·가운데·고르기)만 봤어요.';
    } else if (!units.length) {
      title = '연습할 내용과 다른 글만 있어요';
      sub = `연습할 글: ${content.text.replace(/\s+/g, ' ').slice(0, 60)} — 이 글을 칸에 한 글자씩 써 보세요.`;
    } else {
      title = `${units.length}${unitWord} 중 ${correct}${unitWord} 바르게 썼어요`;
      sub = `가장 잘 쓴 것 ${best}점 · 평균 ${average}점${report.junkRuns.length ? ' · 연습할 내용과 다른 글은 점수에 넣지 않았어요' : ''}`;
    }
    const ring = best >= 90 ? '#e9962e' : best >= 70 ? '#2f7d5b' : '#c94a44';
    const list = units.map((unit) => `<li class="${unit.correct === false ? 'warn' : 'good'}"><b>${escapeHTML(unit.label)}</b> <strong>${unit.total}점</strong><br /><small>읽힌 글: ${escapeHTML(unit.text || '(읽지 못함)')}</small>${unitNotes(unit, report.mode) ? `<br /><small>${escapeHTML(unitNotes(unit, report.mode))}</small>` : ''}</li>`).join('');
    const junk = report.junkRuns.length
      ? `<div class="worksheet-offtarget"><b>연습할 내용과 다른 글</b><p>${report.junkRuns.map((run) => escapeHTML(run.label ? `${run.label}: ${run.text}` : run.text)).join(' · ')}</p><small class="muted">빨간 점선 칸이에요. 점수에 넣지 않았어요. 연습할 글을 보고 같은 글을 써 봐요.</small></div>`
      : '';
    const contentLine = report.mode === 'free' ? '' : `<p class="muted small">연습할 글: ${escapeHTML(content.text.replace(/\s+/g, ' ').slice(0, 120))}${content.chosen ? ' (고른 글)' : ''} <button class="link-button" type="button" data-worksheet-repick>다른 글로 다시 검사</button></p>`;
    box.innerHTML = `
      <div class="result-hero">
        <div class="score-ring" style="--value:${average};--ring:${ring}"><b>${units.length ? best : '–'}</b><small>${report.mode === 'free' ? '모양 최고' : '가장 잘 쓴 것'}</small></div>
        <div><span class="eyebrow">${escapeHTML(kindLabel)} · 연습지 번호 ${escapeHTML(Spec.code.label({ ...values, kind: values.kindName }))}</span><h2 id="worksheetCheckResultTitle">${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p></div>
      </div>
      ${contentLine}
      ${list ? `<ol class="feedback-list worksheet-units">${list}</ol>` : ''}
      ${junk}
      <figure class="result-images"><img src="${image}" alt="검사한 칸. 초록은 잘 쓴 칸, 주황은 고칠 점이 있는 칸, 빨간 점선은 연습할 내용과 다른 글이에요." /><figcaption class="muted small"><i class="legend good"></i> 잘 쓴 칸 <i class="legend warn"></i> 고칠 점 <i class="legend bad"></i> 다른 글 · 동그라미 숫자: ${report.mode === 'rows' ? '줄' : '몇 번째로 쓴 것인지'}</figcaption></figure>
      <details class="score-criteria"><summary>이렇게 검사해요</summary><ul>
        <li><b>빈칸·빈 줄</b> — 세지 않아요. 쓴 칸만 봐요.</li>
        ${report.mode === 'repeat' ? '<li><b>한 번씩 따로</b> — 연습할 글을 처음부터 끝까지 쓴 것을 한 번으로 세고, 번마다 점수를 매겨요. 글자가 85% 넘게 같고 끝까지 썼으면 ‘바르게’예요.</li>' : ''}
        ${report.mode === 'rows' ? '<li><b>혼자 쓰는 줄</b> — 연한 글씨를 따라 쓰는 위 줄이 아니라 바로 아래 줄을 줄마다 봐요. 본보기와 85% 넘게 같고 빈칸이 없으면 ‘바르게’예요.</li>' : ''}
        <li><b>점수</b> — 도전과 같아요: 읽힘 40 · 칸 안에 쓰기 20 · 크기·가운데 20 · 고른 크기 10 · 띄어쓰기 10. 연습할 글과 많이 다르면 칸·모양 점수를 줄이고, 절반도 맞지 않으면 ‘다른 글’로 따로 보여 줘요.</li>
      </ul><p>연습을 돕는 참고 점수예요. 사진 상태나 글씨 읽기 엔진에 따라 몇 점씩 달라질 수 있어요.</p></details>`;
    box.querySelector('[data-worksheet-repick]')?.addEventListener('click', () => renderPicker(values, '다른 글로 다시 검사할게요. 연습한 글을 골라 주세요.'));
    if (pxPerMm < 2.5) showToast('사진이 작아서 검사가 정확하지 않을 수 있어요. 더 가까이 찍어 주세요.');
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function renderPicker(values, message) {
    const box = $('#worksheetCheckResult');
    box.classList.remove('hidden');
    const options = Spec.contentOptions();
    box.innerHTML = `<div class="worksheet-pick">
      <span class="eyebrow">연습지 번호 ${escapeHTML(Spec.code.label({ ...values, kind: values.kindName }))}</span>
      <h2 id="worksheetCheckResultTitle">어떤 글을 연습했나요?</h2>
      <p class="muted">${escapeHTML(message)}</p>
      <label class="field"><span>연습한 글</span><select data-worksheet-content></select></label>
      <textarea data-worksheet-custom rows="3" maxlength="2000" placeholder="연습지 맨 위 '연습할 내용'에 있는 글을 그대로 써 주세요." hidden></textarea>
      <div class="button-row"><button class="btn primary" type="button" data-worksheet-go>이 글로 검사</button></div>
    </div>`;
    const select = box.querySelector('[data-worksheet-content]');
    options.forEach((option, index) => select.append(new Option(option.label, String(index))));
    select.append(new Option('직접 입력…', 'custom'));
    if (values.kindName === 'square') select.append(new Option('글 없이 모양만 보기', 'none'));
    const custom = box.querySelector('[data-worksheet-custom]');
    select.addEventListener('change', () => { custom.hidden = select.value !== 'custom'; });
    box.querySelector('[data-worksheet-go]').addEventListener('click', () => {
      let text;
      if (select.value === 'custom') text = custom.value.trim();
      else if (select.value === 'none') text = '';
      else text = options[Number(select.value)]?.text || '';
      if (select.value === 'custom' && !text) return showToast('연습한 글을 써 주세요.');
      run(() => grade(state.located, { known: true, text, chosen: true }));
    });
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }
  function showProgress(message) {
    const box = $('#worksheetCheckResult');
    box.classList.remove('hidden');
    box.innerHTML = `<div class="challenge-progress"><span class="spinner" aria-hidden="true"></span><p>${escapeHTML(message)}</p></div>`;
  }
  function showError(message, tips = []) {
    const box = $('#worksheetCheckResult');
    box.classList.remove('hidden');
    box.innerHTML = `<div class="worksheet-pick"><h2 id="worksheetCheckResultTitle">${escapeHTML(message)}</h2>${tips.length ? `<ul class="feedback-list">${tips.map((tip) => `<li class="warn">${escapeHTML(tip)}</li>`).join('')}</ul>` : ''}</div>`;
    box.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  // ---------- 8. 검사 흐름 ----------
  async function grade(located, content) {
    const { values } = located;
    if (!content.known) {
      renderPicker(values, '다른 기기에서 직접 입력한 글로 인쇄한 연습지예요. 그 글은 인쇄한 기기에만 저장돼요. 연습한 글을 골라 주세요.');
      return;
    }
    showProgress('칸마다 글씨를 찾는 중이에요…');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const warped = warpRegion(located.full, located.h);
    const layout = buildLayout(values, content.text);
    if (layout.kind === 'trace' && values.page >= layout.pageCount) {
      showError('이 연습지의 쪽 번호가 고른 글과 맞지 않아요.', ['연습지 맨 위 ‘연습할 내용’과 같은 글을 골라 주세요.']);
      return;
    }
    const mask = E.inkMask(warped, true);
    const analysis = E.analyzeCells(mask, warped.width, warped.height, layout);
    const rowIndexes = analysis.cells.map((cells, index) => (cells.some((cell) => cell.ink >= MIN_INK && cell.box) ? index : -1)).filter((index) => index >= 0);
    if (!rowIndexes.length) {
      showError('칸에서 글씨를 찾지 못했어요.', [
        layout.kind === 'trace' ? '따라 쓰기 연습지는 연한 글씨 바로 아래 줄(혼자 쓰는 줄)을 검사해요.' : '칸 안에 한 글자씩 썼는지 확인해 주세요.',
        '연필을 조금 진하게 써 주세요.',
        '그림자 없이 밝은 곳에서 종이 전체가 나오게 찍어 주세요.'
      ]);
      return;
    }
    showProgress('글씨를 읽는 중이에요… (처음에는 글씨 읽기 엔진을 받느라 조금 걸려요)');
    const lineTexts = await readRows(analysis, layout, warped.width, rowIndexes, (message) => showProgress(message));
    const report = layout.kind === 'trace' ? traceResult(analysis, layout, rowIndexes, lineTexts) : squareResult(analysis, layout, rowIndexes, lineTexts, content.text);
    render({ values, content, report, image: annotate(warped, layout, report), pxPerMm: located.pxPerMm });
  }
  async function run(task) {
    if (busy) return showToast('검사하는 중이에요. 잠시만 기다려 주세요.');
    busy = true;
    try {
      await task();
    } catch (error) {
      showError('검사하지 못했어요.', [error?.message || '잠시 후 다시 해 주세요.']);
    } finally {
      busy = false;
    }
  }
  function checkPhoto(source, { identified = null } = {}) {
    if (typeof showView === 'function') showView('worksheet');
    return run(async () => {
      showProgress('연습지를 찾는 중이에요…');
      $('#worksheetCheckResult').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      await new Promise((resolve) => setTimeout(resolve, 30));
      const located = identified || await locate(source);
      if (!located) {
        const markers = await loadImageElement(source).then((image) => E.detectMarkers(imageToData(image, 1200))).catch(() => null);
        showError(markers ? '연습지 번호 띠를 읽지 못했어요.' : '연습지의 네 모서리를 찾지 못했어요.', [
          '종이 전체가 나오게, 네 모서리의 검은 네모와 맨 위 번호 띠가 모두 보이게 찍어 주세요.',
          '그림자나 빛 반사가 없는 밝은 곳에서 찍어 주세요.',
          '2026년 12월 14일 이후에 인쇄한 사각 칸 공책·따라 쓰기 연습지만 검사할 수 있어요. 그 전에 인쇄한 연습지는 다시 인쇄해 주세요.',
          '도전지는 ‘도전’ 화면에서 올려 주세요.'
        ]);
        return;
      }
      state = { located };
      await grade(located, Spec.contentText(located.values));
    });
  }

  $('#worksheetCheckInput')?.addEventListener('change', async (event) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      checkPhoto(await readFile(file));
    } catch (error) {
      showToast(error.message);
    }
  });

  window.WorksheetScan = { identify, checkPhoto, locate, readStrip, alignRepetitions, targetInfo, buildLayout, warpRegion, REGION };
})();
