// QR 코드 만들기 (2026-12-13)
// 외부 라이브러리 없이 이 앱 주소를 QR로 보여 주려고 만든 작은 인코더입니다.
// QR 표준(ISO/IEC 18004)의 바이트 모드 · 오류 복원 M(약 15%) · 버전 1~10(최대 213바이트)만 씁니다.
// 쓰는 법: QrCode.svg('https://…') → <svg> 문자열, QrCode.encode(text) → { size, modules[y][x] }
(function () {
  // 버전별 블록당 오류 정정 코드 수와 블록 수(오류 복원 M). 0번 칸은 쓰지 않습니다.
  const ECC_PER_BLOCK = [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26];
  const BLOCKS = [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5];
  const MAX_VERSION = 10;
  const ECC_FORMAT_BITS = 0; // M

  function rawDataModules(version) {
    let result = (16 * version + 128) * version + 64;
    if (version >= 2) {
      const numAlign = Math.floor(version / 7) + 2;
      result -= (25 * numAlign - 10) * numAlign - 55;
      if (version >= 7) result -= 36;
    }
    return result;
  }
  const dataCodewords = (version) => Math.floor(rawDataModules(version) / 8) - ECC_PER_BLOCK[version] * BLOCKS[version];

  // GF(256) 곱셈(원시 다항식 0x11D)과 리드-솔로몬 오류 정정 코드
  function gfMultiply(x, y) {
    let z = 0;
    for (let i = 7; i >= 0; i -= 1) {
      z = (z << 1) ^ ((z >>> 7) * 0x11d);
      z ^= ((y >>> i) & 1) * x;
    }
    return z & 0xff;
  }
  function rsDivisor(degree) {
    const result = new Array(degree).fill(0);
    result[degree - 1] = 1;
    let root = 1;
    for (let i = 0; i < degree; i += 1) {
      for (let j = 0; j < result.length; j += 1) {
        result[j] = gfMultiply(result[j], root);
        if (j + 1 < result.length) result[j] ^= result[j + 1];
      }
      root = gfMultiply(root, 0x02);
    }
    return result;
  }
  function rsRemainder(data, divisor) {
    const result = divisor.map(() => 0);
    for (const byte of data) {
      const factor = byte ^ result.shift();
      result.push(0);
      divisor.forEach((coef, i) => { result[i] ^= gfMultiply(coef, factor); });
    }
    return result;
  }

  function encode(text) {
    const bytes = [...new TextEncoder().encode(String(text))];
    // 1) 버전 고르기: 데이터가 들어가는 가장 작은 버전
    let version = 1;
    for (; version <= MAX_VERSION; version += 1) {
      const countBits = version <= 9 ? 8 : 16;
      if (4 + countBits + bytes.length * 8 <= dataCodewords(version) * 8) break;
    }
    if (version > MAX_VERSION) throw new Error('주소가 너무 길어 QR로 만들 수 없어요.');
    const size = version * 4 + 17;

    // 2) 비트 만들기: 바이트 모드(0100) + 글자 수 + 데이터 + 끝 표시 + 채우기
    const bits = [];
    const put = (value, length) => { for (let i = length - 1; i >= 0; i -= 1) bits.push((value >>> i) & 1); };
    put(0b0100, 4);
    put(bytes.length, version <= 9 ? 8 : 16);
    bytes.forEach((byte) => put(byte, 8));
    const capacity = dataCodewords(version) * 8;
    put(0, Math.min(4, capacity - bits.length));
    put(0, (8 - (bits.length % 8)) % 8);
    for (let pad = 0xec; bits.length < capacity; pad ^= 0xec ^ 0x11) put(pad, 8);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(bits.slice(i, i + 8).reduce((acc, bit) => (acc << 1) | bit, 0));

    // 3) 블록마다 오류 정정 코드를 붙이고 섞기(interleave)
    const numBlocks = BLOCKS[version];
    const eccLen = ECC_PER_BLOCK[version];
    const rawCodewords = Math.floor(rawDataModules(version) / 8);
    const numShort = numBlocks - (rawCodewords % numBlocks);
    const shortLen = Math.floor(rawCodewords / numBlocks);
    const divisor = rsDivisor(eccLen);
    const blocks = [];
    for (let i = 0, k = 0; i < numBlocks; i += 1) {
      const chunk = data.slice(k, k + shortLen - eccLen + (i < numShort ? 0 : 1));
      k += chunk.length;
      const ecc = rsRemainder(chunk, divisor);
      if (i < numShort) chunk.push(0);
      blocks.push(chunk.concat(ecc));
    }
    const codewords = [];
    for (let i = 0; i < blocks[0].length; i += 1) {
      blocks.forEach((block, j) => {
        if (i !== shortLen - eccLen || j >= numShort) codewords.push(block[i]);
      });
    }

    // 4) 기능 패턴(찾기·정렬·타이밍·형식·버전) 그리기
    const modules = Array.from({ length: size }, () => new Array(size).fill(false));
    const isFunction = Array.from({ length: size }, () => new Array(size).fill(false));
    const setFn = (x, y, dark) => { modules[y][x] = dark; isFunction[y][x] = true; };
    for (let i = 0; i < size; i += 1) {
      setFn(6, i, i % 2 === 0);
      setFn(i, 6, i % 2 === 0);
    }
    const finder = (cx, cy) => {
      for (let dy = -4; dy <= 4; dy += 1) {
        for (let dx = -4; dx <= 4; dx += 1) {
          const x = cx + dx;
          const y = cy + dy;
          if (x < 0 || y < 0 || x >= size || y >= size) continue;
          const dist = Math.max(Math.abs(dx), Math.abs(dy));
          setFn(x, y, dist !== 2 && dist !== 4);
        }
      }
    };
    finder(3, 3);
    finder(size - 4, 3);
    finder(3, size - 4);
    if (version >= 2) {
      const numAlign = Math.floor(version / 7) + 2;
      const step = Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
      const positions = [6];
      for (let pos = size - 7; positions.length < numAlign; pos -= step) positions.splice(1, 0, pos);
      positions.forEach((ay, i) => positions.forEach((ax, j) => {
        if ((i === 0 && j === 0) || (i === 0 && j === numAlign - 1) || (i === numAlign - 1 && j === 0)) return;
        for (let dy = -2; dy <= 2; dy += 1) {
          for (let dx = -2; dx <= 2; dx += 1) setFn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
        }
      }));
    }
    const drawFormat = (mask) => {
      const value = (ECC_FORMAT_BITS << 3) | mask;
      let rem = value;
      for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
      const format = ((value << 10) | rem) ^ 0x5412;
      const bit = (i) => ((format >>> i) & 1) === 1;
      for (let i = 0; i <= 5; i += 1) setFn(8, i, bit(i));
      setFn(8, 7, bit(6));
      setFn(8, 8, bit(7));
      setFn(7, 8, bit(8));
      for (let i = 9; i < 15; i += 1) setFn(14 - i, 8, bit(i));
      for (let i = 0; i < 8; i += 1) setFn(size - 1 - i, 8, bit(i));
      for (let i = 8; i < 15; i += 1) setFn(8, size - 15 + i, bit(i));
      setFn(8, size - 8, true);
    };
    drawFormat(0); // 자리를 먼저 잡아 둡니다(마스크를 고른 뒤 다시 그림).
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const versionBits = (version << 12) | rem;
      for (let i = 0; i < 18; i += 1) {
        const dark = ((versionBits >>> i) & 1) === 1;
        const a = size - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFn(a, b, dark);
        setFn(b, a, dark);
      }
    }

    // 5) 데이터를 오른쪽 아래부터 두 칸씩 지그재그로 채우기
    let index = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert += 1) {
        for (let j = 0; j < 2; j += 1) {
          const x = right - j;
          const upward = ((right + 1) & 2) === 0;
          const y = upward ? size - 1 - vert : vert;
          if (isFunction[y][x] || index >= codewords.length * 8) continue;
          modules[y][x] = ((codewords[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
          index += 1;
        }
      }
    }

    // 6) 마스크 8가지 중 읽기 쉬운(벌점이 가장 낮은) 것 고르기
    const maskTest = [
      (x, y) => (x + y) % 2 === 0,
      (x, y) => y % 2 === 0,
      (x) => x % 3 === 0,
      (x, y) => (x + y) % 3 === 0,
      (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
      (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
      (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
      (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0
    ];
    const applyMask = (mask) => {
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) if (!isFunction[y][x] && maskTest[mask](x, y)) modules[y][x] = !modules[y][x];
      }
    };
    const penalty = () => {
      let score = 0;
      const lines = [];
      for (let i = 0; i < size; i += 1) {
        lines.push(modules[i].map((dark) => (dark ? 1 : 0)).join(''));
        lines.push(modules.map((row) => (row[i] ? 1 : 0)).join(''));
      }
      lines.forEach((line) => {
        for (const run of line.match(/0{5,}|1{5,}/g) || []) score += run.length - 2;
        let at = -1;
        while ((at = line.indexOf('1011101', at + 1)) !== -1) {
          const before = line.slice(Math.max(0, at - 4), at);
          const after = line.slice(at + 7, at + 11);
          if ((at < 4 || before === '0000') || (at + 11 > line.length || after === '0000')) score += 40;
        }
      });
      let dark = 0;
      for (let y = 0; y < size; y += 1) {
        for (let x = 0; x < size; x += 1) {
          if (modules[y][x]) dark += 1;
          if (x < size - 1 && y < size - 1) {
            const c = modules[y][x];
            if (c === modules[y][x + 1] && c === modules[y + 1][x] && c === modules[y + 1][x + 1]) score += 3;
          }
        }
      }
      const total = size * size;
      score += Math.floor(Math.abs(dark * 20 - total * 10) / total) * 10;
      return score;
    };
    let best = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask += 1) {
      applyMask(mask);
      drawFormat(mask);
      const score = penalty();
      if (score < bestScore) {
        bestScore = score;
        best = mask;
      }
      applyMask(mask); // 되돌리기(XOR)
    }
    applyMask(best);
    drawFormat(best);
    return { version, size, mask: best, modules };
  }

  // 둘레에 빈 칸(quiet zone) 4칸을 둔 SVG 문자열
  function svg(text, { label = 'QR 코드', margin = 4, dark = '#111', light = '#fff' } = {}) {
    const { size, modules } = encode(text);
    const total = size + margin * 2;
    let path = '';
    modules.forEach((row, y) => row.forEach((on, x) => { if (on) path += `M${x + margin} ${y + margin}h1v1h-1z`; }));
    const safeLabel = String(label).replace(/[<>&"]/g, '');
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" role="img" aria-label="${safeLabel}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${light}"/><path d="${path}" fill="${dark}"/></svg>`;
  }

  window.QrCode = { encode, svg };
})();
