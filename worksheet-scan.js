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

  // ---------- 1-2. 표시 없는 칸 종이: 종이와 칸 선을 사진에서 바로 찾기 (2026-12-14, 2.39) ----------
  // 2026-12-14 전에 인쇄한 연습지나 문구점 칸 공책처럼 모서리 네모·번호 띠가 없으면 이 길로 옵니다.
  // 1) 밝은 종이 덩어리의 네 모서리로 종이를 대강 펴고 2) 같은 간격으로 되풀이되는 가로·세로 선을 찾아 칸 수·크기를 재고
  // 3) 바깥 테두리 선을 다시 맞춰(직선 맞춤) 칸 네 귀퉁이로 사진을 반듯하게 폅니다. 칸 크기(mm)는 종이가 A4라고 보고 어림합니다.
  const PAGE_SCALE = 4; // 대강 편 종이: 1mm(어림)에 4px
  const GRID_MARGIN = 4; // 칸 둘레에 남길 여백(mm)
  // 0/1 그림을 한 방향으로 깎거나(erode) 불립니다(dilate). 창 안의 1 개수를 이어서 세어 빠릅니다.
  function slideBinary(mask, width, height, radius, horizontal, erode) {
    const output = new Uint8Array(mask.length);
    const lines = horizontal ? height : width;
    const length = horizontal ? width : height;
    const step = horizontal ? 1 : width;
    const full = radius * 2 + 1;
    for (let line = 0; line < lines; line += 1) {
      const base = horizontal ? line * width : line;
      let sum = 0;
      for (let k = 0; k < Math.min(radius, length); k += 1) sum += mask[base + k * step];
      for (let i = 0; i < length; i += 1) {
        if (i + radius < length) sum += mask[base + (i + radius) * step];
        if (i - radius - 1 >= 0) sum -= mask[base + (i - radius - 1) * step];
        output[base + i * step] = erode ? (sum === full ? 1 : 0) : (sum > 0 ? 1 : 0);
      }
    }
    return output;
  }
  // 가장 큰 종이 덩어리의 네 모서리. 종이는 그림자가 져도 색이 없고(채도 0.2 아래) 아주 어둡지 않습니다.
  // 재단 매트·책상 같은 색 있는 바탕은 채도로 빠지고, 매트의 흰 줄 같은 가는 것은 먼저 깎아 없앱니다.
  // (밝기 문턱만 쓰면 사진 아래쪽 그림자 진 종이가 빠져 모서리를 잘못 잡았습니다.)
  function paperQuad(imageData) {
    const { width, height, data } = imageData;
    const { gray } = grayAndChroma(imageData);
    const sorted = Uint8Array.from(gray).sort();
    const bright = sorted[Math.floor(sorted.length * 0.95)];
    const minGray = Math.max(50, bright * 0.35);
    let mask = new Uint8Array(width * height);
    for (let index = 0, offset = 0; index < mask.length; index += 1, offset += 4) {
      const high = Math.max(data[offset], data[offset + 1], data[offset + 2]);
      const low = Math.min(data[offset], data[offset + 1], data[offset + 2]);
      mask[index] = gray[index] > minGray && high - low < high * 0.2 ? 1 : 0;
    }
    // 매트의 흰 줄(몇 px)만 지울 만큼 깎습니다. 더 깎으면 번호 띠 위 좁은 종이 여백이 사라져 위 변을 잘못 잡습니다.
    const radius = Math.max(2, Math.round(Math.max(width, height) * 0.004));
    mask = slideBinary(slideBinary(mask, width, height, radius, true, true), width, height, radius, false, true);
    mask = slideBinary(slideBinary(mask, width, height, radius, true, false), width, height, radius, false, false);
    const labels = new Int32Array(width * height);
    const queue = new Int32Array(width * height);
    let bestLabel = 0;
    let bestArea = 0;
    let label = 0;
    for (let start = 0; start < mask.length; start += 1) {
      if (!mask[start] || labels[start]) continue;
      label += 1;
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      labels[start] = label;
      while (head < tail) {
        const index = queue[head++];
        const x = index % width;
        const neighbors = [x > 0 ? index - 1 : -1, x < width - 1 ? index + 1 : -1, index - width, index + width];
        for (const next of neighbors) {
          if (next < 0 || next >= mask.length || !mask[next] || labels[next]) continue;
          labels[next] = label;
          queue[tail++] = next;
        }
      }
      if (tail > bestArea) { bestArea = tail; bestLabel = label; }
    }
    if (bestArea < width * height * 0.12) return null;
    // 네 변을 따로 직선으로 맞춥니다: 위 변은 열마다 종이가 시작하는 y, 아래 변은 끝나는 y, 왼·오른 변은 줄마다 x.
    // 변의 가운데 60%만 써서 모서리가 가려지거나(검은 네모·손가락·접힘) 둥글어도 흔들리지 않습니다.
    let minX = width;
    let maxX = -1;
    let minY = height;
    let maxY = -1;
    const first = new Int32Array(width).fill(-1);
    const last = new Int32Array(width).fill(-1);
    const leftmost = new Int32Array(height).fill(-1);
    const rightmost = new Int32Array(height).fill(-1);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (labels[y * width + x] !== bestLabel) continue;
        if (first[x] < 0) first[x] = y;
        last[x] = y;
        if (leftmost[y] < 0) leftmost[y] = x;
        rightmost[y] = x;
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
    // t를 따라 p가 놓인 직선 p = a·t + b를 맞춥니다. 가운데값(기울기 0)에서 시작해, 가까운 점만 남기며 다섯 번 다시 맞춥니다.
    // 번호 띠·글씨처럼 변에서 벗어난 점이 많아도(절반 가까이) 끌려가지 않습니다.
    const fit = (points) => {
      if (!points.length) return { a: 0, b: 0 };
      const sorted = points.map(([, q]) => q).sort((x, y) => x - y);
      let a = 0;
      let b = sorted[Math.floor(sorted.length / 2)];
      for (let round = 0; round < 5; round += 1) {
        const residuals = points.map(([t, q]) => Math.abs(q - (a * t + b)));
        const median = residuals.slice().sort((x, y) => x - y)[Math.floor(residuals.length / 2)];
        const limit = Math.max(2, median * 2.5);
        const used = points.filter((point, index) => residuals[index] <= limit);
        if (used.length < 5) break;
        const n = used.length;
        let st = 0, sp = 0, stt = 0, stp = 0;
        used.forEach(([t, q]) => { st += t; sp += q; stt += t * t; stp += t * q; });
        const denominator = n * stt - st * st;
        a = denominator ? (n * stp - st * sp) / denominator : 0;
        b = (sp - a * st) / n;
      }
      return { a, b };
    };
    const middle = (from, to) => [Math.round(from + (to - from) * 0.2), Math.round(from + (to - from) * 0.8)];
    const columns = middle(minX, maxX);
    const rows = middle(minY, maxY);
    const pick = (array, [from, to]) => {
      const points = [];
      for (let t = from; t <= to; t += 1) if (array[t] >= 0) points.push([t, array[t]]);
      return points;
    };
    const topSide = fit(pick(first, columns)); // y = a·x + b
    const bottomSide = fit(pick(last, columns));
    const leftSide = fit(pick(leftmost, rows)); // x = a·y + b
    const rightSide = fit(pick(rightmost, rows));
    const meet = (vertical, horizontal) => {
      const x = (vertical.a * horizontal.b + vertical.b) / (1 - vertical.a * horizontal.a);
      return [x, horizontal.a * x + horizontal.b];
    };
    return [meet(leftSide, topSide), meet(rightSide, topSide), meet(rightSide, bottomSide), meet(leftSide, bottomSide)];
  }
  // 가는 선 세기: 양옆(가로 선이면 위아래) d px 떨어진 곳보다 얼마나 어두운가(주변 밝기에 대한 비율이라 그림자 속 선도 같게 잽니다).
  function lineResponse(gray, width, height, vertical, distance = 3) {
    const output = new Uint8Array(width * height);
    for (let y = distance; y < height - distance; y += 1) {
      for (let x = distance; x < width - distance; x += 1) {
        const index = y * width + x;
        const a = vertical ? gray[index - distance] : gray[index - distance * width];
        const b = vertical ? gray[index + distance] : gray[index + distance * width];
        const around = Math.min(a, b);
        const value = ((around - gray[index]) * 255) / Math.max(40, around);
        output[index] = value > 0 ? Math.min(255, value) : 0;
      }
    }
    return output;
  }
  // 선 방향으로 길게(6px 넘게) 이어진 선 점만 세어 줄마다(세로 선이면 열마다) 합칩니다. 글씨 획은 짧아 거의 빠집니다.
  function lineProfile(response, width, height, vertical, from, to, threshold = 12, minRun = 6) {
    const length = vertical ? width : height;
    const along = vertical ? height : width;
    const profile = new Float64Array(length);
    const start = Math.max(0, Math.floor(from));
    const end = Math.min(along, Math.ceil(to));
    for (let i = 0; i < length; i += 1) {
      let run = 0;
      for (let j = start; j <= end; j += 1) {
        const on = j < end && response[vertical ? j * width + i : i * width + j] >= threshold;
        if (on) { run += 1; continue; }
        if (run >= minRun) profile[i] += run;
        run = 0;
      }
    }
    return profile;
  }
  // 같은 간격(period)으로 줄지어 선 봉우리를 찾습니다. 센 봉우리가 가장 많이 이어진 간격·시작점을 고릅니다.
  // 칸 안 점선 십자는 약해서 이어짐이 끊기므로 반 간격으로 잘못 잡지 않습니다.
  function findComb(profile, minPeriod, maxPeriod, minLines) {
    const n = profile.length;
    const wide = new Float64Array(n);
    let top = 0;
    for (let i = 0; i < n; i += 1) {
      let value = 0;
      for (let k = -2; k <= 2; k += 1) if (i + k >= 0 && i + k < n && profile[i + k] > value) value = profile[i + k];
      wide[i] = value;
      if (value > top) top = value;
    }
    if (!top) return null;
    const strong = top * 0.25;
    let best = null;
    for (let period = minPeriod; period <= maxPeriod; period += 0.25) {
      for (let offset = 0; offset < period; offset += 0.5) {
        // 글씨에 덮이거나 그림자 진 선 하나는 건너뛰어도 이어진 것으로 봅니다(둘 이어 약하면 끊음).
        let runStart = -1;
        let runSum = 0;
        let misses = 0;
        for (let k = 0; offset + k * period < n - 0.5; k += 1) {
          const value = wide[Math.round(offset + k * period)];
          if (value < strong) {
            misses += 1;
            if (misses > 1) { runStart = -1; runSum = 0; }
            continue;
          }
          if (runStart < 0) { runStart = k; misses = 0; }
          misses = 0;
          runSum += value;
          const count = k - runStart + 1;
          if (count >= minLines && (!best || runSum > best.score)) best = { score: runSum, period, start: offset + runStart * period, count };
        }
      }
    }
    return best;
  }
  // 칸 가운데 점선 십자까지 선으로 잡으면 간격이 반이 됩니다: 하나 걸러 약한 선이면(평균 0.7배 아래) 간격 두 배로 다시 찾습니다.
  function settleComb(profile, comb, minLines) {
    if (!comb || comb.count < 4) return comb;
    const strength = (position) => {
      let value = 0;
      for (let k = -2; k <= 2; k += 1) value = Math.max(value, profile[Math.round(position) + k] || 0);
      return value;
    };
    const sums = [0, 0];
    const counts = [0, 0];
    for (let k = 0; k < comb.count; k += 1) { sums[k % 2] += strength(comb.start + k * comb.period); counts[k % 2] += 1; }
    const even = sums[0] / counts[0];
    const odd = sums[1] / counts[1];
    if (Math.min(even, odd) / Math.max(even, odd) >= 0.7) return comb;
    return findComb(profile, comb.period * 1.8, comb.period * 2.2, minLines) || comb;
  }
  function combSearch(profile, minPeriod, maxPeriod, minLines) {
    return settleComb(profile, findComb(profile, minPeriod, maxPeriod, minLines), minLines);
  }
  // 선 하나를 다시 맞춥니다: 선을 따라 24px 토막마다 가장 어두운 곳(세기 합 최대)을 찾고, 벗어난 점을 빼며 직선을 맞춥니다.
  // 세로 선은 x = a·y + b, 가로 선은 y = a·x + b.
  function fitLine(response, width, height, vertical, nominal, from, to, window) {
    const points = [];
    const segment = 24;
    for (let s = Math.max(0, from); s + segment <= Math.min(vertical ? height : width, to); s += segment) {
      let bestOffset = 0;
      let bestValue = 0;
      const values = [];
      for (let offset = -window; offset <= window; offset += 1) {
        const position = Math.round(nominal + offset);
        let sum = 0;
        if (position >= 0 && position < (vertical ? width : height)) {
          for (let t = s; t < s + segment; t += 1) sum += response[vertical ? t * width + position : position * width + t];
        }
        values.push(sum);
        if (sum > bestValue) { bestValue = sum; bestOffset = offset; }
      }
      if (bestValue < segment * 8) continue;
      const k = bestOffset + window;
      const left = values[k - 1] ?? bestValue;
      const right = values[k + 1] ?? bestValue;
      const curve = left - 2 * bestValue + right;
      const sub = curve < 0 ? Math.max(-0.5, Math.min(0.5, (left - right) / (2 * curve))) : 0;
      points.push([s + segment / 2, nominal + bestOffset + sub]);
    }
    let a = 0;
    let b = nominal;
    let used = points;
    for (let round = 0; round < 3 && used.length >= 4; round += 1) {
      const count = used.length;
      const mean = used.reduce((acc, [t, p]) => [acc[0] + t / count, acc[1] + p / count], [0, 0]);
      let numerator = 0;
      let denominator = 0;
      used.forEach(([t, p]) => { numerator += (t - mean[0]) * (p - mean[1]); denominator += (t - mean[0]) ** 2; });
      a = denominator ? numerator / denominator : 0;
      b = mean[1] - a * mean[0];
      const kept = used.filter(([t, p]) => Math.abs(p - (a * t + b)) <= 2);
      if (kept.length === used.length) break;
      used = kept;
    }
    return { a, b, points: used.length };
  }
  async function findGrid(source) {
    const image = await loadImageElement(source);
    const small = imageToData(image, 900);
    const full = imageToData(image, 2600);
    const factor = full.width / small.width;
    const paper = paperQuad(small);
    const quads = [];
    if (paper) quads.push(paper.map(([x, y]) => [x * factor, y * factor]));
    quads.push([[0, 0], [full.width - 1, 0], [full.width - 1, full.height - 1], [0, full.height - 1]]); // 종이를 못 찾았거나 종이로 찾지 못하면 사진 전체
    for (const quad of quads) {
      const found = gridInQuad(full, quad);
      if (found) return found;
    }
    return null;
  }
  // 펴진 그림 안에서 칸 찾기: 같은 간격 선(가로 → 세로 → 다시 가로·세로) → 바깥 테두리 직선 맞춤 → 네 귀퉁이(그림 px).
  // 칸은 정사각형이라 두 번째부터는 가로·세로 간격을 서로 비슷하게(0.8~1.25배) 묶습니다.
  function gridInImage(image, minPeriod, maxPeriod) {
    const { width, height } = image;
    const { gray } = grayAndChroma(image);
    const vertical = lineResponse(gray, width, height, true);
    const horizontal = lineResponse(gray, width, height, false);
    const span = (comb) => [comb.start - 4, comb.start + (comb.count - 1) * comb.period + 4];
    let rowsComb = combSearch(lineProfile(horizontal, width, height, false, 0, width), minPeriod, maxPeriod, 3);
    if (!rowsComb) return null;
    let colsComb = combSearch(lineProfile(vertical, width, height, true, ...span(rowsComb)), Math.max(minPeriod, rowsComb.period * 0.7), Math.min(maxPeriod, rowsComb.period * 1.4), 4);
    if (!colsComb) return null;
    rowsComb = combSearch(lineProfile(horizontal, width, height, false, ...span(colsComb)), Math.max(minPeriod, colsComb.period * 0.8), Math.min(maxPeriod, colsComb.period * 1.25), 3) || rowsComb;
    colsComb = combSearch(lineProfile(vertical, width, height, true, ...span(rowsComb)), Math.max(minPeriod, rowsComb.period * 0.8), Math.min(maxPeriod, rowsComb.period * 1.25), 4) || colsComb;
    const ratio = colsComb.period / rowsComb.period;
    if (ratio < 0.8 || ratio > 1.25) return null;
    // 진짜 칸 선은 칸 전체를 가로지릅니다: 선의 70% 이상이 제 길이의 절반 넘게 이어져야 합니다(줄 공책에 같은 글을 줄마다 쓰면 글자 획이 세로로 줄지어 칸처럼 보입니다).
    const longShare = (response, vertical, comb, other) => {
      let long = 0;
      for (let k = 0; k < comb.count; k += 1) if (coverage(response, width, height, vertical, comb.start + k * comb.period, ...span(other)) >= 0.5) long += 1;
      return long / comb.count;
    };
    if (longShare(vertical, true, colsComb, rowsComb) < 0.7 || longShare(horizontal, false, rowsComb, colsComb) < 0.7) return null;
    const left = colsComb.start;
    const right = colsComb.start + (colsComb.count - 1) * colsComb.period;
    const top = rowsComb.start;
    const bottom = rowsComb.start + (rowsComb.count - 1) * rowsComb.period;
    const window = Math.round(Math.min(colsComb.period, rowsComb.period) * 0.2);
    const fitLeft = fitLine(vertical, width, height, true, left, top, bottom, window);
    const fitRight = fitLine(vertical, width, height, true, right, top, bottom, window);
    const fitTop = fitLine(horizontal, width, height, false, top, left, right, window);
    const fitBottom = fitLine(horizontal, width, height, false, bottom, left, right, window);
    const meet = (v, h) => {
      const x = (v.a * h.b + v.b) / (1 - v.a * h.a);
      return [x, h.a * x + h.b];
    };
    return {
      corners: [meet(fitLeft, fitTop), meet(fitRight, fitTop), meet(fitRight, fitBottom), meet(fitLeft, fitBottom)],
      cols: colsComb.count - 1,
      rows: rowsComb.count - 1,
      period: (colsComb.period + rowsComb.period) / 2,
      area: (right - left) * (bottom - top),
      colsComb,
      rowsComb,
      columnProfile: lineProfile(vertical, width, height, true, ...span(rowsComb)),
      rowProfile: lineProfile(horizontal, width, height, false, ...span(colsComb)),
      // 끝에 더 이어 붙일 줄(칸)은 ① 새 선이 칸 너비의 절반 넘게 이어지고 ② 새로 생기는 줄 안을 세로 선 60% 이상이 지나가야 합니다.
      // (종이 끝 그림자 선·꼬리말 글줄을 칸 줄로 잘못 잡지 않게)
      rowCovered: (y, previous) => coverage(horizontal, width, height, false, y, ...span(colsComb)) >= 0.5
        && crossing(vertical, width, height, true, colsComb, Math.min(y, previous), Math.max(y, previous)) >= 0.6,
      columnCovered: (x, previous) => coverage(vertical, width, height, true, x, ...span(rowsComb)) >= 0.5
        && crossing(horizontal, width, height, false, rowsComb, Math.min(x, previous), Math.max(x, previous)) >= 0.6,
      // 끝 줄 다듬기: 머리말의 밑줄·글줄이 우연히 한 칸 간격이면 줄로 잡히므로, 세로 선이 지나가지 않는 끝 줄은 뺍니다.
      rowBand: (a, b) => crossing(vertical, width, height, true, colsComb, Math.min(a, b), Math.max(a, b)) >= 0.6,
      columnBand: (a, b) => crossing(horizontal, width, height, false, rowsComb, Math.min(a, b), Math.max(a, b)) >= 0.6
    };
  }
  // 띠(from~to) 안을 지나가는 다른 방향 선의 비율: comb의 선마다 띠 안에서 절반 넘게 이어지면 지나간다고 봅니다.
  function crossing(response, width, height, vertical, comb, from, to) {
    let crossed = 0;
    for (let k = 0; k < comb.count; k += 1) {
      if (coverage(response, width, height, vertical, comb.start + k * comb.period, from + 3, to - 3) >= 0.5) crossed += 1;
    }
    return comb.count ? crossed / comb.count : 0;
  }
  function coverage(response, width, height, vertical, position, from, to) {
    let hit = 0;
    let total = 0;
    for (let t = Math.max(0, Math.round(from)); t < Math.min(vertical ? height : width, Math.round(to)); t += 2) {
      total += 1;
      for (let d = -2; d <= 2; d += 1) {
        const p = Math.round(position) + d;
        if (p < 0 || p >= (vertical ? width : height)) continue;
        if (response[vertical ? t * width + p : p * width + t] >= 12) { hit += 1; break; }
      }
    }
    return total ? hit / total : 0;
  }
  function trimEnds(lines, band, minimum) {
    const kept = lines.slice();
    while (kept.length > minimum + 1 && !band(kept[0], kept[1])) kept.shift();
    while (kept.length > minimum + 1 && !band(kept[kept.length - 2], kept[kept.length - 1])) kept.pop();
    return kept;
  }
  // 선마다 실제 자리를 다시 찾고(간격의 ±20% 안 봉우리), 양 끝에서 한 칸씩 더 이어 갑니다.
  // 종이가 조금 휘면 아래쪽 줄이 몇 px씩 길어져 같은 간격으로는 끝 줄을 놓칩니다(사용자 사진 2.39에서 마지막 빈 두 줄).
  function traceLines(profile, comb, accept = () => true) {
    let top = 0;
    for (let i = 0; i < profile.length; i += 1) if (profile[i] > top) top = profile[i];
    const strong = top * 0.25;
    const reach = comb.period * 0.2;
    const peakNear = (position) => {
      let best = -1;
      let bestValue = 0;
      for (let i = Math.max(0, Math.round(position - reach)); i <= Math.min(profile.length - 1, Math.round(position + reach)); i += 1) {
        if (profile[i] > bestValue || (profile[i] === bestValue && Math.abs(i - position) < Math.abs(best - position))) { bestValue = profile[i]; best = i; }
      }
      return { position: best, value: bestValue };
    };
    const lines = [];
    for (let k = 0; k < comb.count; k += 1) {
      const nominal = comb.start + k * comb.period;
      const found = peakNear(nominal);
      lines.push(found.value >= strong ? found.position : nominal);
    }
    for (let guard = 0; guard < 40; guard += 1) {
      const step = lines.length > 1 ? lines[lines.length - 1] - lines[lines.length - 2] : comb.period;
      const found = peakNear(lines[lines.length - 1] + step);
      if (found.position < 0 || found.value < strong || found.position <= lines[lines.length - 1] + comb.period * 0.6 || !accept(found.position, lines[lines.length - 1])) break;
      lines.push(found.position);
    }
    for (let guard = 0; guard < 40; guard += 1) {
      const step = lines.length > 1 ? lines[1] - lines[0] : comb.period;
      const found = peakNear(lines[0] - step);
      if (found.position < 0 || found.value < strong || found.position >= lines[0] - comb.period * 0.6 || !accept(found.position, lines[0])) break;
      lines.unshift(found.position);
    }
    return lines;
  }
  // 1) 종이 네 모서리로 대강 편 그림에서 칸을 찾고 2) 찾은 칸으로 다시 반듯하게 편 그림(칸 둘레 2.5칸 더)에서 한 번 더 찾습니다.
  // 사진이 비스듬하면 첫 그림에서는 위·아래 끝 줄 간격이 조금씩 달라 끝 선을 놓치는데, 두 번째 그림에서는 선이 곧고 간격이 고릅니다.
  function gridInQuad(full, quad) {
    const distance = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
    const measured = (distance(quad[0], quad[3]) + distance(quad[1], quad[2])) / (distance(quad[0], quad[1]) + distance(quad[3], quad[2]));
    const aspect = Math.abs(measured - 297 / 210) < 0.17 ? 297 / 210 : measured;
    const pageWidth = 210;
    const pageHeight = pageWidth * aspect;
    const toPhoto = solveHomography([[0, 0], [pageWidth, 0], [pageWidth, pageHeight], [0, pageHeight]], quad);
    if (!toPhoto) return null;
    const page = warpArea(full, toPhoto, { x0: 0, y0: 0, x1: pageWidth, y1: pageHeight }, PAGE_SCALE);
    const first = gridInImage(page, 6 * PAGE_SCALE, 32 * PAGE_SCALE);
    // 칸이 종이의 작은 귀퉁이뿐이면(무늬·표 등) 칸 종이로 보지 않습니다.
    if (!first || first.area < page.width * page.height * 0.12) return null;
    const roughCell = first.period / PAGE_SCALE;
    const roughCorners = first.corners.map(([x, y]) => project(toPhoto, x / PAGE_SCALE, y / PAGE_SCALE));
    const extra = roughCell * 2.5;
    const width = first.cols * roughCell;
    const height = first.rows * roughCell;
    const around = solveHomography([[extra, extra], [extra + width, extra], [extra + width, extra + height], [extra, extra + height]], roughCorners);
    if (!around) return null;
    const area = warpArea(full, around, { x0: 0, y0: 0, x1: width + extra * 2, y1: height + extra * 2 }, PAGE_SCALE);
    const second = gridInImage(area, first.period * 0.85, first.period * 1.15);
    let columnLines;
    let rowLines;
    // 두 번째 그림이 더 반듯해서 그쪽 답을 믿습니다(첫 그림은 머리말 밑줄·글줄을 줄로 더 잡기도 합니다).
    if (second && second.cols >= 3 && second.rows >= 2) {
      columnLines = trimEnds(traceLines(second.columnProfile, second.colsComb, second.columnCovered), second.columnBand, 3);
      rowLines = trimEnds(traceLines(second.rowProfile, second.rowsComb, second.rowCovered), second.rowBand, 2);
    } else {
      columnLines = Array.from({ length: first.cols + 1 }, (_, k) => (extra + k * roughCell) * PAGE_SCALE);
      rowLines = Array.from({ length: first.rows + 1 }, (_, k) => (extra + k * roughCell) * PAGE_SCALE);
    }
    // 마지막 좌표계는 두 번째 그림(mm)입니다. 세로 선은 같은 간격으로 보고, 가로 선은 줄마다 잰 자리를 씁니다.
    const cols = columnLines.length - 1;
    const rows = rowLines.length - 1;
    if (cols < 3 || rows < 2) return null;
    const gridX = columnLines[0] / PAGE_SCALE;
    const cell = Math.max(6, Math.min(30, (columnLines[cols] - columnLines[0]) / PAGE_SCALE / cols));
    const lines = rowLines.map((line) => line / PAGE_SCALE);
    const m = GRID_MARGIN;
    const region = { x0: gridX - m, y0: lines[0] - m, x1: gridX + cols * cell + m, y1: lines[rows] + m };
    const [ax, ay] = project(around, gridX, lines[0]);
    const [bx, by] = project(around, gridX + cols * cell, lines[0]);
    return {
      values: { kindName: 'square', unmarked: true, cols, rows },
      grid: { cols, rows, cell, gridX: m, tops: lines.slice(0, rows).map((line) => line - region.y0) },
      region,
      h: around,
      full,
      pxPerMm: Math.hypot(bx - ax, by - ay) / (cols * cell)
    };
  }

  // ---------- 2. 쪽 몸통을 6px/mm로 펴기 ----------
  function warpRegion(source, h) {
    return warpArea(source, h, REGION, PX);
  }
  // region(mm)을 1mm에 scale px로 폅니다. h는 mm → 사진 px.
  function warpArea(source, h, region, scale) {
    const width = Math.round((region.x1 - region.x0) * scale);
    const height = Math.round((region.y1 - region.y0) * scale);
    const output = new ImageData(width, height);
    const { data } = source;
    const sourceWidth = source.width;
    const sourceHeight = source.height;
    for (let y = 0; y < height; y += 1) {
      const mmY = region.y0 + (y + 0.5) / scale;
      for (let x = 0; x < width; x += 1) {
        const [u, v] = project(h, region.x0 + (x + 0.5) / scale, mmY);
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

  // 사각 칸: 줄 사이가 붙어 있어 가장 가까운 줄로 나눕니다. 칸 둘레 바깥(위의 크기 안내 글, 아래 꼬리말)은 버립니다.
  // 안내 글은 칸 위 1.5mm부터 있어, 그보다 넓게 받으면 '2단계 칸 · 한 칸…'이 첫 줄 글씨로 읽힙니다.
  function squareRowAt(tops, cell) {
    return (y) => {
      const margin = Math.min(0.15 * cell, 1.5);
      if (y < tops[0] - margin || y > tops[tops.length - 1] + cell + margin) return -1;
      return Math.max(0, Math.min(tops.length - 1, Math.floor((y - tops[0]) / cell)));
    };
  }
  // 표시 없는 칸 종이(사진에서 찾은 칸)
  function gridLayout(grid) {
    const { tops, cell } = grid;
    return { kind: 'square', cols: grid.cols, cell, gridX: grid.gridX, rows: tops.map(() => []), cellTop: (row) => tops[row], rowAt: squareRowAt(tops, cell), centerGuides: true };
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
        rowAt: squareRowAt(tops, cell),
        centerGuides: true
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

  // 사각 칸: 쓴 칸의 글자를 줄마다 바짝 붙여(빈칸이 있던 곳만 조금 더 띄워) 읽고, 읽힌 글자를 x 자리로 칸에 짝짓습니다.
  // (2026-12-14, 2.39) 칸 자리 그대로 읽으면 글자 사이가 너무 멀어 글자 찾기가 '봄 이'처럼 떨어진 글자를 통째로 놓쳤고,
  // 줄 전체 글자 수로 칸에 나눠 붙여서 한 글자만 빠져도 뒤 글자가 모두 엇갈렸습니다.
  async function readSquareRows(analysis, layout, width, rowIndexes, onProgress) {
    const cellPx = layout.cell * PX;
    const pad = Math.round(0.3 * cellPx);
    const lineHeight = Math.round(1.6 * cellPx);
    const gap = Math.round(0.9 * cellPx);
    const near = Math.round(0.12 * cellPx);
    const far = Math.round(0.55 * cellPx);
    const rows = rowIndexes.map((rowIndex) => {
      const letters = analysis.cells[rowIndex].filter((cell) => cell.ink >= MIN_INK && cell.box && cell.size >= 0.3);
      let cursor = pad;
      const slots = letters.map((cell, index) => {
        if (index) cursor += letters[index - 1].c + 1 < cell.c && gapBetween(analysis.cells, letters[index - 1], cell) > 0 ? far : near;
        const slot = { cell, x0: cursor, x1: cursor + (cell.box.maxX - cell.box.minX), shift: cursor - cell.box.minX };
        cursor = slot.x1;
        return slot;
      });
      return { rowIndex, slots, right: cursor };
    });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(4 * pad, ...rows.map((row) => row.right + pad * 2));
    canvas.height = rowIndexes.length * (lineHeight + gap) + pad * 2;
    const context = canvas.getContext('2d');
    const image = context.createImageData(canvas.width, canvas.height);
    image.data.fill(255);
    rows.forEach((row, line) => {
      const sourceTop = Math.round(layout.cellTop(row.rowIndex) * PX);
      const targetTop = pad + line * (lineHeight + gap) + Math.round(0.3 * cellPx);
      row.slots.forEach((slot) => slot.cell.comps.forEach((component) => {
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
    const ocr = await recognizeImageWithProvider(canvas.toDataURL('image/png'), 'paddle', onProgress, { photoCrop: false, removeGuides: false });
    const scale = ocr.imageSize?.height ? canvas.height / ocr.imageSize.height : 1;
    const xScale = ocr.imageSize?.width ? canvas.width / ocr.imageSize.width : scale;
    const words = rows.map(() => []);
    (ocr.words || []).forEach((word) => {
      if (!Array.isArray(word.poly) || !word.poly.length) return;
      const ys = word.poly.map((point) => point[1]);
      const xs = word.poly.map((point) => point[0]);
      const cy = ((Math.min(...ys) + Math.max(...ys)) / 2) * scale;
      const line = Math.max(0, Math.min(rows.length - 1, Math.floor((cy - pad) / (lineHeight + gap))));
      words[line].push({ text: word.text, x0: Math.min(...xs) * xScale, x1: Math.max(...xs) * xScale });
    });
    return rows.map((row, line) => {
      const assigned = [];
      words[line].sort((a, b) => a.x0 - b.x0).forEach((word) => {
        const characters = hangulOnly(word.text);
        if (!characters.length || !row.slots.length) return;
        const margin = 0.3 * cellPx;
        const inside = row.slots.filter((slot) => (slot.x0 + slot.x1) / 2 >= word.x0 - margin && (slot.x0 + slot.x1) / 2 <= word.x1 + margin);
        const candidates = inside.length ? inside : row.slots;
        characters.forEach((character, k) => {
          let slot;
          if (characters.length === inside.length) slot = inside[k];
          else {
            const x = word.x0 + ((k + 0.5) * (word.x1 - word.x0)) / characters.length;
            slot = candidates.reduce((best, item) => (Math.abs((item.x0 + item.x1) / 2 - x) < Math.abs((best.x0 + best.x1) / 2 - x) ? item : best));
          }
          assigned.push({ ch: character, cell: slot.cell, x: slot.x0 + k * 1e-3 });
        });
      });
      assigned.sort((a, b) => a.x - b.x);
      return { text: assigned.map((item) => item.ch).join(''), letters: assigned };
    });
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
      if (lineTexts[line] && typeof lineTexts[line] === 'object') {
        lineTexts[line].letters.forEach((letter) => sequence.push({ ch: letter.ch, cell: letter.cell, row: rowIndex }));
        return;
      }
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
        return { label: `${rowIndex + 1}째 줄`, text: typeof lineTexts[line] === 'object' ? lineTexts[line].text : lineTexts[line], cells, parts, total: Math.round(((parts.inside + parts.shape + parts.even) / (WEIGHTS.inside + WEIGHTS.shape + WEIGHTS.even)) * 100), correct: null };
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
    const kindLabel = sheetLabel(values);
    const units = report.units;
    const unitWord = report.mode === 'repeat' ? '번' : '줄';
    const scored = units.length ? units : [];
    const best = scored.length ? Math.max(...scored.map((unit) => unit.total)) : 0;
    const average = scored.length ? Math.round(scored.reduce((sum, unit) => sum + unit.total, 0) / scored.length) : 0;
    // (2026-12-17, 2.57) 가장 잘 쓴 점수 아래에 평균·최저도 보여 줍니다.
    const lowest = scored.length ? Math.min(...scored.map((unit) => unit.total)) : 0;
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
      sub = `${unitWord}마다 점수를 매겼어요.${report.junkRuns.length ? ' 연습할 내용과 다른 글은 점수에 넣지 않았어요.' : ''}`;
    }
    const ring = best >= 90 ? '#e9962e' : best >= 70 ? '#2f7d5b' : '#c94a44';
    const list = units.map((unit) => `<li class="${unit.correct === false ? 'warn' : 'good'}"><b>${escapeHTML(unit.label)}</b> <strong>${unit.total}점</strong><br /><small>읽힌 글: ${escapeHTML(unit.text || '(읽지 못함)')}</small>${unitNotes(unit, report.mode) ? `<br /><small>${escapeHTML(unitNotes(unit, report.mode))}</small>` : ''}</li>`).join('');
    const junk = report.junkRuns.length
      ? `<div class="worksheet-offtarget"><b>연습할 내용과 다른 글</b><p>${report.junkRuns.map((run) => escapeHTML(run.label ? `${run.label}: ${run.text}` : run.text)).join(' · ')}</p><small class="muted">빨간 점선 칸이에요. 점수에 넣지 않았어요. 연습할 글을 보고 같은 글을 써 봐요.</small></div>`
      : '';
    const contentLine = report.mode === 'free' ? '' : `<p class="muted small">연습할 글: ${escapeHTML(content.text.replace(/\s+/g, ' ').slice(0, 120))}${content.chosen ? ' (고른 글)' : content.fromWrite ? ' (칸 연습에서 고른 글)' : ''} <button class="link-button" type="button" data-worksheet-repick>다른 글로 다시 검사</button></p>`;
    box.innerHTML = `
      <div class="result-hero">
        <div class="score-ring-wrap"><div class="score-ring" style="--value:${average};--ring:${ring}"><b>${units.length ? best : '–'}</b><small>${report.mode === 'free' ? '모양 최고' : '가장 잘 쓴 것'}</small></div>${units.length ? `<dl class="score-stats"><div><dt>평균</dt><dd>${average}점</dd></div><div><dt>최저</dt><dd>${lowest}점</dd></div></dl>` : ''}</div>
        <div><span class="eyebrow">${escapeHTML(kindLabel)}</span><h2 id="worksheetCheckResultTitle">${escapeHTML(title)}</h2><p>${escapeHTML(sub)}</p></div>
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
    // (2026-12-15, 2.50) 기록 화면의 '검사 기록'에 남깁니다(예전에는 연습지 검사 결과가 어디에도 남지 않았음).
    window.recordCheck?.({
      mode: '연습지 검사',
      text: units.map((unit) => unit.text).filter(Boolean).join(' / ') || content?.text || '',
      score: units.length ? best : null,
      detail: `${kindLabel} · ${title}${units.length ? ` · 평균 ${average}점 · 최저 ${lowest}점` : ''}`,
      target: report.mode === 'free' ? '' : content?.text || '',
      image
    });
  }
  function sheetLabel(values) {
    if (values.unmarked) return `표시 없는 칸 종이 · ${values.cols}칸 × ${values.rows}줄 (칸은 사진에서 찾았어요)`;
    const kind = values.kindName === 'square' ? `사각 칸 공책 ${values.level + 1}단계` : `따라 쓰기 연습지${values.page ? ` ${values.page + 1}쪽` : ''}`;
    return `${kind} · 연습지 번호 ${Spec.code.label({ ...values, kind: values.kindName })}`;
  }
  function renderPicker(values, message) {
    const box = $('#worksheetCheckResult');
    box.classList.remove('hidden');
    const options = Spec.contentOptions();
    box.innerHTML = `<div class="worksheet-pick">
      <span class="eyebrow">${escapeHTML(sheetLabel(values))}</span>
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
  }

  // ---------- 8. 검사 흐름 ----------
  async function grade(located, content) {
    const { values } = located;
    if (!content.known) {
      renderPicker(values, values.unmarked
        ? '모서리 표시가 없는 칸 종이라 어떤 글을 연습했는지 몰라요. 칸은 사진에서 찾았어요. 연습한 글을 골라 주세요.'
        : '다른 기기에서 직접 입력한 글로 인쇄한 연습지예요. 그 글은 인쇄한 기기에만 저장돼요. 연습한 글을 골라 주세요.');
      return;
    }
    showProgress('칸마다 글씨를 찾는 중이에요…');
    await new Promise((resolve) => setTimeout(resolve, 30));
    const warped = located.grid ? warpArea(located.full, located.h, located.region, PX) : warpRegion(located.full, located.h);
    const layout = located.grid ? gridLayout(located.grid) : buildLayout(values, content.text);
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
    const lineTexts = layout.kind === 'square'
      ? await readSquareRows(analysis, layout, warped.width, rowIndexes, (message) => showProgress(message))
      : await readRows(analysis, layout, warped.width, rowIndexes, (message) => showProgress(message));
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
  // identified: 이미 찾은 연습지(번호 띠 또는 칸). target: 쓰기 화면에서 넘어왔을 때 그 화면의 따라 쓸 문장(표시 없는 종이의 연습할 글로 씁니다).
  // from: 어느 화면에서 왔는지('worksheet' | 'write' | 'challenge'). (2026-12-15, 2.49) 결과는 '결과' 화면에서 봅니다.
  // free: (2026-12-16, 2.54) 표시 없는 칸 종이에 target이 없으면 무엇을 연습했는지 묻지 않고 글 없이 칸마다 모양만 봅니다(쓰기에서 올린 사진).
  function checkPhoto(source, { identified = null, target = '', free = false, from = 'worksheet' } = {}) {
    window.showResult?.('worksheet', { from, image: source, label: '연습지 검사', figureTitle: '올린 사진' });
    return run(async () => {
      showProgress('연습지를 찾는 중이에요…');
      await new Promise((resolve) => setTimeout(resolve, 30));
      let located = identified || await locate(source) || await findGrid(source).catch(() => null);
      // (2026-12-17, 2.58) 표시 없는 칸 종이는 네 모서리 표시가 없어 방향을 모릅니다. 옆으로 누우면 세로줄을 가로줄로 읽어
      // 점수가 엉뚱해져서, 쓰기 화면처럼 네 방향으로 읽어 보고 바로 세운 뒤 칸을 다시 찾습니다. 쓰기 화면에서 온 사진(identified)은 이미 세웠습니다.
      if (!identified && located?.values?.unmarked && window.turnPhotoUpright) {
        showProgress('사진 방향을 살피는 중이에요…');
        const upright = await window.turnPhotoUpright(source).catch(() => null);
        if (upright) {
          source = upright;
          window.prepareResult?.('worksheet', { from, image: source, label: '연습지 검사', figureTitle: '올린 사진' });
          showProgress('연습지를 찾는 중이에요…');
          located = await findGrid(source).catch(() => null);
        }
      }
      if (!located) {
        showError('연습지의 칸을 찾지 못했어요.', [
          '종이 전체가 나오게, 칸 선이 또렷하게 보이게 찍어 주세요.',
          '그림자나 빛 반사가 없는 밝은 곳에서, 종이를 비스듬하지 않게 찍어 주세요.',
          '새로 인쇄한 연습지(네 모서리에 검은 네모, 맨 위에 번호 띠)는 연습할 글까지 알아봐서 더 정확해요.',
          '도전지는 ‘도전’ 화면에서 올려 주세요.'
        ]);
        return;
      }
      state = { located };
      const content = located.values.unmarked
        ? (target.trim() ? { known: true, text: target.trim(), fromWrite: true } : free ? { known: true, text: '', fromWrite: true } : { known: false })
        : Spec.contentText(located.values);
      await grade(located, content);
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

  // findGrid: 표시 없는 칸 종이 찾기(쓰기 화면에서 칸 종이 사진인지 볼 때도 씁니다).
  async function findGridSafe(source) {
    try {
      return await findGrid(source);
    } catch {
      return null;
    }
  }
  window.WorksheetScan = { identify, findGrid: findGridSafe, checkPhoto, locate, readStrip, alignRepetitions, targetInfo, buildLayout, gridLayout, warpRegion, warpArea, REGION };
})();
