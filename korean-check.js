// 또박또박 맞춤법·띄어쓰기 점검기 (인공지능 없이 규칙으로 점검)
// - 초등학생이 자주 틀리는 맞춤법 낱말 목록과 띄어쓰기 규칙(의존 명사 '수·것·때·적·줄', 보조 용언 '-고 싶다·-지 않다',
//   '안/않', 조사 띄어 씀, 문장 부호 뒤 띄어쓰기)을 검사합니다.
// - 따라 쓴 목표 문장이 있으면 글자는 같고 띄어쓰기만 다른 곳을 정확히 짚어 줍니다.
// - 규칙에 없는 오류는 찾지 못합니다. 뜻에 따라 맞을 수도 있는 낱말(예: 바램/바람, 일부로/일부러)은 넣지 않았습니다.
// 브라우저(window.KoreanCheck)와 Node(require) 양쪽에서 씁니다.
(function (root) {
  'use strict';

  const HANGUL_START = 0xac00;
  const HANGUL_END = 0xd7a3;
  const FINAL = { none: 0, n: 4, l: 8 }; // 받침 번호: ㄴ=4, ㄹ=8

  function isHangul(character) {
    const code = character ? character.charCodeAt(0) : 0;
    return code >= HANGUL_START && code <= HANGUL_END;
  }
  function finalIndex(character) {
    return isHangul(character) ? (character.charCodeAt(0) - HANGUL_START) % 28 : -1;
  }
  function hasFinal(character, index) {
    return finalIndex(character) === index;
  }

  // [틀린 말, 바른 말, 이유] — 문장 어디에 있어도 틀린 표기만 넣었습니다.
  const SPELLING = [
    ['됬', '됐', "'되었'을 줄이면 '됐'이에요."],
    ['되요', '돼요', "'되어요'를 줄이면 '돼요'예요."],
    ['되서', '돼서', "'되어서'를 줄이면 '돼서'예요."],
    ['안되요', '안 돼요', "'안 되어요'를 줄이면 '안 돼요'예요."],
    ['거에요', '거예요', "'것이에요'를 줄인 말은 '거예요'예요."],
    ['꺼에요', '거예요', "'것이에요'를 줄인 말은 '거예요'예요."],
    ['아니예요', '아니에요', "'아니다'에는 '-에요'가 붙어 '아니에요'예요."],
    ['어떻해', '어떡해', "'어떻게 해'를 줄이면 '어떡해'예요."],
    ['몇일', '며칠', "'며칠'이 바른 말이에요."],
    ['몇 일', '며칠', "'며칠'이 바른 말이에요."],
    ['금새', '금세', "'금시에'를 줄인 말이라 '금세'예요."],
    ['오랫만', '오랜만', "'오래간만'을 줄여 '오랜만'이에요."],
    ['희안', '희한', "'희한하다'가 바른 말이에요."],
    ['설겆이', '설거지', "'설거지'가 바른 말이에요."],
    ['깨끗히', '깨끗이', "'깨끗이'가 바른 말이에요."],
    ['곰곰히', '곰곰이', "'곰곰이'가 바른 말이에요."],
    ['틈틈히', '틈틈이', "'틈틈이'가 바른 말이에요."],
    ['일일히', '일일이', "'일일이'가 바른 말이에요."],
    ['번번히', '번번이', "'번번이'가 바른 말이에요."],
    ['꼼꼼이', '꼼꼼히', "'꼼꼼히'가 바른 말이에요."],
    ['솔직이', '솔직히', "'솔직히'가 바른 말이에요."],
    ['왠만', '웬만', "'웬만하다'가 바른 말이에요."],
    ['왠일', '웬일', "'웬일'이 바른 말이에요."],
    ['웬지', '왠지', "'왜인지'를 줄인 말이라 '왠지'예요."],
    ['뵈요', '봬요', "'뵈어요'를 줄이면 '봬요'예요."],
    ['설레임', '설렘', "'설레다'의 명사형은 '설렘'이에요."],
    ['역활', '역할', "'역할'이 바른 말이에요."],
    ['어의없', '어이없', "'어이없다'가 바른 말이에요."],
    ['구지', '굳이', "'굳이'가 바른 말이에요."],
    ['갯수', '개수', "'개수'는 사이시옷을 쓰지 않아요."],
    ['뒷풀이', '뒤풀이', "뒤에 거센소리가 오면 사이시옷을 쓰지 않아요."],
    ['윗층', '위층', "뒤에 거센소리가 오면 사이시옷을 쓰지 않아요."],
    ['숫가락', '숟가락', "'숟가락'이 바른 말이에요."],
    ['젖가락', '젓가락', "'젓가락'이 바른 말이에요."],
    ['찌게', '찌개', "'찌개'가 바른 말이에요."],
    ['육계장', '육개장', "'육개장'이 바른 말이에요."],
    ['떡볶기', '떡볶이', "'떡볶이'가 바른 말이에요."],
    ['가르키', '가리키', "손가락으로 가리킬 때는 '가리키다'예요."],
    ['개구장이', '개구쟁이', "'-쟁이'가 바른 말이에요."],
    ['멋장이', '멋쟁이', "'-쟁이'가 바른 말이에요."],
    ['귀뜸', '귀띔', "'귀띔'이 바른 말이에요."],
    ['무릎쓰', '무릅쓰', "'무릅쓰다'가 바른 말이에요."],
    ['눈쌀', '눈살', "'눈살'이 바른 말이에요."],
    ['핼쓱', '핼쑥', "'핼쑥하다'가 바른 말이에요."],
    ['희노애락', '희로애락', "'희로애락'이 바른 말이에요."],
    ['요컨데', '요컨대', "'요컨대'가 바른 말이에요."],
    ['돌맹이', '돌멩이', "'돌멩이'가 바른 말이에요."],
    ['오뚜기', '오뚝이', "'오뚝이'가 바른 말이에요."],
    ['얼만큼', '얼마큼', "'얼마만큼'을 줄여 '얼마큼'이에요."],
    ['있슴', '있음', "'-음'이 바른 말이에요."],
    ['없슴', '없음', "'-음'이 바른 말이에요."],
    ['읍니다', '습니다', "지금은 '-습니다'로 써요."],
    ['할려고', '하려고', "'하려고'가 바른 말이에요."],
    ['갈려고', '가려고', "'가려고'가 바른 말이에요."],
    ['볼려고', '보려고', "'보려고'가 바른 말이에요."],
    ['먹을려고', '먹으려고', "'먹으려고'가 바른 말이에요."],
    ['할려면', '하려면', "'하려면'이 바른 말이에요."],
    ['갈려면', '가려면', "'가려면'이 바른 말이에요."],
    ['내꺼', '내 거', "'거'는 '것'의 준말이고 앞말과 띄어 써요."],
    ['맛잇', '맛있', "'있다'는 받침 ㅆ을 써요."],
    ['재밋', '재밌', "'재미있다'를 줄이면 '재밌다'예요."],
    ['안녕하세여', '안녕하세요', "'-세요'가 바른 말이에요."],
    ['감사함니다', '감사합니다', "'-ㅂ니다'로 써요."],
    ['했읍니다', '했습니다', "지금은 '-습니다'로 써요."]
  ];

  const SPELLING_RULES = SPELLING.map(([wrong, right, message]) => ({
    wrong,
    re: new RegExp(wrong.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g'),
    fix: () => right,
    message
  }));

  // 뒤에 붙는 말에 따라 판단하는 규칙. fix(match)는 바꿀 문자열을 돌려줍니다.
  const PATTERN_RULES = [
    // 받침 ㄹ + 께(요) → 게(요): 할께 → 할게
    { kind: 'spelling', re: /([가-힣])께(요)?(?=$|[\s.,!?~])/g, test: (m) => hasFinal(m[1], FINAL.l), fix: (m) => `${m[1]}게${m[2] || ''}`, message: "약속을 나타낼 때는 '-ㄹ게'로 써요." },
    // 받침 ㄹ + 꺼 → ㄹ 거: 할꺼야 → 할 거야
    { kind: 'spelling', re: /([가-힣])꺼(?=[가-힣])/g, test: (m) => hasFinal(m[1], FINAL.l), fix: (m) => `${m[1]} 거`, message: "'거'는 '것'의 준말이에요. 앞말과 띄어 '할 거야'처럼 써요." },
    // 자음 받침 + 이예요 → 이에요: 책이예요 → 책이에요
    { kind: 'spelling', re: /([가-힣])이예요/g, test: (m) => finalIndex(m[1]) > 0, fix: (m) => `${m[1]}이에요`, message: "받침 있는 말 뒤에는 '이에요'를 써요." },
    // '않'을 '안' 자리에 쓴 경우: 않하고 → 안 하고
    { kind: 'spelling', re: /(^|[\s])않(하|해|했|돼|되|가|갔|와|왔|먹|봐|줘)/g, fix: (m) => `${m[1]}안 ${m[2]}`, message: "'아니'를 줄인 말은 '안'이고, 뒷말과 띄어 써요." },
    // '않'이 와야 할 곳에 '안': 하지안아 → 하지 않아
    { kind: 'spelling', re: /([가-힣])지\s?안(아|았|고|는|을|습|게|으)/g, fix: (m) => `${m[1]}지 않${m[2]}`, message: "'-지 않다'는 '않'을 쓰고 띄어 써요." }
  ];

  const SPACING_RULES = [
    // 할수있다 → 할 수 있다 (의존 명사 '수')
    { re: /([가-힣])수\s?(있|없)/g, test: (m) => hasFinal(m[1], FINAL.l), fix: (m) => `${m[1]} 수 ${m[2]}`, message: "'수'는 앞말과 띄어 쓰고, '있다·없다'도 띄어 써요." },
    { re: /([가-힣]) 수(있|없)/g, test: (m) => hasFinal(m[1], FINAL.l), fix: (m) => `${m[1]} 수 ${m[2]}`, message: "'수' 다음의 '있다·없다'는 띄어 써요." },
    // 먹는것 → 먹는 것 (의존 명사 '것')
    { re: /([가-힣])([가-힣])것/g, test: (m) => (hasFinal(m[2], FINAL.n) || hasFinal(m[2], FINAL.l)) && !['별', '날', '탈', '들', '산', '온'].includes(m[2]) || m[2] === '는' || m[2] === '던', fix: (m) => `${m[1]}${m[2]} 것`, message: "'것'은 앞말과 띄어 써요." },
    { re: /(^|[\s])([가-힣])것/g, test: (m) => (hasFinal(m[2], FINAL.n) || hasFinal(m[2], FINAL.l)) && !['별', '날', '탈', '들', '산', '온', '그', '이', '저'].includes(m[2]), fix: (m) => `${m[1]}${m[2]} 것`, message: "'것'은 앞말과 띄어 써요." },
    // 갈때 → 갈 때 (의존 명사 '때')
    { re: /([가-힣])때(?!문)/g, test: (m) => hasFinal(m[1], FINAL.l), fix: (m) => `${m[1]} 때`, message: "'때'는 앞말과 띄어 써요." },
    // 너때문에 → 너 때문에
    { re: /([가-힣])때문/g, fix: (m) => `${m[1]} 때문`, message: "'때문'은 앞말과 띄어 써요." },
    // 본적이 → 본 적이 / 본 적있다 → 본 적 있다 (의존 명사 '적')
    { re: /([가-힣])적(이|도|은)?\s?(있|없)/g, test: (m) => hasFinal(m[1], FINAL.n) && !['인', '전'].includes(m[1]), fix: (m) => `${m[1]} 적${m[2] || ''} ${m[3]}`, message: "'적'은 앞말과 띄어 쓰고, '있다·없다'도 띄어 써요." },
    // 할줄 알다 → 할 줄 알다 (의존 명사 '줄')
    { re: /([가-힣])줄\s?(알|몰)/g, test: (m) => hasFinal(m[1], FINAL.l), fix: (m) => `${m[1]} 줄 ${m[2]}`, message: "'줄'은 앞말과 띄어 쓰고, '알다·모르다'도 띄어 써요." },
    // 할거야 → 할 거야
    { re: /([가-힣])거(야|예요|에요|다|라|지|면|니|래|든)/g, test: (m) => hasFinal(m[1], FINAL.l), fix: (m) => `${m[1]} 거${m[2]}`, message: "'거'는 '것'의 준말이라 앞말과 띄어 써요." },
    // 먹고싶다 → 먹고 싶다 / 먹고있다 → 먹고 있다 (보조 용언)
    { re: /([가-힣])고(싶|있)/g, fix: (m) => `${m[1]}고 ${m[2]}`, message: "'-고 싶다', '-고 있다'는 띄어 써요." },
    // 하지않아 → 하지 않아
    { re: /([가-힣])지(않)/g, fix: (m) => `${m[1]}지 ${m[2]}`, message: "'-지 않다'는 띄어 써요." },
    // 안돼 → 안 돼 (부정의 '안'은 뒷말과 띄어 씀)
    { re: /(^|[\s])안(돼|되|해|했|하|가|갔|와|왔|먹|봐|줘)/g, fix: (m) => `${m[1]}안 ${m[2]}`, message: "'안'(아니)은 뒷말과 띄어 써요." },
    // 나 는 → 나는 (조사는 앞말에 붙여 씀)
    { re: /([가-힣]) (은|는|을|를|에|의|에게|에서|한테|까지|부터|처럼|으로|이랑)(?=$|[\s.,!?])/g, fix: (m) => `${m[1]}${m[2]}`, message: "'은·는·을·를·에서·까지' 같은 조사는 앞말에 붙여 써요." }
  ];

  const PUNCT_RULES = [
    { re: /([가-힣])([.!?,])([가-힣])/g, fix: (m) => `${m[1]}${m[2]} ${m[3]}`, message: '문장 부호 뒤에는 한 칸 띄어요.' },
    { re: /([가-힣]) +([.!?,])/g, fix: (m) => `${m[1]}${m[2]}`, message: '문장 부호는 앞말에 붙여 써요.' }
  ];

  function applyRule(text, rule, kind, items) {
    rule.re.lastIndex = 0;
    let output = '';
    let last = 0;
    let match;
    while ((match = rule.re.exec(text)) !== null) {
      if (match[0] === '') { rule.re.lastIndex += 1; continue; }
      if (rule.test && !rule.test(match)) { rule.re.lastIndex = match.index + 1; continue; }
      const replacement = rule.fix(match);
      if (replacement === match[0]) continue;
      const matchEnd = match.index + match[0].length;
      // 보여 줄 때는 고친 부분이 들어 있는 낱말 전체를 보여 줍니다(예: '을수 없' 대신 '먹을수 없어요').
      const coreStart = match.index + (match[0].length - match[0].trimStart().length);
      const wordStart = text.lastIndexOf(' ', coreStart - 1) + 1;
      const nextSpace = text.indexOf(' ', matchEnd);
      const wordEnd = nextSpace === -1 ? text.length : nextSpace;
      const before = text.slice(Math.min(wordStart, coreStart), wordEnd).trim();
      const after = (text.slice(Math.min(wordStart, coreStart), match.index) + replacement + text.slice(matchEnd, wordEnd)).trim();
      output += text.slice(last, match.index) + replacement;
      last = matchEnd;
      items.push({ kind, before, after, message: rule.message });
    }
    return last ? output + text.slice(last) : text;
  }

  function hangulOnly(value) {
    return Array.from(String(value || '')).filter(isHangul).join('');
  }

  // 목표 문장과 글자는 같고 띄어쓰기만 다른 곳: 목표 문장의 낱말 단위로 비교합니다.
  function compareSpacingWithTarget(text, target) {
    const items = [];
    if (!target || hangulOnly(text) !== hangulOnly(target) || !hangulOnly(target)) return items;
    const words = (value) => String(value).trim().split(/\s+/).map(hangulOnly).filter(Boolean);
    const targetWords = words(target);
    const writtenWords = words(text);
    if (targetWords.join(' ') === writtenWords.join(' ')) return items;
    // 띄어 쓴 위치(한글 글자 수 기준)를 비교합니다.
    const breaks = (list) => { const set = new Set(); let count = 0; list.slice(0, -1).forEach((word) => { count += word.length; set.add(count); }); return set; };
    const targetBreaks = breaks(targetWords);
    const writtenBreaks = breaks(writtenWords);
    const letters = hangulOnly(target);
    const around = (index) => `${letters.slice(Math.max(0, index - 2), index)}|${letters.slice(index, index + 2)}`;
    targetBreaks.forEach((index) => {
      if (!writtenBreaks.has(index)) {
        const [left, right] = around(index).split('|');
        items.push({ kind: 'spacing', before: `${left}${right}`, after: `${left} ${right}`, message: '목표 문장에서는 여기를 띄어 써요.' });
      }
    });
    writtenBreaks.forEach((index) => {
      if (!targetBreaks.has(index)) {
        const [left, right] = around(index).split('|');
        items.push({ kind: 'spacing', before: `${left} ${right}`, after: `${left}${right}`, message: '목표 문장에서는 여기를 붙여 써요.' });
      }
    });
    return items;
  }

  function check(input, options = {}) {
    const original = String(input || '').normalize('NFC');
    const target = String(options.target || '').normalize('NFC');
    const items = [];
    let text = original.replace(/[ \t]{2,}/g, ' ');
    const lines = text.split(/\n/);
    const checkedLines = lines.map((line) => {
      let value = line;
      SPELLING_RULES.forEach((rule) => { if (value.includes(rule.wrong)) value = applyRule(value, rule, 'spelling', items); });
      PATTERN_RULES.forEach((rule) => { value = applyRule(value, rule, rule.kind, items); });
      SPACING_RULES.forEach((rule) => { value = applyRule(value, rule, 'spacing', items); });
      PUNCT_RULES.forEach((rule) => { value = applyRule(value, rule, 'punct', items); });
      return value;
    });
    const corrected = checkedLines.join('\n');
    // 같은 지적은 한 번만 보여 줍니다.
    const seen = new Set();
    const unique = items.filter((item) => {
      const key = `${item.kind}:${item.before}>${item.after}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    compareSpacingWithTarget(corrected, target).forEach((item) => {
      const key = `${item.kind}:${item.before}>${item.after}`;
      if (!seen.has(key)) { seen.add(key); unique.push(item); }
    });
    // 띄어쓰기 없이 길게 이어진 글: 규칙으로 못 찾은 띄어쓰기가 있을 수 있어 살펴보라고 안내합니다.
    if (!target) {
      corrected.split(/\s+/).forEach((word) => {
        if (hangulOnly(word).length >= 10) unique.push({ kind: 'hint', before: word, after: '', message: '띄어 쓰지 않고 길게 이어졌어요. 낱말마다 띄어 썼는지 살펴봐요.' });
      });
    }
    return { original, corrected, items: unique, changed: corrected !== original.replace(/[ \t]{2,}/g, ' ') };
  }

  const api = { check, isHangul, finalIndex };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KoreanCheck = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
