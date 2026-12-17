const canvas = document.querySelector('#writingCanvas');
const context = canvas.getContext('2d');
const wrap = document.querySelector('#canvasWrap');
const placeholder = document.querySelector('#canvasPlaceholder');
const photoInput = document.querySelector('#photoInput');
const photoPreview = document.querySelector('#photoPreview');
const uploadedPhoto = document.querySelector('#uploadedPhoto');
const analyzeButton = document.querySelector('#analyzeButton');
const resultEmpty = document.querySelector('#resultEmpty');
const resultContent = document.querySelector('#resultContent');
const resultError = document.querySelector('#resultError');
const cameraDialog = document.querySelector('#cameraDialog');
const cameraVideo = document.querySelector('#cameraVideo');
const cameraSelect = document.querySelector('#cameraSelect');
const cameraMessage = document.querySelector('#cameraMessage');
const writeCard = document.querySelector('.write-card');

let hasInk = false;
let strokes = [];
let redoStack = [];
let uploadedImage = null;
// (2026-12-16, 2.54) 칸 연습에서 고르거나 써 본 글. 있으면 쓰기에서 올린 사진을 이 글과 견주고, 없으면 사진은 글씨만 봅니다.
// 칸 연습을 열어 글을 바꾸거나 판에 써 본 뒤 닫을 때 정합니다. 쓰기 화면의 ‘비교 안 하기’로 뺄 수 있고, 새로 고침하면 사라집니다.
let tabletChosenText = '';
let tabletTextTouched = false;
// (2026-12-17, 2.57) 사진 보정의 흑백 대비 세기(0~100%). 100%가 예전 보정(2026-12-13 실측에서 PaddleOCR에 가장 좋았던 값)이고,
// 낮출수록 원래 회색에 가깝게 둡니다. 보정이 너무 진해 획이 뭉개지는 사진을 위해 사진 위 ‘보정본 보기’에서 조절합니다.
let photoContrast = (() => {
  try {
    const saved = localStorage.getItem('ttoBakContrast');
    const value = Number(saved);
    return saved !== null && Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 100;
  } catch {
    return 100;
  }
})();
let cameraStream = null;
let currentRequestImage = null;
let toastTimer;
let tesseractWorkerPromise = null;
let paddleOcrPromise = null;
let paddleOcrInstance = null;
let lastAnalysis = null;
let askAiImage = ''; // 'AI에게 물어보기'에서 복사할 글씨 사진(마지막 검사에 쓴 그림)
let solarProofreadAvailable = false;
let practicingCharacter = false;
let tabletPageIndex = 0;
let tabletLines = [];
let tabletPages = [];
let tabletStrokesByPage = [];
let tabletLayout = null;
let tabletResizeObserver = null;
let tabletAutoInspectTimer = null;
let tabletInspectBusy = false;
let tabletBoundaryFrame = 0;
let tabletSessionId = '';
// 손 터치 거르기(ink-guard.js)로 연결한 판. 쓰는 중인 획은 여기서 꺼냅니다.
let mainInk = null;
let tabletInk = null;
let penSeenAt = 0;
let analysisRunId = 0;

// (2026-12-17, 2.57) 검사 기록은 최근 100회까지 남깁니다(예전 30회라 오래된 검사가 보고서에서 빠졌음).
// 저장 공간을 아끼려고 작은 그림은 최근 40회에만 남깁니다.
const HISTORY_LIMIT = 100;
const HISTORY_IMAGE_LIMIT = 40;
function loadHistory() {
  try {
    const parsed = JSON.parse(localStorage.getItem('ttoBakReports') || '[]');
    return Array.isArray(parsed) ? parsed.filter((item) => item && typeof item === 'object') : [];
  } catch {
    // 손상된 기록 때문에 앱 전체가 멈추지 않도록 빈 기록으로 시작합니다.
    return [];
  }
}

function persistHistory() {
  analysisHistory.forEach((item, index) => { if (index >= HISTORY_IMAGE_LIMIT && item.writingImage) item.writingImage = ''; });
  try {
    localStorage.setItem('ttoBakReports', JSON.stringify(analysisHistory));
    return true;
  } catch {
    // 저장 공간이 부족하면 오래된 태블릿 미리보기 이미지부터 빼고 다시 저장합니다.
    analysisHistory = analysisHistory.map((item, index) => (index > 4 && item.writingImage ? { ...item, writingImage: '' } : item));
    try {
      localStorage.setItem('ttoBakReports', JSON.stringify(analysisHistory));
      showToast('기록을 저장했어요. 오래된 미리보기 이미지는 용량을 위해 제외했어요.');
      return true;
    } catch {
      showToast('기기 저장 공간이 부족해 보고서 기록을 저장하지 못했어요.');
      return false;
    }
  }
}

// ---------- 펜 전용 기능 ----------
// 웹 앱은 기기(iPad·갤럭시 탭 등)의 손바닥 인식 설정을 직접 켤 수 없습니다. 그래서 펜이 감지되면
// 앱 안에서 '펜 전용 모드'를 켜 손가락·손바닥 터치를 글씨로 쓰지 않고, 필압·펜 지우개·고해상도 입력을 씁니다.
const penSettings = {
  mode: ['auto', 'on', 'off'].includes(localStorage.getItem('ttoBakPenMode')) ? localStorage.getItem('ttoBakPenMode') : 'auto',
  pressure: localStorage.getItem('ttoBakPenPressure') !== 'off'
};
let penOnly = penSettings.mode === 'on' || (penSettings.mode === 'auto' && localStorage.getItem('ttoBakPenSeen') === '1');
let rejectedTouchHintAt = 0;

function updatePenUI() {
  document.querySelector('#penModeBadge')?.classList.toggle('hidden', !penOnly);
  const select = document.querySelector('#penModeSelect');
  if (select) select.value = penSettings.mode;
  const pressure = document.querySelector('#penPressureToggle');
  if (pressure) pressure.checked = penSettings.pressure;
}

// 펜이 화면에 닿거나 화면 위에 떠 있기만 해도(호버 지원 기기) 펜 전용 모드를 켭니다.
function notePen(event) {
  if (event.pointerType !== 'pen') return;
  penSeenAt = Date.now();
  if (penSettings.mode === 'auto' && !penOnly) {
    penOnly = true;
    localStorage.setItem('ttoBakPenSeen', '1');
    updatePenUI();
    showToast('펜이 감지되어 펜 전용 모드를 켰어요. 손바닥이 닿아도 글씨가 써지지 않아요.');
  }
}
['pointerover', 'pointerdown', 'pointermove'].forEach((type) => document.addEventListener(type, notePen, { capture: true, passive: true }));

// 어떤 입력을 글씨로 받을지(펜 전용 모드 등)만 정합니다. 여러 터치 가운데 쓰는 손가락을 고르고
// 손바닥을 걸러 내는 일은 ink-guard.js가 합니다(휴대폰·태블릿·터치 모니터 공통).
function allowPointer(event) {
  if (event.pointerType === 'mouse' && event.button !== 0) return false;
  notePen(event);
  if (event.pointerType === 'touch') {
    if (penOnly) {
      if (Date.now() - rejectedTouchHintAt > 8000 && Date.now() - penSeenAt > 2500) {
        rejectedTouchHintAt = Date.now();
        showToast('펜 전용 모드라 손가락으로는 써지지 않아요. 위쪽 ‘펜 모드’를 눌러 끌 수 있어요.');
      }
      return false;
    }
    if (Date.now() - penSeenAt < 4000) return false;
  }
  return true;
}

// 필압: 펜을 세게 누르면 굵게, 살살 누르면 가늘게. 점에 p(0~1)가 있으면 그 값을 씁니다.
function withPressure(point, event) {
  if (event.pointerType === 'pen' && penSettings.pressure && event.pressure > 0) point.p = Math.round(event.pressure * 100) / 100;
  return point;
}
function strokeWidth(base, point) {
  return Number.isFinite(point?.p) ? base * (0.45 + point.p * 1.1) : base;
}
// 펜은 1초에 수백 번 위치를 보내는데 브라우저가 묶어서 전달합니다. 묶인 위치까지 모두 써야 획이 매끄럽습니다.
function coalescedEvents(event) {
  const list = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : [];
  return list.length ? list : [event];
}
// 펜 지우개(뒤쪽 버튼)로 지나간 자리의 획을 통째로 지웁니다. 좌표는 0~1로 정규화된 값입니다.
function strokesAfterErase(strokeList, point, radiusX, radiusY) {
  return strokeList.filter((stroke) => !stroke.some((p) => ((p.x - point.x) / radiusX) ** 2 + ((p.y - point.y) / radiusY) ** 2 <= 1));
}

let analysisHistory = loadHistory();
const hangulInitials = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
const hangulVowels = [...'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'];
const diagnosticsText = hangulInitials.map((initial) => initial).join('');

function resizeCanvas(preserve = true) {
  const rect = wrap.getBoundingClientRect();
  if (rect.width < 2 || rect.height < 2) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.round(rect.width * ratio);
  canvas.height = Math.round(rect.height * ratio);
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.lineCap = 'round';
  context.lineJoin = 'round';
  context.strokeStyle = '#34483a';
  context.lineWidth = 3.2;
  if (preserve && strokes.length) redrawStrokes();
  else {
    if (!preserve) hasInk = false;
    updatePlaceholder();
  }
}

function updatePlaceholder() {
  placeholder.classList.toggle('is-hidden', hasInk || Boolean(uploadedImage));
  document.querySelector('#undoButton').disabled = strokes.length === 0 || Boolean(uploadedImage);
  document.querySelector('#saveCanvasImage').disabled = !hasInk || Boolean(uploadedImage);
  refreshUploadCompare();
}

// (2026-12-16, 2.54) 사진을 올려 두면 판 아래에 ‘무엇과 견주는지’를 알려 줍니다.
function refreshUploadCompare() {
  const box = document.querySelector('#uploadCompare');
  if (!box) return;
  box.classList.toggle('hidden', !uploadedImage);
  const clear = document.querySelector('#uploadCompareClear');
  clear.hidden = !tabletChosenText;
  const short = tabletChosenText.replace(/\s+/g, ' ');
  document.querySelector('#uploadCompareText').textContent = tabletChosenText
    ? `칸 연습에서 고른 글 ${withJosa(`‘${short.length > 24 ? `${short.slice(0, 24)}…` : short}’`, '과/와')} 견줘요.`
    : '올린 사진은 무엇을 썼든 글씨가 또렷하게 읽히는지만 살펴봐요. 인쇄한 연습지·도전지는 종이에 있는 글과 견줘요.';
}

// 검사할 때 견줄 글. 판에 쓴 글씨는 화면의 따라 쓸 문장(한 글자 연습이면 그 글자)과, 올린 사진은 칸 연습 글이 있을 때만 그 글과 견줍니다.
function writeTargetFor(fromBoard) {
  if (fromBoard) {
    const text = document.querySelector('#practicePrompt').textContent.trim();
    return { text, source: practicingCharacter ? 'character' : 'prompt' };
  }
  return tabletChosenText ? { text: tabletChosenText, source: 'tablet' } : { text: '', source: 'none' };
}

// 빨간 펜·맞춤법 점검에 넘길 글(한 글자 연습은 문장 비교를 하지 않습니다).
function redPenTargetFor(analysis) {
  if (!analysis) return '';
  if (analysis.mode === '태블릿 연습') return analysis.targetText || '';
  return analysis.practiceCharacter ? '' : analysis.target || '';
}
document.querySelector('#uploadCompareClear').addEventListener('click', () => {
  tabletChosenText = '';
  refreshUploadCompare();
  showToast('올린 사진은 이제 글씨만 살펴봐요.');
});

async function downloadDataURL(dataURL, filename) {
  const blob = await (await fetch(dataURL)).blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 1500);
}

// 보고서에 넣을 작은 미리보기 이미지를 만듭니다. 기기 저장 공간을 아끼려고 JPEG로 줄입니다.
async function makeThumbnail(source, maxSide = 360) {
  try {
    const image = await imageFromDataURL(source);
    const scale = Math.min(1, maxSide / Math.max(image.naturalWidth, image.naturalHeight));
    const output = document.createElement('canvas');
    output.width = Math.max(1, Math.round(image.naturalWidth * scale));
    output.height = Math.max(1, Math.round(image.naturalHeight * scale));
    const ctx = output.getContext('2d');
    ctx.fillStyle = '#fffefa';
    ctx.fillRect(0, 0, output.width, output.height);
    ctx.drawImage(image, 0, 0, output.width, output.height);
    return output.toDataURL('image/jpeg', 0.6);
  } catch {
    return '';
  }
}

function position(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

function drawStroke(points) {
  if (!points.length) return;
  const rect = canvas.getBoundingClientRect();
  if (points.some((point) => Number.isFinite(point.p))) {
    for (let index = 1; index < points.length; index += 1) drawCanvasSegment(points[index - 1], points[index], rect);
    if (points.length === 1) drawCanvasSegment(points[0], { ...points[0], x: points[0].x + 0.0005 }, rect);
    return;
  }
  context.lineWidth = 3.2;
  context.beginPath();
  context.moveTo(points[0].x * rect.width, points[0].y * rect.height);
  for (let index = 1; index < points.length; index += 1) context.lineTo(points[index].x * rect.width, points[index].y * rect.height);
  if (points.length === 1) context.lineTo(points[0].x * rect.width + 0.1, points[0].y * rect.height + 0.1);
  context.stroke();
}
function drawCanvasSegment(previous, point, rect = canvas.getBoundingClientRect()) {
  context.lineWidth = strokeWidth(3.2, point);
  context.beginPath();
  context.moveTo(previous.x * rect.width, previous.y * rect.height);
  context.lineTo(point.x * rect.width, point.y * rect.height);
  context.stroke();
}
function eraseOnCanvas(event) {
  const rect = canvas.getBoundingClientRect();
  const before = strokes.length;
  strokes = strokesAfterErase(strokes, position(event), 14 / rect.width, 14 / rect.height);
  if (strokes.length !== before) redrawStrokes();
}
mainInk = InkGuard.attach(canvas, {
  ready: () => true,
  allow: allowPointer,
  point: (event) => withPressure(position(event), event),
  start() {
    if (uploadedImage) removeUploadedImage();
    hasInk = true;
    updatePlaceholder();
  },
  draw(points, from) {
    if (from === 0) return drawStroke(points);
    const rect = canvas.getBoundingClientRect();
    for (let index = from; index < points.length; index += 1) drawCanvasSegment(points[index - 1], points[index], rect);
  },
  redraw: () => redrawStrokes(),
  commit(points) {
    strokes.push(points);
    redoStack = [];
    updatePlaceholder();
  },
  erase: eraseOnCanvas
});

function redrawStrokes() {
  const canvasRect = canvas.getBoundingClientRect();
  context.clearRect(0, 0, canvasRect.width, canvasRect.height);
  const live = mainInk?.live() || [];
  strokes.forEach(drawStroke);
  live.forEach(drawStroke);
  hasInk = strokes.length > 0 || live.length > 0;
  updatePlaceholder();
}

document.querySelector('#clearButton').addEventListener('click', () => {
  strokes = [];
  redoStack = [];
  clearPhotoState();
  photoPreview.classList.add('hidden');
  context.clearRect(0, 0, canvas.width, canvas.height);
  hasInk = false;
  if (practicingCharacter) document.querySelector('#practiceGuideOverlay').classList.remove('hidden');
  updatePlaceholder();
});
document.querySelector('#undoButton').addEventListener('click', () => {
  if (!strokes.length) return;
  redoStack.push(strokes.pop());
  redrawStrokes();
});
document.querySelector('#saveCanvasImage').addEventListener('click', async () => {
  const image = hasInk && !uploadedImage ? getCanvasImage() : null;
  if (!image) return showToast('먼저 저장할 글씨를 써주세요.');
  try {
    await downloadDataURL(image, `또박또박-손글씨-${new Date().toISOString().slice(0, 10)}.png`);
    showToast('쓴 글씨를 이미지로 저장했어요.');
  } catch {
    showToast('이미지를 저장하지 못했어요. 다시 시도해 주세요.');
  }
});

function updateFullscreenButton() {
  const active = document.fullscreenElement === writeCard || writeCard.classList.contains('focus-mode');
  const button = document.querySelector('#fullscreenToggle');
  button.setAttribute('aria-pressed', String(active));
  button.querySelector('span').textContent = active ? '화면 나가기' : '전체 화면';
  if (active && !document.fullscreenElement) button.title = '기기에서 전체 화면 기능을 지원하지 않아 화면 확대 모드로 표시 중이에요.';
  else button.removeAttribute('title');
  requestAnimationFrame(() => resizeCanvas(true));
}

document.querySelector('#fullscreenToggle').addEventListener('click', async () => {
  if (document.fullscreenElement === writeCard || writeCard.classList.contains('focus-mode')) {
    if (document.fullscreenElement === writeCard && document.exitFullscreen) {
      try { await document.exitFullscreen(); } catch { writeCard.classList.remove('focus-mode'); }
    } else writeCard.classList.remove('focus-mode');
    updateFullscreenButton();
    return;
  }
  if (writeCard.requestFullscreen) {
    try {
      await writeCard.requestFullscreen();
      writeCard.classList.remove('focus-mode');
      return;
    } catch { /* Safari/iOS 등 미지원 환경은 화면 확대 방식으로 전환합니다. */ }
  }
  writeCard.classList.add('focus-mode');
  updateFullscreenButton();
});
document.addEventListener('fullscreenchange', updateFullscreenButton);
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && writeCard.classList.contains('focus-mode')) {
    writeCard.classList.remove('focus-mode');
    updateFullscreenButton();
  }
});

function showToast(message) {
  const toast = document.querySelector('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 2800);
}

function loadImage(file) {
  if (!file || !file.type.startsWith('image/')) return showToast('이미지 파일을 선택해 주세요.');
  if (file.size > 10 * 1024 * 1024) return showToast('사진은 10MB 이하로 올려주세요.');
  const reader = new FileReader();
  reader.onload = () => {
    const image = new Image();
    image.onload = () => {
      const maxSide = 1800;
      const scale = Math.min(1, maxSide / Math.max(image.width, image.height));
      const output = document.createElement('canvas');
      output.width = Math.round(image.width * scale);
      output.height = Math.round(image.height * scale);
      output.getContext('2d').drawImage(image, 0, 0, output.width, output.height);
      setUploadedPhoto(output.toDataURL('image/jpeg', 0.88));
      context.clearRect(0, 0, canvas.width, canvas.height);
      strokes = [];
      redoStack = [];
      hasInk = false;
      updatePlaceholder();
      showToast('사진을 불러왔어요. 이제 분석해 보세요.');
    };
    image.src = reader.result;
  };
  reader.readAsDataURL(file);
}
photoInput.addEventListener('change', (event) => {
  loadImage(event.target.files?.[0]);
  event.target.value = '';
});
function removeUploadedImage() {
  clearPhotoState();
  photoPreview.classList.add('hidden');
  resetEnhancedPreview();
  updatePlaceholder();
}
document.querySelector('#removePhoto').addEventListener('click', removeUploadedImage);

// ---------- 사진 방향 (2026-12-17, 2.58) ----------
// 옆으로 눕거나 거꾸로 찍힌 사진은 글씨를 잘못 읽어 점수가 달라졌습니다. 그래서
// ① 사진 위 ↺ ↻ 단추로 90°씩 돌리고(수동), ② 사진을 올리거나 찍으면 0·180·90·270° 네 방향으로 읽어 보고
// 한글을 가장 많이·자신 있게 읽은 방향으로 돌립니다(자동, 설정에서 끌 수 있음).
// 돌릴 때마다 처음 사진(uploadedOriginal)에서 다시 돌려 그림 질이 떨어지지 않게 하고, 검사·기록·보고서는 돌린 사진을 씁니다.
// 인쇄한 도전지·연습지는 네 모서리 표시로 방향을 스스로 찾으므로 돌리지 않아도 됩니다.
let uploadedOriginal = null;
let photoRotation = 0;
let orientationToken = 0;
let orientationJob = null;
const autoOrientToggle = document.querySelector('#autoOrientToggle');
try { autoOrientToggle.checked = localStorage.getItem('ttoBakAutoOrient') !== '0'; } catch { /* 기본은 켬 */ }
autoOrientToggle.addEventListener('change', () => {
  try { localStorage.setItem('ttoBakAutoOrient', autoOrientToggle.checked ? '1' : '0'); } catch { /* 저장하지 못해도 이번에는 씁니다. */ }
});

function rotatedCanvas(image, degrees, maxSide = Infinity) {
  const width0 = image.naturalWidth || image.width;
  const height0 = image.naturalHeight || image.height;
  const scale = Math.min(1, maxSide / Math.max(width0, height0));
  const width = Math.max(1, Math.round(width0 * scale));
  const height = Math.max(1, Math.round(height0 * scale));
  const quarter = degrees % 180 !== 0;
  const output = document.createElement('canvas');
  output.width = quarter ? height : width;
  output.height = quarter ? width : height;
  const ctx = output.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, output.width, output.height);
  ctx.translate(output.width / 2, output.height / 2);
  ctx.rotate((degrees * Math.PI) / 180);
  ctx.drawImage(image, -width / 2, -height / 2, width, height);
  return output;
}

function showOrientationStatus(text) {
  const status = document.querySelector('#orientationStatus');
  status.textContent = text;
  status.hidden = !text;
}

function clearPhotoState() {
  uploadedImage = null;
  uploadedOriginal = null;
  photoRotation = 0;
  orientationToken += 1;
  orientationJob = null;
  showOrientationStatus('');
}

// 새 사진(올리기·카메라)을 받습니다. 자동 방향 맞추기가 켜져 있으면 뒤에서 방향을 살핍니다.
function setUploadedPhoto(dataURL) {
  clearPhotoState();
  uploadedOriginal = dataURL;
  uploadedImage = dataURL;
  uploadedPhoto.src = dataURL;
  resetEnhancedPreview();
  photoPreview.classList.remove('hidden');
  if (autoOrientToggle.checked) startAutoOrientation();
}

// 처음 사진에서 degrees(시계 방향)만큼 돌린 사진을 검사할 사진으로 씁니다.
async function applyPhotoRotation(degrees) {
  const original = uploadedOriginal;
  if (!original) return;
  photoRotation = ((degrees % 360) + 360) % 360;
  const rotated = photoRotation
    ? rotatedCanvas(await imageFromDataURL(original), photoRotation).toDataURL('image/jpeg', 0.9)
    : original;
  if (original !== uploadedOriginal) return;
  uploadedImage = rotated;
  uploadedPhoto.src = rotated;
  resetEnhancedPreview();
  updatePlaceholder();
}

function rotatePhotoBy(step) {
  if (!uploadedOriginal) return;
  // 손으로 돌리면 자동 확인은 멈춥니다(사용자가 고른 방향이 먼저).
  orientationToken += 1;
  orientationJob = null;
  showOrientationStatus('');
  applyPhotoRotation(photoRotation + step).catch(() => showToast('사진을 돌리지 못했어요.'));
}
document.querySelector('#rotatePhotoLeft').addEventListener('click', () => rotatePhotoBy(-90));
document.querySelector('#rotatePhotoRight').addEventListener('click', () => rotatePhotoBy(90));

// 읽은 글의 한글 수 × 자신감을 더한 값. 바르게 선 글씨일수록 크게 나옵니다.
// 주의(2.58 시험): PaddleOCR은 세로로 긴 글줄을 스스로 돌려 읽어서, 옆으로 누운 사진도 잘 읽습니다(90° 사진 0°에서 86.8점 > 바른 사진 80.2점).
// 그래서 가로로 누운 글줄(폭 ≥ 높이 × 0.8)에서 읽은 글자만 셉니다. 줄 순서·칸 검사는 글줄이 가로여야 맞습니다.
function boxIsLevel(item) {
  const points = Array.isArray(item.poly) ? item.poly : [];
  if (!points.length) return true;
  const xs = points.map((point) => point[0]);
  const ys = points.map((point) => point[1]);
  return Math.max(...xs) - Math.min(...xs) >= (Math.max(...ys) - Math.min(...ys)) * 0.8;
}
function hangulReadScore(items) {
  let score = 0;
  let characters = 0;
  items.filter(boxIsLevel).forEach((item) => {
    const count = (String(item.text || '').match(/[가-힣]/g) || []).length;
    const confidence = Number.isFinite(item.score) ? item.score : 0;
    score += count * confidence;
    characters += count;
  });
  return { score: Math.round(score * 10) / 10, characters, confidence: characters ? Math.round((score / characters) * 100) / 100 : 0 };
}

// 네 방향으로 읽어 보고 돌릴 각도를 고릅니다. 바른 방향(0°)이 충분히 잘 읽히면 나머지는 읽지 않습니다.
// 다른 방향이 0°보다 30% 넘게, 3점 넘게 좋을 때만 돌립니다(애매하면 그대로 둠).
async function detectPhotoOrientation(source, isCurrent = () => true) {
  const ocr = await getPaddleOcr();
  const prepared = await prepareOcrImage(source, { contrast: 1 });
  const results = [];
  for (const degrees of [0, 180, 90, 270]) {
    if (!isCurrent()) return null;
    const [result] = await ocr.predict(rotatedCanvas(prepared, degrees, 960));
    results.push({ degrees, ...hangulReadScore(result?.items || []) });
    if (degrees === 0 && results[0].characters >= 8 && results[0].confidence >= 0.85) break;
  }
  const base = results[0];
  const best = results.reduce((top, item) => (item.score > top.score ? item : top), base);
  const turn = best.degrees !== 0 && best.score >= base.score * 1.3 && best.score - base.score >= 3 ? best.degrees : 0;
  return { turn, results };
}

// (2.58) 연습지 화면에서 올린 표시 없는 칸 종이(미리 보기 없이 바로 검사)도 같은 방법으로 세웁니다.
// 돌려야 하면 돌린 사진(dataURL)을, 아니면 null을 돌려줍니다. 설정에서 자동 맞추기를 끄면 늘 null.
window.turnPhotoUpright = async (source) => {
  if (!autoOrientToggle.checked) return null;
  const found = await detectPhotoOrientation(source);
  window.lastOrientationCheck = found; // 시험·점검용
  if (!found?.turn) return null;
  const turned = rotatedCanvas(await imageFromDataURL(source), found.turn).toDataURL('image/jpeg', 0.9);
  showToast(`사진이 ${found.turn === 180 ? '거꾸로' : '옆으로'} 있어서 바르게 돌려 검사했어요.`);
  return turned;
};

function startAutoOrientation() {
  const token = ++orientationToken;
  const original = uploadedOriginal;
  const isCurrent = () => token === orientationToken && original === uploadedOriginal;
  showOrientationStatus('방향 확인 중…');
  orientationJob = detectPhotoOrientation(original, isCurrent).then(async (found) => {
    if (!found || !isCurrent()) return;
    window.lastOrientationCheck = found; // 시험·점검용
    if (found.turn) {
      await applyPhotoRotation(found.turn);
      showToast(`사진이 ${found.turn === 180 ? '거꾸로' : '옆으로'} 있어서 바르게 돌렸어요. 틀렸으면 ↺ ↻ 단추로 고쳐 주세요.`);
    }
  }).catch(() => { /* 방향을 살피지 못하면 그대로 둡니다. */ }).finally(() => {
    if (token === orientationToken) {
      showOrientationStatus('');
      orientationJob = null;
    }
  });
}

// 원본 사진과 OCR에 실제로 들어가는 보정본(자르기·칸선 지우기·대비)을 번갈아 보여줍니다.
// (2026-12-17, 2.57) 보정본을 보는 동안 ‘대비’ 막대로 흑백 대비 세기를 바꾸면 보정본이 바로 다시 그려지고, 검사에도 그 세기를 씁니다.
const enhancedToggle = document.querySelector('#toggleEnhancedPreview');
const contrastControl = document.querySelector('#contrastControl');
const contrastRange = document.querySelector('#contrastRange');
function resetEnhancedPreview() {
  enhancedToggle.setAttribute('aria-pressed', 'false');
  enhancedToggle.textContent = '보정본 보기';
  enhancedToggle.disabled = false;
  contrastControl.hidden = true;
}
let enhancedRenderId = 0;
async function renderEnhancedPreview() {
  const source = uploadedImage;
  if (!source) return false;
  const renderId = ++enhancedRenderId;
  const prepared = await prepareOcrImage(source);
  if (source !== uploadedImage || renderId !== enhancedRenderId) return false;
  uploadedPhoto.src = prepared.toDataURL('image/jpeg', 0.9);
  return true;
}
enhancedToggle.addEventListener('click', async () => {
  if (!uploadedImage) return;
  if (enhancedToggle.getAttribute('aria-pressed') === 'true') {
    enhancedRenderId += 1;
    uploadedPhoto.src = uploadedImage;
    resetEnhancedPreview();
    return;
  }
  if (!document.querySelector('#autoCropToggle').checked) return showToast('‘사진 자동 보정’을 켜면 보정본을 볼 수 있어요.');
  enhancedToggle.disabled = true;
  enhancedToggle.textContent = '보정 중…';
  try {
    if (!await renderEnhancedPreview()) return;
    enhancedToggle.setAttribute('aria-pressed', 'true');
    enhancedToggle.textContent = '원본 보기';
    contrastControl.hidden = false;
  } catch {
    showToast('보정본을 만들지 못했어요.');
    enhancedToggle.textContent = '보정본 보기';
  } finally {
    enhancedToggle.disabled = false;
  }
});
function showContrastValue() {
  contrastRange.value = String(photoContrast);
  document.querySelector('#contrastValue').textContent = `${photoContrast}%`;
}
showContrastValue();
let contrastTimer;
contrastRange.addEventListener('input', () => {
  photoContrast = Math.max(0, Math.min(100, Math.round(Number(contrastRange.value) || 0)));
  showContrastValue();
  try { localStorage.setItem('ttoBakContrast', String(photoContrast)); } catch { /* 저장하지 못해도 이번에는 씁니다. */ }
  clearTimeout(contrastTimer);
  contrastTimer = setTimeout(() => {
    if (enhancedToggle.getAttribute('aria-pressed') === 'true') renderEnhancedPreview().catch(() => showToast('보정본을 만들지 못했어요.'));
  }, 180);
});

function getCanvasImage() {
  if (uploadedImage) return uploadedImage;
  if (!hasInk) return null;
  const output = document.createElement('canvas');
  const rect = canvas.getBoundingClientRect();
  output.width = Math.round(rect.width * 2);
  output.height = Math.round(rect.height * 2);
  const outputContext = output.getContext('2d');
  outputContext.fillStyle = '#fffefa';
  outputContext.fillRect(0, 0, output.width, output.height);
  outputContext.drawImage(canvas, 0, 0, output.width, output.height);
  lastBoardImage = output.toDataURL('image/png');
  return lastBoardImage;
}
let lastBoardImage = null; // 판에서 만든 그림인지 알아보는 데 씁니다(다시 시도 단추로 같은 그림을 다시 읽을 때도).

// (2026-12-15, 2.48) 판에 쓴 글씨를 글씨 읽기에 맞는 크기로 바꿉니다.
// 판은 크게(한 글자 200px 넘게) 쓰고 획은 가늘어서, PaddleOCR가 글자 줄을 찾지 못하고 '/' 하나만 읽었습니다.
// 사용자 판 그림 시험: 그대로 '/', 줄 높이를 60~80px로 줄이고 획을 조금 두껍게 하면 '봄이 오면'(95%).
// 잉크만 남겨 줄 높이(잉크가 가장 많은 줄)를 line(px)으로 맞추고, 획 굵기를 줄 높이 × strokeRatio로 맞춥니다.
async function boardImageForOcr(source, { line = 64, strokeRatio = 0.06 } = {}) {
  const image = await imageFromDataURL(source);
  const width = image.naturalWidth;
  const height = image.naturalHeight;
  const work = document.createElement('canvas');
  work.width = width;
  work.height = height;
  const workContext = work.getContext('2d', { willReadFrequently: true });
  workContext.drawImage(image, 0, 0);
  const pixels = workContext.getImageData(0, 0, width, height).data;
  const ink = new Uint8Array(width * height);
  const rowInk = new Uint32Array(height);
  let minX = width; let maxX = -1; let minY = height; let maxY = -1; let area = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 4;
      if (pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114 >= 160) continue;
      ink[y * width + x] = 1;
      rowInk[y] += 1;
      area += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (area < 20) return source;
  // 획 굵기 ≈ 2 × 넓이 ÷ 테두리 길이.
  let boundary = 0;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const at = y * width + x;
      if (!ink[at]) continue;
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1 || !ink[at - 1] || !ink[at + 1] || !ink[at - width] || !ink[at + width]) boundary += 1;
    }
  }
  const strokeWidth = boundary ? (2 * area) / boundary : 4;
  // 글줄: 잉크가 있는 가로줄 묶음. 획이 끊긴 정도의 틈은 잇고, 이웃 묶음과의 틈이 작은 쪽 높이의 30%보다 좁으면
  // 한 줄(‘오’의 ㅇ과 ㅗ처럼)로 합칩니다. 줄 사이 틈은 보통 그보다 넓습니다. 잉크가 가장 많은 묶음의 높이를 줄 높이로 봅니다.
  const tinyGap = Math.max(2, Math.round(strokeWidth * 1.5));
  const bands = [];
  for (let y = minY; y <= maxY; y += 1) {
    if (!rowInk[y]) continue;
    const last = bands[bands.length - 1];
    if (last && y - last.end <= tinyGap) { last.end = y; last.ink += rowInk[y]; } else bands.push({ start: y, end: y, ink: rowInk[y] });
  }
  for (let merged = true; merged && bands.length > 1;) {
    merged = false;
    for (let index = 0; index < bands.length - 1; index += 1) {
      const upper = bands[index];
      const lower = bands[index + 1];
      const smaller = Math.min(upper.end - upper.start + 1, lower.end - lower.start + 1);
      if (lower.start - upper.end - 1 < smaller * 0.3) {
        bands.splice(index, 2, { start: upper.start, end: lower.end, ink: upper.ink + lower.ink });
        merged = true;
        break;
      }
    }
  }
  const main = bands.reduce((best, band) => (band.ink > best.ink ? band : best), bands[0]);
  const scale = Math.max(0.08, Math.min(3, line / Math.max(8, main.end - main.start + 1)));
  const pad = Math.round(line * 0.5);
  const boxWidth = maxX - minX + 1;
  const boxHeight = maxY - minY + 1;
  const mask = document.createElement('canvas');
  mask.width = boxWidth;
  mask.height = boxHeight;
  const maskContext = mask.getContext('2d');
  const maskData = maskContext.createImageData(boxWidth, boxHeight);
  for (let y = 0; y < boxHeight; y += 1) {
    for (let x = 0; x < boxWidth; x += 1) {
      if (!ink[(y + minY) * width + x + minX]) continue;
      const index = (y * boxWidth + x) * 4;
      maskData.data[index] = 20; maskData.data[index + 1] = 20; maskData.data[index + 2] = 20; maskData.data[index + 3] = 255;
    }
  }
  maskContext.putImageData(maskData, 0, 0);
  const output = document.createElement('canvas');
  output.width = Math.round(boxWidth * scale) + pad * 2;
  output.height = Math.round(boxHeight * scale) + pad * 2;
  const outputContext = output.getContext('2d');
  outputContext.fillStyle = '#fff';
  outputContext.fillRect(0, 0, output.width, output.height);
  const radius = Math.max(0, Math.round((line * strokeRatio - strokeWidth * scale) / 2));
  for (let dy = -radius; dy <= radius; dy += 1) {
    for (let dx = -radius; dx <= radius; dx += 1) {
      if (dx * dx + dy * dy <= radius * radius) outputContext.drawImage(mask, pad + dx, pad + dy, boxWidth * scale, boxHeight * scale);
    }
  }
  return output.toDataURL('image/png');
}

// 판 글씨를 두 크기로 읽어 ‘믿을 만한 한글 글자 수’(글자 수 × 확신도)가 큰 쪽을 씁니다.
// 사용자 판 그림: 줄 64px → ‘봄이오면’(94%), 72px → ‘이오면’(98%). 한 크기만으로는 어느 쪽도 늘 맞지 않았습니다.
// 서버 엔진(유료 API)은 한 번만 읽습니다.
async function readBoardWriting(image, provider, onProgress) {
  const passes = provider === 'paddle' || provider === 'local'
    ? [{ line: 64, strokeRatio: 0.06 }, { line: 72, strokeRatio: 0.05 }]
    : [{ line: 64, strokeRatio: 0.06 }];
  const hangulCount = (text) => (String(text || '').match(/[가-힣]/g) || []).length;
  let best = null;
  for (const pass of passes) {
    const prepared = await boardImageForOcr(image, pass).catch(() => image);
    const data = await recognizeImageWithProvider(prepared, provider, onProgress, { photoCrop: false });
    const words = Array.isArray(data.words) && data.words.length ? data.words : [{ text: data.text, confidence: data.confidence }];
    const score = words.reduce((sum, word) => sum + hangulCount(word.text) * (Number.isFinite(word.confidence) ? word.confidence : 0.5), 0);
    if (!best || score > best.score) best = { data, score };
  }
  return best.data;
}

function imageFromDataURL(source) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error('사진을 읽지 못했어요.'));
    image.src = source;
  });
}

function findHandwritingCrop(imageData, width, height) {
  const pixels = imageData.data;
  const rowInk = new Uint32Array(height);
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;
  // 세로 A4 사진은 인쇄된 제목(위)과 바닥글(아래)을 피하려고 위 12%·아래 8%를 건너뜁니다.
  // 가로 이미지(태블릿 연습 저장본 등)는 첫 줄이 맨 위에 붙어 있어 전체 높이를 봅니다.
  const portraitPage = height > width * 1.15;
  const startAt = portraitPage ? Math.floor(height * 0.12) : 0;
  const endAt = portraitPage ? Math.floor(height * 0.92) : height;
  for (let y = startAt; y < endAt; y += 1) {
    let count = 0;
    for (let x = 0; x < width; x += 2) {
      const index = (y * width + x) * 4;
      const gray = Math.round(pixels[index] * 0.299 + pixels[index + 1] * 0.587 + pixels[index + 2] * 0.114);
      if (gray < 148) {
        count += 1;
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
    rowInk[y] = count;
  }
  const rowLimit = Math.max(3, Math.floor(width * 0.0015));
  let qualifyingMin = height;
  let qualifyingMax = 0;
  let qualifyingRows = 0;
  for (let y = startAt; y < endAt; y += 1) {
    if (rowInk[y] >= rowLimit && rowInk[y] < width * 0.22) {
      qualifyingMin = Math.min(qualifyingMin, y);
      qualifyingMax = Math.max(qualifyingMax, y);
      qualifyingRows += 1;
    }
  }
  if (qualifyingRows < Math.max(8, height * 0.008) || qualifyingMax - qualifyingMin < height * 0.025 || maxX <= minX) return null;
  const padX = Math.round(width * 0.025);
  const padY = Math.round(height * 0.018);
  const x = Math.max(0, minX - padX);
  const y = Math.max(0, qualifyingMin - padY);
  const right = Math.min(width, maxX + padX);
  const bottom = Math.min(height, qualifyingMax + padY);
  if ((right - x) * (bottom - y) < width * height * 0.004) return null;
  return { x, y, width: right - x, height: bottom - y };
}

// options.photoCrop=false: 태블릿 필기처럼 이미 깨끗한 이미지는 A4 사진용 자르기(위 12%·아래 8% 제외)를 건너뜁니다.
async function prepareOcrImage(source, options = {}) {
  const image = await imageFromDataURL(source);
  const limit = 1500;
  const scale = Math.min(1, limit / Math.max(image.naturalWidth, image.naturalHeight));
  const original = document.createElement('canvas');
  original.width = Math.max(1, Math.round(image.naturalWidth * scale));
  original.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const originalContext = original.getContext('2d', { willReadFrequently: true });
  originalContext.drawImage(image, 0, 0, original.width, original.height);

  const autoCrop = document.querySelector('#autoCropToggle').checked;
  if (!autoCrop) return original;

  let sourceCanvas = original;
  try {
    const bounds = options.photoCrop === false ? null : findHandwritingCrop(originalContext.getImageData(0, 0, original.width, original.height), original.width, original.height);
    if (bounds) {
      sourceCanvas = document.createElement('canvas');
      sourceCanvas.width = bounds.width;
      sourceCanvas.height = bounds.height;
      sourceCanvas.getContext('2d').drawImage(original, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
    }
  } catch { /* 접근할 수 없는 이미지면 전체 이미지를 그대로 씁니다. */ }

  const multiplier = sourceCanvas.width < 1200 ? Math.min(2, 1200 / sourceCanvas.width) : 1;
  const prepared = document.createElement('canvas');
  prepared.width = Math.max(1, Math.round(sourceCanvas.width * multiplier));
  prepared.height = Math.max(1, Math.round(sourceCanvas.height * multiplier));
  const preparedContext = prepared.getContext('2d', { willReadFrequently: true });
  preparedContext.fillStyle = '#fff';
  preparedContext.fillRect(0, 0, prepared.width, prepared.height);
  preparedContext.drawImage(sourceCanvas, 0, 0, prepared.width, prepared.height);
  const frame = preparedContext.getImageData(0, 0, prepared.width, prepared.height);
  const histogram = new Uint32Array(256);
  const grays = new Uint8ClampedArray(prepared.width * prepared.height);
  const removeGuides = options.removeGuides !== false;
  for (let index = 0, pixel = 0; index < frame.data.length; index += 4, pixel += 1) {
    const red = frame.data[index];
    const green = frame.data[index + 1];
    const blue = frame.data[index + 2];
    let gray = Math.round(red * 0.299 + green * 0.587 + blue * 0.114);
    // 연습지의 초록 칸선·파랑/빨강 줄·옅은 안내 글자는 '밝고 색이 있는' 픽셀이라 종이색으로 지웁니다.
    // 2026-12-13 실측(여러 줄 샘플 5장, PaddleOCR 평균 글자 오류): 지우지 않음 8.8% · 이 값(밝기≥115, 채도≥16) 8.0% ·
    // 밝기≥120·채도≥10 21.6%(샘플 05의 청회색 잉크까지 지워짐). 기준을 낮추면 파랑 펜 글씨가 사라질 수 있습니다.
    if (removeGuides && gray >= 115 && Math.max(red, green, blue) - Math.min(red, green, blue) >= 16) gray = 255;
    grays[pixel] = gray;
    histogram[gray] += 1;
  }
  const total = prepared.width * prepared.height;
  const percentile = (fraction) => {
    const target = total * fraction;
    let sum = 0;
    for (let gray = 0; gray < 256; gray += 1) {
      sum += histogram[gray];
      if (sum >= target) return gray;
    }
    return 255;
  };
  // 주의: 검은점(하위 6%)이 종이 밝기 안에 잡혀 보정본 배경이 회색으로 거칠게 보이지만, 획을 굵고 진하게 만들어
  // PaddleOCR 인식에는 오히려 유리했습니다. 2026-12-13 실측(여러 줄 샘플 5장): 이 방식 평균 9% vs
  // '종이=흰색' 방식(검은점 0.5%·흰점 50%) 11%. 바꾸려면 같은 샘플로 다시 비교하세요.
  let low = Math.max(35, percentile(0.06));
  const high = Math.min(250, percentile(0.96));
  // 2026-12-13 수정: 화면 필기·도전 채점처럼 흰 바탕에 글씨가 6%도 안 되는 깨끗한 이미지는 검은점·흰점이 모두 종이색(255)이라
  // 이미지 전체가 한 색으로 칠해져 OCR이 아무것도 읽지 못했습니다. 이때만 검은점을 종이보다 120 어둡게 둡니다(사진은 그대로).
  if (high - low < 20) low = Math.max(0, high - 120);
  const range = Math.max(80, high - low);
  // (2026-12-17, 2.57) 대비 세기: 사진(photoCrop을 끄지 않은 경우)에만 사용자가 고른 세기를 씁니다. 판 글씨·칸 조각 같은 앱이 만든 그림은 늘 100%.
  // 세기 s일 때 결과 = 회색 + s × (늘린 값 − 회색). s=1이면 예전과 똑같습니다.
  const strength = Number.isFinite(options.contrast) ? options.contrast : options.photoCrop === false ? 1 : photoContrast / 100;
  for (let index = 0, pixel = 0; index < frame.data.length; index += 4, pixel += 1) {
    const gray = grays[pixel];
    const stretched = ((gray - low) / range) * 255;
    const adjusted = Math.round(Math.max(0, Math.min(255, gray + strength * (stretched - gray))));
    frame.data[index] = adjusted;
    frame.data[index + 1] = adjusted;
    frame.data[index + 2] = adjusted;
  }
  preparedContext.putImageData(frame, 0, 0);
  return prepared;
}

function keepKoreanOcrText(value) {
  return String(value || '')
    .replace(/[A-Za-z]+/g, '')
    .replace(/[\u0000-\u001f]/g, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/^[\s\d.,:;!?·•'"()[\]{}\-_]+|[\s\d.,:;!?·•'"()[\]{}\-_]+$/g, '')
    .trim();
}

function setLoading(loading) {
  analyzeButton.disabled = loading;
  analyzeButton.querySelector('.analyze-text').textContent = loading ? '글씨 읽는 중…' : '검사하기';
  document.querySelector('#resultLoadingText').textContent = '글씨를 읽는 중이에요…';
  document.querySelector('#resultLoading').classList.toggle('hidden', !loading);
}
function confidencePercent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.round(Math.max(0, Math.min(1, value)) * 100);
}
// ---------- 빨간 펜 교정 ----------
// 쓴 문장(읽힌 글)과 바른 문장을 글자 단위로 맞춰 보고, 다른 곳만 선생님 빨간 펜처럼 표시합니다.
// 바른 문장: 따라 쓸 문장이 있으면 그 문장, 없으면 규칙 기반 맞춤법·띄어쓰기 점검이 고친 문장.
function alignCharacters(written, correct) {
  const rows = written.length + 1;
  const columns = correct.length + 1;
  const table = Array.from({ length: rows }, () => new Uint16Array(columns));
  for (let i = 0; i < rows; i += 1) table[i][0] = i;
  for (let j = 0; j < columns; j += 1) table[0][j] = j;
  // 빈칸과 글자를 서로 바꾸는 것은 비싸게 매겨, 띄어쓰기 실수는 '띄어 써요/붙여 써요'로 따로 보이게 합니다.
  const substitution = (a, b) => (a === b ? 0 : (a === ' ') !== (b === ' ') ? 3 : 1);
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < columns; j += 1) {
      table[i][j] = Math.min(table[i - 1][j] + 1, table[i][j - 1] + 1, table[i - 1][j - 1] + substitution(written[i - 1], correct[j - 1]));
    }
  }
  const operations = [];
  let i = written.length;
  let j = correct.length;
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && table[i][j] === table[i - 1][j - 1] + substitution(written[i - 1], correct[j - 1])) {
      operations.push({ type: written[i - 1] === correct[j - 1] ? 'same' : 'change', written: written[i - 1], correct: correct[j - 1] });
      i -= 1; j -= 1;
    } else if (i > 0 && table[i][j] === table[i - 1][j] + 1) {
      operations.push({ type: 'extra', written: written[i - 1] });
      i -= 1;
    } else {
      operations.push({ type: 'missing', correct: correct[j - 1] });
      j -= 1;
    }
  }
  return operations.reverse();
}
function correctionHTML(written, correct) {
  const operations = alignCharacters(Array.from(written), Array.from(correct));
  let fixes = 0;
  const html = operations.map((operation) => {
    if (operation.type === 'same') return escapeHTML(operation.written);
    fixes += 1;
    if (operation.type === 'change') return `<span class="redpen"><del>${escapeHTML(operation.written)}</del><ins>${escapeHTML(operation.correct)}</ins></span>`;
    if (operation.type === 'extra') {
      return operation.written === ' '
        ? '<span class="redpen mark" title="붙여 써요" aria-label="붙여 써요">⌒</span>'
        : `<span class="redpen"><del>${escapeHTML(operation.written)}</del></span>`;
    }
    return operation.correct === ' '
      ? '<span class="redpen mark" title="띄어 써요" aria-label="띄어 써요">∨</span>'
      : `<span class="redpen"><ins>${escapeHTML(operation.correct)}</ins></span>`;
  }).join('');
  return { html, fixes };
}
const flowText = (value) => String(value || '').replace(/\s*\n+\s*/g, ' ').replace(/[ \t]{2,}/g, ' ').trim();
const withoutPunctuation = (value) => flowText(String(value || '').replace(/[^가-힣0-9A-Za-z\s]/g, ' '));
// 쓴 문장을 빨간 펜으로 고쳐 보여 줍니다. 고친 곳 수를 돌려줍니다.
function showRedPen(text, target = '', element = document.querySelector('#recognizedText'), note = document.querySelector('#redPenNote')) {
  const written = flowText(text);
  let html = '';
  let fixes = 0;
  let message = '';
  const targetHangul = comparisonText(target);
  const cer = targetHangul.length >= 2 ? characterErrorRate(target, written) : null;
  if (cer !== null && cer <= 0.6) {
    // 따라 쓴 문장과 비교: 문장 부호는 글씨 읽기에서 자주 빠져서 비교하지 않습니다.
    ({ html, fixes } = correctionHTML(withoutPunctuation(written), withoutPunctuation(target)));
    message = '빨간 글자는 따라 쓸 문장과 다른 곳이에요. ∨는 띄어 쓰기, ⌒는 붙여 쓰기예요. 글씨가 잘못 읽혔을 수도 있으니 확인해 봐요.';
  } else if (window.KoreanCheck && written) {
    const checked = window.KoreanCheck.check(written);
    if (checked.corrected !== written) {
      ({ html, fixes } = correctionHTML(written, checked.corrected));
      message = '빨간 글자는 맞춤법·띄어쓰기 규칙으로 고친 곳이에요. ∨는 띄어 쓰기, ⌒는 붙여 쓰기예요.';
    }
  }
  if (fixes) {
    element.innerHTML = html;
    if (note) { note.textContent = message; note.classList.remove('hidden'); }
  } else {
    element.textContent = written || text;
    if (note) note.classList.add('hidden');
  }
  return fixes;
}

// 단어별 인식률: 낮은 단어만 바로 보여 주고, 전체는 접어 둡니다(글이 길 때 결과가 끝없이 길어지지 않게).
function renderWordChips(words, container = document.querySelector('#wordList')) {
  container.replaceChildren();
  const list = (words || []).filter((word) => word.text);
  if (!list.length) return;
  const makeChip = (word) => {
    const chip = document.createElement('span');
    const percent = confidencePercent(word.confidence);
    chip.className = `word-chip${percent !== null && percent < 70 ? ' low' : ''}`;
    chip.textContent = percent === null ? word.text : `${word.text} · ${percent}%`;
    return chip;
  };
  const low = list.filter((word) => { const percent = confidencePercent(word.confidence); return percent !== null && percent < 70; });
  if (low.length) {
    const label = document.createElement('span');
    label.className = 'word-list-label';
    label.textContent = '흐리게 읽힌 단어';
    container.append(label, ...low.map(makeChip));
  }
  const details = document.createElement('details');
  details.className = 'word-details';
  const summary = document.createElement('summary');
  summary.textContent = `단어별 인식률 모두 보기 (${list.length}개)`;
  const all = document.createElement('div');
  all.className = 'word-list';
  all.append(...list.map(makeChip));
  details.append(summary, all);
  container.append(details);
}

// 원형 점수: 값에 따라 색을 바꿉니다(초록 85↑, 주황 60↑, 빨강).
function setConfidenceRing(percent, label = '점수') {
  const ring = document.querySelector('#confidenceRing');
  if (!ring) return;
  ring.style.setProperty('--value', String(percent ?? 0));
  ring.style.setProperty('--ring', percent === null ? '#cfd8cc' : percent >= 85 ? '#2f7d5b' : percent >= 60 ? '#e9962e' : '#c94a44');
  document.querySelector('#confidenceLabel').textContent = percent === null ? '—' : label === '점수' ? String(percent) : `${percent}%`;
  document.querySelector('#confidenceRingLabel').textContent = label;
}

// ---------- 문장 일치 · 점수 (2026-12-13) ----------
// 읽힘(OCR 확신도)만 보면 다른 문장을 써도 100%가 나옵니다. 그래서 따라 쓸 문장과 읽힌 글을 글자 단위로 비교한
// ‘문장 일치’를 따로 재고, 원 안의 점수는 문장 일치를 중심으로 읽힘을 조금 더해 냅니다. 모두 참고값입니다.
// 문장 일치 = 1 − 글자 오류율(한글만 비교, 빠진 글자·더 쓴 글자·다른 글자 모두 셈). 비교할 문장이 없으면 null.
function targetMatchPercent(target, recognized) {
  if (!comparisonText(target).length) return null;
  if (!comparisonText(recognized).length) return 0;
  const rate = characterErrorRate(target, recognized);
  return Number.isFinite(rate) ? Math.max(0, Math.round((1 - rate) * 100)) : null;
}

// 한 글자 따라 쓰기: 여러 번 써도 되므로, 읽힌 한글 가운데 그 글자인 비율로 봅니다.
function practiceMatchPercent(character, recognized) {
  const read = [...comparisonText(recognized)];
  if (!comparisonText(character).length) return null;
  if (!read.length) return 0;
  return Math.round((read.filter((item) => item === character).length / read.length) * 100);
}

// 점수 = 문장 일치 × (0.6 + 0.4 × 읽힘). 다른 문장을 쓰면 아무리 잘 읽혀도 낮고, 맞게 썼으면 읽힘에 따라 60~100%.
function writingScore(match, read) {
  if (!Number.isFinite(match)) return Number.isFinite(read) ? read : null;
  if (!Number.isFinite(read)) return match;
  return Math.round(match * (0.6 + 0.4 * (read / 100)));
}

// (2026-12-14, 2.39) 같은 문장을 여러 번 이어 쓴 글: 한 번씩 나눠 견주고(연습지 검사와 같은 방법) 가장 잘 맞는 번을 문장 일치로 씁니다.
// 연습지 머리말(‘연습할 내용: …’)까지 읽힌 사진은 인쇄된 문장이 한 번으로 셈해지므로 쓰지 않습니다.
const CHALLENGE_HEADER_PATTERN = /바른\s*글씨\s*도전지|도전\s*전에\s*먼저|본보기\s*글자\s*바로/;
const WORKSHEET_HEADER_PATTERN = /연습할\s*내용|칸\s*[×x]?\s*\d+\s*줄|바른\s*글씨\s*공책|따라\s*쓰기\s*연습지|나만의\s*글씨\s*연습지|바른\s*글씨\s*도전지|도전\s*전에\s*먼저|본보기\s*글자\s*바로/;
function repeatedMatch(target, recognized) {
  const goal = [...comparisonText(target)];
  const read = [...comparisonText(recognized)];
  if (!window.WorksheetScan || goal.length < 2 || read.length < goal.length * 1.6 || WORKSHEET_HEADER_PATTERN.test(String(recognized || ''))) return null;
  const { repetitions } = WorksheetScan.alignRepetitions(read, goal);
  const tolerance = Math.floor(goal.length * 0.12);
  const scores = repetitions
    .filter((item) => goal.length - item.end <= tolerance)
    .map((item) => Math.max(0, 1 - (item.sub + item.ins + item.del + goal.length - item.end) / goal.length));
  if (scores.length < 2) return null;
  return { count: scores.length, best: Math.round(Math.max(...scores) * 100) };
}

function matchForAnalysis(analysis) {
  if (!analysis) return null;
  if (analysis.mode === '태블릿 연습') {
    const lines = String(analysis.targetText || '').split(/\n+/).filter((line) => line.trim());
    const read = analysis.tabletOcrText || analysis.text;
    const candidates = [analysis.targetText, ...lines].map((line) => targetMatchPercent(line, read)).filter(Number.isFinite);
    return candidates.length ? Math.max(...candidates) : null;
  }
  if (analysis.practiceCharacter) return practiceMatchPercent(analysis.practiceCharacter, analysis.text);
  // (2026-12-16, 2.54) 칸 연습 글은 여러 줄일 수 있어, 칸 연습 검사처럼 글 전체와 줄마다 견주어 가장 잘 맞는 값을 씁니다.
  const lines = analysis.targetSource === 'tablet' ? String(analysis.target || '').split(/\n+/).filter((line) => line.trim()) : [];
  const single = [analysis.target, ...(lines.length > 1 ? lines : [])]
    .map((line) => targetMatchPercent(line, analysis.text)).filter(Number.isFinite)
    .reduce((best, value) => (best === null || value > best ? value : best), null);
  const repeated = repeatedMatch(analysis.target, analysis.text);
  analysis.repeatCount = repeated && repeated.best > (single ?? 0) ? repeated.count : 0;
  return analysis.repeatCount ? repeated.best : single;
}

// 받침에 따라 조사를 고릅니다: withJosa('글자', '과/와') → '글자와'.
function withJosa(word, pair) {
  const [withFinal, withoutFinal] = pair.split('/');
  const last = [...String(word).replace(/[^가-힣]/g, '')].pop();
  const hasFinal = last ? (last.charCodeAt(0) - 0xac00) % 28 !== 0 : true;
  return `${word}${hasFinal ? withFinal : withoutFinal}`;
}

function scoreMessage(match, read, what) {
  if (!Number.isFinite(match)) {
    if (!Number.isFinite(read)) return '이번 결과에서 인식률을 받을 수 없었어요. 읽힌 문장을 확인해 주세요.';
    return read >= 85 ? '잘 읽혔어요! 혹시 다른 글자로 읽히진 않았는지 확인해 주세요.'
      : read >= 60 ? '대부분 읽혔어요. 표시된 단어를 한 번 더 살펴봐요.'
        : '읽기 어려운 부분이 있어요. 천천히 다시 써보면 좋아요.';
  }
  if (match < 50) return `${withJosa(what, '과/와')} 많이 달라요. 위를 보고 다시 써 보세요. (글씨가 다르게 읽혔을 수도 있어요.)`;
  if (match < 85) return `${withJosa(what, '과/와')} 다른 곳이 있어요. 빨간 펜으로 표시한 곳을 확인해요.`;
  if (match < 100) return `거의 맞게 썼어요. 빨간 펜으로 표시한 글자를 확인해요.${Number.isFinite(read) && read < 70 ? ' 잘 안 읽힌 글자도 또박또박 다시 써 봐요.' : ''}`;
  if (Number.isFinite(read) && read < 70) return `${withJosa(what, '은/는')} 맞게 썼어요. 잘 안 읽힌 글자를 또박또박 다시 써 봐요.`;
  return `${withJosa(what, '을/를')} 바르게 썼고 잘 읽혔어요!`;
}

function setMeter(barId, valueId, value) {
  const bar = document.querySelector(barId);
  bar.style.width = `${Number.isFinite(value) ? value : 0}%`;
  bar.closest('.score-meter').classList.toggle('low', Number.isFinite(value) && value < 60);
  bar.closest('.score-meter').classList.toggle('mid', Number.isFinite(value) && value >= 60 && value < 85);
  document.querySelector(valueId).textContent = Number.isFinite(value) ? `${value}%` : '—';
}

// 결과 카드 맨 위(원 점수·문장 일치·읽힘·안내)를 그립니다. 고친 문장으로 다시 계산할 때도 씁니다.
// detail(칸 연습의 칸 안쪽 비율 등)을 주지 않으면 지난번 것을 그대로 씁니다.
let scoreDetailText = '';
function showScore(analysis, detail = null) {
  if (detail !== null) scoreDetailText = detail;
  else detail = scoreDetailText;
  const read = Number.isFinite(analysis?.confidence) ? analysis.confidence : null;
  const match = matchForAnalysis(analysis);
  const score = writingScore(match, read);
  if (analysis) {
    analysis.targetMatchPercent = match;
    analysis.score = score;
  }
  const hasTarget = Number.isFinite(match);
  setConfidenceRing(score, hasTarget ? '점수' : '읽힘');
  document.querySelector('#matchMeter').classList.toggle('hidden', !hasTarget);
  setMeter('#matchBar', '#matchValue', match);
  setMeter('#confidenceBar', '#readValue', read);
  const what = analysis?.practiceCharacter ? `‘${analysis.practiceCharacter}’ 글자` : analysis?.mode === '태블릿 연습' ? '연습할 글' : analysis?.targetSource === 'tablet' ? '칸 연습 글' : '따라 쓸 문장';
  document.querySelector('#confidenceCopy').textContent = scoreMessage(match, read, what);
  // (2026-12-16, 2.54) 쓰기에서 올린 사진은 무엇을 썼는지 견주지 않으므로 그렇다고 알려 줍니다.
  const note = hasTarget
    ? `${analysis?.targetSource === 'tablet' ? '칸 연습에서 고른 글과 견줬어요. ' : ''}${analysis?.repeatCount ? `같은 문장을 ${analysis.repeatCount}번 이어 썼어요. 한 번씩 나눠 견주고 가장 잘 맞는 번으로 문장 일치를 쟀어요. ` : ''}점수는 문장 일치를 중심으로 읽힘을 더한 참고값이에요.`
    : analysis?.targetSource === 'none' ? '올린 사진은 무엇을 썼는지 견주지 않고, 글씨가 얼마나 또렷하게 읽히는지만 봤어요. 점수는 참고값이에요.' : '';
  const scoreDetail = document.querySelector('#scoreDetail');
  scoreDetail.textContent = [detail, note].filter(Boolean).join(' ');
  scoreDetail.classList.toggle('hidden', !scoreDetail.textContent);
  document.querySelector('#confidenceRing').title = hasTarget ? `점수 ${score ?? '—'} = 문장 일치 ${match}% × (0.6 + 0.4 × 읽힘 ${read ?? '—'}%)` : '';
}

// 인공지능 없이 규칙으로 맞춤법·띄어쓰기를 점검해 목록으로 보여 줍니다. 보고서용 요약 문장을 돌려줍니다.
const RULE_KIND_LABEL = { spelling: '맞춤법', spacing: '띄어쓰기', punct: '문장 부호', hint: '살펴보기' };
function renderRuleCheck(text, target = '') {
  const list = document.querySelector('#ruleCheckList');
  const note = document.querySelector('#spellingFeedback');
  list.replaceChildren();
  const input = String(text || '').trim();
  if (!input || !window.KoreanCheck) {
    note.textContent = '읽은 문장이 있으면 맞춤법과 띄어쓰기를 점검해요.';
    return '';
  }
  const result = window.KoreanCheck.check(input, { target });
  const makeItem = (kind, fixNode, why) => {
    const item = document.createElement('div');
    item.className = `rule-item ${kind}`;
    const label = document.createElement('span');
    label.className = 'rule-kind';
    label.textContent = RULE_KIND_LABEL[kind] || '점검';
    item.append(label, fixNode);
    if (why) {
      const reason = document.createElement('span');
      reason.className = 'rule-why';
      reason.textContent = why;
      item.append(reason);
    }
    return item;
  };
  if (!result.items.length) {
    const fix = document.createElement('span');
    fix.className = 'rule-fix';
    // 따라 쓸 문장과 많이 다르게 읽혔으면 ‘잘했어요’라고 하지 않습니다(점수와 말이 어긋나 헷갈리지 않게).
    const offTarget = (targetMatchPercent(target, input) ?? 100) < 50;
    fix.textContent = offTarget ? '읽힌 글에서는 고칠 곳을 찾지 못했어요.' : '고칠 곳을 찾지 못했어요. 잘했어요!';
    const ok = makeItem('ok', fix, offTarget ? '자주 틀리는 맞춤법과 띄어쓰기 규칙으로 살펴봤어요. 따라 쓸 문장과 다르게 읽혀서 점수는 낮아요.' : '자주 틀리는 맞춤법과 띄어쓰기 규칙으로 살펴봤어요.');
    ok.querySelector('.rule-kind').textContent = '점검 결과';
    list.append(ok);
  }
  result.items.slice(0, 8).forEach((entry) => {
    const fix = document.createElement('span');
    fix.className = 'rule-fix';
    if (entry.after) {
      const del = document.createElement('del');
      del.textContent = entry.before;
      const ins = document.createElement('ins');
      ins.textContent = entry.after;
      fix.append(del, ' → ', ins);
    } else fix.textContent = entry.before.length > 24 ? `${entry.before.slice(0, 24)}…` : entry.before;
    list.append(makeItem(entry.kind, fix, entry.message));
  });
  if (result.items.length > 8) {
    const more = document.createElement('p');
    more.className = 'muted small';
    more.textContent = `그 밖에 ${result.items.length - 8}곳이 더 있어요.`;
    list.append(more);
  }
  note.textContent = '인공지능 없이 규칙으로 점검했어요. 글씨 사이가 넓으면 띄어쓰기를 잘못 읽을 수 있고, 규칙에 없는 실수는 찾지 못해요.';
  return result.items.length
    ? `규칙 점검 ${result.items.length}곳: ${result.items.slice(0, 6).map((entry) => (entry.after ? `${entry.before} → ${entry.after}` : entry.message)).join(' · ')}`
    : '규칙 점검: 고칠 곳을 찾지 못했어요.';
}

function setProofreadButton() {
  const button = document.querySelector('#proofreadButton');
  button.classList.toggle('hidden', !solarProofreadAvailable);
  button.disabled = !solarProofreadAvailable;
  button.textContent = 'AI 교정 더 받기';
}

// target: writeTargetFor()가 정한 견줄 글 { text, source: 'prompt' | 'character' | 'tablet' | 'none' }.
function setResult(data, targetInfo = writeTargetFor(true)) {
  resultEmpty.classList.add('hidden');
  resultError.classList.add('hidden');
  resultContent.classList.remove('hidden');
  const percent = confidencePercent(data.confidence);
  const text = flowText(data.text) || '글씨를 읽지 못했어요. 사진을 밝게 찍어 다시 시도해 주세요.';
  document.querySelector('#resultModeTag').classList.add('hidden');
  document.querySelector('#shapeFeedback').textContent = '읽힘과 모양은 달라요. ‘칸 연습’에서 글자 크기·가운데 맞춤·크기 고르기를 살펴볼 수 있어요.';
  // 표시가 없는 예전 연습지 사진: 인쇄된 머리말까지 읽혀 문장 일치가 낮게 나오므로 이유와 방법을 알려 줍니다(2.37).
  // (2026-12-14, 2.39) 칸을 찾으면 이 길로 오지 않으므로, 여기 왔다면 사진에서 칸 선을 찾지 못한 것입니다.
  if (CHALLENGE_HEADER_PATTERN.test(String(data.text || ''))) {
    document.querySelector('#shapeFeedback').textContent = '바른 글씨 도전지의 인쇄된 제목·안내·본보기 문장까지 함께 읽혀서 문장 일치가 낮게 나왔어요. 사진에서 네 모서리의 검은 네모를 모두 찾지 못해 도전 채점으로 보내지 못했어요. 네모 네 개가 모두 보이게 다시 찍거나, 도전 화면의 ‘스캔 올리기’로 올려 주세요.';
  } else if (WORKSHEET_HEADER_PATTERN.test(String(data.text || ''))) {
    document.querySelector('#shapeFeedback').textContent = '인쇄한 연습지의 제목·안내 글까지 함께 읽혀서 문장 일치가 낮게 나왔어요. 사진에서 칸 선을 찾지 못해 칸마다 검사하지 못했어요. 종이 전체가 나오게, 칸 선이 또렷하게 보이도록 밝은 곳에서 다시 찍어 보세요. 새로 인쇄한 연습지(네 모서리에 검은 네모)는 더 정확하게 찾아요.';
  }
  document.querySelector('#recognizedEditor').value = text;
  renderWordChips(data.words);

  const target = targetInfo.text;
  const isCharacter = targetInfo.source === 'character';
  showRedPen(data.text?.trim() ? text : '', isCharacter ? '' : target);
  if (!data.text?.trim()) document.querySelector('#recognizedText').textContent = text;
  const recognized = text.replace(/\s/g, '');
  const expected = target.replace(/\s/g, '');
  const mismatches = findUnrecognizedExpectedCharacters(expected, recognized);
  const mismatch = mismatches[0];
  const candidate = mismatch || [...text.replace(/\s/g, '')].find((character) => /[가-힣]/.test(character)) || '봄';
  document.querySelector('#practiceTarget').textContent = candidate;
  document.querySelector('#practiceButton').dataset.character = candidate;
  document.querySelector('#proofreadComparison').classList.add('hidden');
  setProofreadButton();
  const spellingText = data.text?.trim() ? renderRuleCheck(text, isCharacter ? '' : target) : '';
  const weakList = weakCharactersFor(text, data.words, target);
  showWeakCharacters(weakList);
  lastAnalysis = {
    text,
    confidence: percent,
    words: data.words || [],
    spelling: spellingText,
    spellingSource: '규칙 기반 점검',
    correctedText: '',
    provider: data.source || 'local-browser-ocr',
    target,
    targetSource: targetInfo.source,
    practiceCharacter: isCharacter ? target : '',
    weakCharacters: weakList,
    source: currentRequestImage && currentRequestImage === lastBoardImage ? 'board' : 'photo',
    createdAt: new Date().toISOString()
  };
  showScore(lastAnalysis, '');
  analysisHistory = [lastAnalysis, ...analysisHistory].slice(0, HISTORY_LIMIT);
  persistHistory();
  document.querySelector('.api-status').innerHTML = '<span></span> 분석 완료';
}

function weakCharactersFor(text, words, target) {
  const mismatches = findUnrecognizedExpectedCharacters(String(target || '').replace(/\s/g, ''), String(text || '').replace(/\s/g, ''));
  const weak = new Set();
  (words || []).filter((word) => Number.isFinite(word.confidence) && word.confidence < 0.7)
    .flatMap((word) => [...String(word.text || '')]).filter((character) => /[가-힣]/.test(character)).forEach((character) => weak.add(character));
  mismatches.forEach((character) => weak.add(character));
  return [...weak];
}

function showWeakCharacters(weakList, emptyText = '뚜렷하게 어려운 글자를 찾지 못했어요.') {
  document.querySelector('#weakPracticeLetters').textContent = weakList.length ? weakList.join(' · ') : emptyText;
  document.querySelector('#printWeakWorksheet').disabled = weakList.length === 0;
}

function findUnrecognizedExpectedCharacters(expected, recognized) {
  const expectedChars = [...expected].filter((character) => /[가-힣]/.test(character));
  const recognizedChars = [...recognized].filter((character) => /[가-힣]/.test(character));
  if (!expectedChars.length || !recognizedChars.length) return [];
  const rows = expectedChars.length + 1;
  const columns = recognizedChars.length + 1;
  const table = Array.from({ length: rows }, () => new Uint16Array(columns));
  for (let i = expectedChars.length - 1; i >= 0; i -= 1) {
    for (let j = recognizedChars.length - 1; j >= 0; j -= 1) {
      table[i][j] = expectedChars[i] === recognizedChars[j]
        ? table[i + 1][j + 1] + 1
        : Math.max(table[i + 1][j], table[i][j + 1]);
    }
  }
  const missing = [];
  let i = 0;
  let j = 0;
  while (i < expectedChars.length && j < recognizedChars.length) {
    if (expectedChars[i] === recognizedChars[j]) {
      i += 1;
      j += 1;
    } else if (table[i + 1][j] >= table[i][j + 1]) {
      missing.push(expectedChars[i]);
      i += 1;
    } else j += 1;
  }
  while (i < expectedChars.length) missing.push(expectedChars[i++]);
  return [...new Set(missing)];
}

async function getTesseractWorker() {
  if (!window.Tesseract?.createWorker) throw new Error('기기 OCR을 불러오지 못했어요. 인터넷 연결을 확인하거나 API 분석을 선택해 주세요.');
  if (!tesseractWorkerPromise) {
    tesseractWorkerPromise = window.Tesseract.createWorker('kor', 1, {
      logger: (message) => {
        if (message.status === 'recognizing text') analyzeButton.querySelector('.analyze-text').textContent = `글씨 읽는 중… ${Math.round(message.progress * 100)}%`;
      }
    });
  }
  return tesseractWorkerPromise;
}

async function analyzeInBrowser(image, options = {}) {
  const worker = await getTesseractWorker();
  const prepared = await prepareOcrImage(image, options);
  const { data } = await worker.recognize(prepared, { rotateAuto: true });
  const words = (data.words || []).map((word) => ({ text: keepKoreanOcrText(word.text), confidence: Number.isFinite(word.confidence) ? word.confidence / 100 : null })).filter((word) => /[가-힣]/.test(word.text));
  const confidenceValues = words.map((word) => word.confidence).filter(Number.isFinite);
  return {
    text: keepKoreanOcrText(data.text),
    confidence: confidenceValues.length ? confidenceValues.reduce((sum, value) => sum + value, 0) / confidenceValues.length : Number.isFinite(data.confidence) ? data.confidence / 100 : null,
    words,
    source: 'local-browser-ocr'
  };
}

async function getPaddleOcr(onProgress = () => {}) {
  if (!window.PaddleOCRBrowser?.create) throw new Error('PaddleOCR 모듈을 불러오지 못했어요. 페이지를 새로고침해 주세요.');
  if (!paddleOcrPromise) {
    paddleOcrPromise = window.PaddleOCRBrowser.create(onProgress).then((ocr) => {
      paddleOcrInstance = ocr;
      return ocr;
    }).catch((error) => {
      paddleOcrPromise = null;
      throw error;
    });
  }
  return paddleOcrPromise;
}

// 2026-12-13 추가: PaddleOCR은 찾은 단어 상자를 읽는 순서대로 주지 않아(예: '우리 다른생각을 반에는'), 줄(세로 위치)별로 묶은 뒤
// 왼쪽부터 정렬합니다. 같은 줄 판단: 세로 중심 차이가 단어 높이 중앙값의 절반보다 작으면 같은 줄.
function readingOrder(items) {
  const boxes = items.map((item) => {
    const points = Array.isArray(item.poly) ? item.poly : [];
    if (!points.length) return { item, cx: 0, cy: 0, height: 0 };
    const ys = points.map((point) => point[1]);
    const xs = points.map((point) => point[0]);
    return { item, minX: Math.min(...xs), cy: (Math.min(...ys) + Math.max(...ys)) / 2, height: Math.max(...ys) - Math.min(...ys) };
  });
  if (boxes.some((box) => !box.height)) return items;
  const heights = boxes.map((box) => box.height).sort((a, b) => a - b);
  const tolerance = heights[Math.floor(heights.length / 2)] * 0.5;
  const lines = [];
  [...boxes].sort((a, b) => a.cy - b.cy).forEach((box) => {
    const line = lines[lines.length - 1];
    if (line && Math.abs(box.cy - line.cy) <= tolerance) {
      line.boxes.push(box);
      line.cy = line.boxes.reduce((sum, entry) => sum + entry.cy, 0) / line.boxes.length;
    } else lines.push({ cy: box.cy, boxes: [box] });
  });
  return lines.flatMap((line) => line.boxes.sort((a, b) => a.minX - b.minX).map((box) => box.item));
}

async function analyzeWithPaddle(image, onProgress = () => {}, options = {}) {
  onProgress('PaddleOCR 한국어 모델 준비 중…');
  const ocr = await getPaddleOcr(onProgress);
  onProgress('한국어 손글씨를 읽는 중…');
  const prepared = await prepareOcrImage(image, options);
  const [result] = await ocr.predict(prepared);
  const items = readingOrder(result?.items || []).map((item) => ({
    text: keepKoreanOcrText(item.text),
    confidence: Number.isFinite(item.score) ? Math.max(0, Math.min(1, item.score)) : null,
    poly: Array.isArray(item.poly) ? item.poly : null // 연습지 검사가 줄을 나눌 때 씁니다.
  })).filter((item) => item.text);
  const scores = items.map((item) => item.confidence).filter(Number.isFinite);
  return {
    text: items.map((item) => item.text).join(' '),
    confidence: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
    words: items,
    imageSize: { width: prepared.width, height: prepared.height },
    source: 'paddleocr-js-korean-pp-ocrv5'
  };
}

async function recognizeImageWithProvider(image, provider = document.querySelector('#analysisProvider').value, onProgress = () => {}, options = {}) {
  if (provider === 'local') return analyzeInBrowser(image, options);
  if (provider === 'paddle') return analyzeWithPaddle(image, onProgress, options);
  const prepared = await prepareOcrImage(image, options);
  // 사진은 PNG로 보내면 서버 한도(10MB)를 넘기 쉬워 JPEG로 보냅니다. 회색조라 화질 차이는 거의 없습니다.
  const response = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: prepared.toDataURL('image/jpeg', 0.92), provider })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `분석 서버가 응답하지 않았어요. (${response.status})`);
  return data;
}

async function runAnalysis(image = getCanvasImage()) {
  if (!image) return showToast('먼저 글씨를 쓰거나 사진을 올려주세요.');
  // (2026-12-14, 2.37) 네 모서리 네모와 번호 띠가 있는 연습지 사진이면 칸마다 살피는 '연습지 검사'로 보냅니다.
  // 사진 전체를 한꺼번에 읽으면 인쇄된 제목·안내 글까지 읽혀 문장 일치가 0%가 되었습니다.
  // (2026-12-14, 2.39) 표시가 없는 예전 연습지·칸 공책도 칸 선을 찾아 같은 길로 보내고, 따라 쓸 문장을 연습할 글로 씁니다.
  // 사진 전체를 한 문장과 견주면 여러 번 이어 쓴 글이 모두 '다른 글자'가 되어 문장 일치가 0%였습니다.
  if (image === uploadedImage && window.WorksheetScan) {
    const sheet = await WorksheetScan.identify(image).catch(() => null);
    // (2026-12-15, 2.45) 바른 글씨 도전지(네 모서리 검은 네모 8mm)는 도전 채점으로 보냅니다. 어떤 도전인지는 종이 머리를 읽어 정합니다.
    // 쓰기 화면에서 그대로 읽으면 인쇄된 제목·안내·본보기 문장까지 읽히고, 쓰기 화면의 문장과 견주어 문장 일치가 0%였습니다.
    if (!sheet && window.ChallengeEngine && await ChallengeEngine.isChallengeSheet(image)) {
      showToast('바른 글씨 도전지 사진이에요. 칸마다 채점할게요.');
      ChallengeEngine.gradeScan(image, { from: 'write' });
      return;
    }
    const grid = sheet ? null : await WorksheetScan.findGrid(image);
    if (sheet || grid) {
      showToast(sheet ? '또박또박 연습지 사진이에요. 연습지 검사에서 칸마다 살펴볼게요.' : '칸 공책 사진이에요. 연습지 검사에서 칸마다, 한 번씩 따로 살펴볼게요.');
      // (2026-12-16, 2.54) 표시 없는 칸 공책은 칸 연습 글이 있으면 그 글과, 없으면 글 없이 칸마다 모양만 봅니다(쓰기 화면의 문장과 견주지 않음).
      WorksheetScan.checkPhoto(image, { identified: sheet || grid, target: tabletChosenText, free: true, from: 'write' });
      return;
    }
  }
  analysisRunId += 1;
  currentRequestImage = image;
  const fromBoardImage = image === lastBoardImage;
  // (2026-12-16, 2.54) 판 글씨는 따라 쓸 문장과, 올린 사진은 칸 연습 글이 있을 때만 그 글과 견줍니다. 다시 시도해도 같은 글과 견주도록 여기서 정해 둡니다.
  const targetInfo = writeTargetFor(fromBoardImage);
  showResult('write', { from: 'write', image, label: fromBoardImage ? '쓰기 · 판에 쓴 글씨' : '쓰기 · 사진', figureTitle: fromBoardImage ? '판에 쓴 글씨' : '올린 사진' });
  setLoading(true);
  resultEmpty.classList.add('hidden');
  resultContent.classList.add('hidden');
  resultError.classList.add('hidden');
  try {
    const provider = document.querySelector('#analysisProvider').value;
    // 판 글씨는 읽기 좋은 크기로 바꿔 읽고(2.48), 사진은 그대로 읽습니다. 기록·보고서에는 판 그림 그대로 남깁니다.
    const onProgress = (message) => {
      analyzeButton.querySelector('.analyze-text').textContent = message.length > 20 ? `${message.slice(0, 18)}…` : message;
      document.querySelector('#resultLoadingText').textContent = message;
    };
    const data = fromBoardImage
      ? await readBoardWriting(image, provider, onProgress)
      : await recognizeImageWithProvider(image, provider, onProgress);
    setResult(data, targetInfo);
    askAiImage = image;
    // 분석한 손글씨(필기 또는 사진)를 작게 저장해 보고서에서 다시 볼 수 있게 합니다.
    const analysis = lastAnalysis;
    makeThumbnail(image).then((thumbnail) => {
      if (!thumbnail || !analysis) return;
      analysis.writingImage = thumbnail;
      persistHistory();
    });
  } catch (error) {
    document.querySelector('#errorMessage').textContent = error.message || '잠시 후 다시 시도해 주세요.';
    resultError.classList.remove('hidden');
    document.querySelector('.api-status').innerHTML = '<span style="background:#e4a17e"></span> 확인 필요';
  } finally {
    setLoading(false);
  }
}
analyzeButton.addEventListener('click', async () => {
  // (2.58) 방향을 살피는 중이면 끝난 뒤(돌린 사진으로) 검사합니다.
  if (orientationJob && uploadedImage) {
    analyzeButton.disabled = true;
    analyzeButton.querySelector('.analyze-text').textContent = '사진 방향 확인 중…';
    try { await orientationJob; } finally {
      analyzeButton.disabled = false;
      analyzeButton.querySelector('.analyze-text').textContent = '검사하기';
    }
  }
  runAnalysis();
});
document.querySelector('#retryButton').addEventListener('click', () => runAnalysis(currentRequestImage));

async function loadProviders() {
  const select = document.querySelector('#analysisProvider');
  try {
    const response = await fetch('/api/providers');
    const data = await response.json();
    solarProofreadAvailable = Boolean(data.proofreadAvailable);
    setProofreadButton();
    select.replaceChildren();
    (data.providers || [{ id: 'local', name: '기기 OCR', available: true }]).forEach((provider) => {
      const option = document.createElement('option');
      option.value = provider.id;
      option.disabled = !provider.available;
      option.textContent = provider.id === 'local' ? '기기 OCR · Tesseract' : provider.available ? `${provider.name} · 사용 가능` : `${provider.name} · API 키 필요`;
      select.append(option);
    });
    const configuredProvider = localStorage.getItem('ttoBakProvider');
    const requestedProvider = configuredProvider || 'paddle';
    const requestedOption = [...select.options].find((option) => option.value === requestedProvider && !option.disabled);
    const paddleFallback = [...select.options].find((option) => option.value === 'paddle' && !option.disabled);
    const localFallback = [...select.options].find((option) => option.value === 'local' && !option.disabled);
    select.value = (requestedOption || paddleFallback || localFallback)?.value || 'local';
    const connectedApi = data.providers?.find((provider) => provider.kind === 'api' && provider.available);
    document.querySelector('#engineStatus').textContent = connectedApi
      ? `기본 분석은 ${select.selectedOptions[0]?.textContent || 'PaddleOCR'}예요. 다른 방식도 선택할 수 있어요.`
      : '기본은 PaddleOCR예요. Solar API는 키 연결 후 사용할 수 있어요.';
  } catch {
    document.querySelector('#engineStatus').textContent = '기기에서 OCR 처리 · 외부 API는 서버 연결 시 추가돼요';
  }
}
document.querySelector('#analysisProvider').addEventListener('change', (event) => {
  localStorage.setItem('ttoBakProvider', event.target.value);
  if (event.target.value === 'local' || event.target.value === 'paddle') document.querySelector('#engineStatus').textContent = '기기에서 OCR 처리 · 이미지가 외부 API로 전송되지 않아요';
  else document.querySelector('#engineStatus').textContent = '선택한 서버 API로 이미지가 전송돼 분석돼요';
});
loadProviders();

async function runProofread(text = document.querySelector('#recognizedEditor').value) {
  const input = String(text || '').trim();
  if (!input || input.startsWith('글씨를 읽지 못했어요')) return showToast('먼저 OCR로 글자를 추출해 주세요.');
  if (!solarProofreadAvailable) return showToast('맞춤법 교정은 Solar API가 연결되어야 사용할 수 있어요.');
  const button = document.querySelector('#proofreadButton');
  const feedback = document.querySelector('#spellingFeedback');
  button.disabled = true;
  button.textContent = '교정 중…';
  feedback.textContent = '읽은 문장만 Solar AI가 따로 살펴보고 있어요. 사진은 보내지 않아요.';
  const runId = analysisRunId;
  try {
    const response = await fetch('/api/proofread', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: input })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || `맞춤법 교정 서버가 응답하지 않았어요. (${response.status})`);
    // 교정을 기다리는 동안 새 분석을 시작했다면 이전 문장의 교정안은 버립니다.
    if (runId !== analysisRunId) return;
    document.querySelector('#proofreadOriginal').textContent = result.original;
    document.querySelector('#proofreadCorrected').textContent = result.corrected;
    const changes = result.changes?.length ? `수정 제안: ${result.changes.join(' · ')}` : '맞춤법·띄어쓰기에서 뚜렷한 수정 제안이 없어요.';
    const note = `${changes} ${result.note || ''}`.trim();
    document.querySelector('#proofreadNote').textContent = note;
    document.querySelector('#proofreadComparison').classList.remove('hidden');
    feedback.textContent = 'AI 교정 제안은 참고용이에요. 맞다고 생각할 때만 적용하세요.';
    if (lastAnalysis) {
      lastAnalysis.correctedText = result.corrected;
      lastAnalysis.spelling = `${lastAnalysis.spelling ? `${lastAnalysis.spelling} / ` : ''}AI 교정: ${note}`;
      lastAnalysis.spellingSource = '규칙 기반 점검 + Solar AI 교정';
      analysisHistory = [lastAnalysis, ...analysisHistory.filter((item) => item.createdAt !== lastAnalysis.createdAt)].slice(0, HISTORY_LIMIT);
      persistHistory();
    }
  } catch (error) {
    if (runId === analysisRunId) feedback.textContent = `${error.message} OCR로 추출한 원문은 유지되어 있어요.`;
  } finally {
    if (runId === analysisRunId) {
      button.disabled = !solarProofreadAvailable;
      button.textContent = 'AI 교정 다시 받기';
    }
  }
}

document.querySelector('#proofreadButton').addEventListener('click', () => runProofread());
document.querySelector('#applyCorrection').addEventListener('click', () => {
  const corrected = document.querySelector('#proofreadCorrected').textContent.trim();
  if (!corrected) return;
  showRedPen(corrected, redPenTargetFor(lastAnalysis));
  document.querySelector('#recognizedEditor').value = corrected;
  if (lastAnalysis) {
    lastAnalysis.text = corrected;
    lastAnalysis.correctedText = corrected;
    analysisHistory = [lastAnalysis, ...analysisHistory.filter((item) => item.createdAt !== lastAnalysis.createdAt)].slice(0, HISTORY_LIMIT);
    persistHistory();
  }
  showToast('교정 제안을 결과 문장에 적용했어요.');
});

document.querySelector('#editTextButton').addEventListener('click', (event) => {
  const text = document.querySelector('#recognizedText');
  const editor = document.querySelector('#recognizedEditor');
  const editing = editor.classList.toggle('hidden') === false;
  text.classList.toggle('hidden', editing);
  event.currentTarget.textContent = editing ? '저장' : '직접 수정';
  if (!editing) {
    const edited = editor.value.trim();
    if (edited) showRedPen(edited, redPenTargetFor(lastAnalysis));
    else text.textContent = '읽힌 글씨가 없어요.';
    // 직접 고친 문장이 보고서·기록에도 반영되도록 마지막 분석 결과를 갱신합니다.
    if (lastAnalysis && edited) {
      lastAnalysis.text = edited;
      if (lastAnalysis.mode === '태블릿 연습') lastAnalysis.tabletOcrText = edited;
      // 고친 문장으로 문장 일치·점수를 다시 계산합니다(OCR이 잘못 읽은 것을 바로잡은 경우).
      showScore(lastAnalysis);
      analysisHistory = [lastAnalysis, ...analysisHistory.filter((item) => item !== lastAnalysis && item.createdAt !== lastAnalysis.createdAt)].slice(0, HISTORY_LIMIT);
      persistHistory();
    }
    showToast('읽힌 문장을 수정했어요.');
  } else editor.focus();
});

document.querySelector('#practiceButton').addEventListener('click', () => {
  const character = document.querySelector('#practiceButton').dataset.character || '봄';
  document.querySelector('#practicePrompt').textContent = character;
  document.querySelector('#practiceTarget').textContent = character;
  practicingCharacter = true;
  document.querySelector('#practiceGuideCharacter').textContent = character;
  document.querySelector('#practiceGuideOverlay').classList.remove('hidden');
  strokes = [];
  redoStack = [];
  clearPhotoState();
  photoPreview.classList.add('hidden');
  context.clearRect(0, 0, canvas.width, canvas.height);
  hasInk = false;
  updatePlaceholder();
  resultContent.classList.add('hidden');
  resultEmpty.classList.remove('hidden');
  showView('write');
  syncPromptSelect();
  window.scrollTo({ top: 0, behavior: 'smooth' });
  showToast(`‘${character}’ 글자를 크게 따라 써요. 위 ‘문장 바꾸기’로 문장 연습에 돌아갈 수 있어요.`);
});

const tabletDialog = document.querySelector('#tabletPracticeDialog');
const tabletCanvas = document.querySelector('#tabletPracticeCanvas');
const tabletContext = tabletCanvas.getContext('2d');
const tabletGuideCanvas = document.querySelector('#tabletGuideCanvas');
const tabletGuideContext = tabletGuideCanvas.getContext('2d');
const tabletInkCanvas = document.querySelector('#tabletInkCanvas');
const tabletInkContext = tabletInkCanvas.getContext('2d');
const tabletTextInput = document.querySelector('#tabletPracticeText');
const tabletContentSelect = document.querySelector('#tabletContentSelect');
const tabletBoundaryFeedback = document.querySelector('#tabletBoundaryFeedback');
const tabletOcrFeedback = document.querySelector('#tabletOcrFeedback');
const tabletConfidence = document.querySelector('#tabletConfidence');

// 2026-12-13 수정: 칸이 너무 작다는 의견에 따라 한 줄 최대 14칸, 칸은 화면 폭에 맞춰 72~128px로 키웠습니다.
// 높이가 낮아도 최소 3줄은 보이도록 칸 크기를 줄입니다. 칸 수·크기를 바꾸면 analyzeTabletShapes 기준도 함께 보세요.
function getTabletLayout() {
  const rect = tabletInkCanvas.getBoundingClientRect();
  const width = Math.max(280, rect.width);
  const height = Math.max(180, rect.height);
  const columns = Math.max(5, Math.min(14, Math.floor((width - 24) / 72)));
  const gapRatio = 0.14;
  const byWidth = Math.floor((width - 24) / columns);
  const byHeight = Math.floor((height - 24) / (3 * (1 + gapRatio)));
  const cellSize = Math.max(40, Math.min(128, byWidth, byHeight));
  const rowGap = Math.max(6, Math.round(cellSize * gapRatio));
  const pairHeight = cellSize + rowGap;
  const rowsPerPage = Math.max(1, Math.floor((height - 24 + rowGap) / pairHeight));
  const startX = Math.max(12, (width - columns * cellSize) / 2);
  const startY = Math.max(14, (height - rowsPerPage * pairHeight) / 2);
  return { width, height, cellSize, columns, rowGap, pairHeight, rowsPerPage, startX, startY, rectWidth: rect.width, rectHeight: rect.height };
}

// 2026-12-13 수정: 같은 문장을 되풀이하지 않습니다. 고른 글을 원고지처럼 낱말 단위로 줄을 채우고,
// 쪽이 남으면 다른 연습 문장을 이어 붙여 빈칸 없이 채웁니다. 채점은 학생이 실제로 쓴 칸만 쓰므로(tabletWrittenLines) 영향이 없습니다.
function makeTabletPages(text, columns, rowsPerPage) {
  const own = String(text || '').trim();
  if (!own) return [Array.from({ length: rowsPerPage }, () => '')];
  // 종이가 들지 않는 화면 연습이라 짧은 글이어도 3쪽까지 다른 문장을 이어서 쓸 수 있게 합니다.
  const pageCount = Math.max(3, Math.ceil(wrapTextToCells(own, columns).length / rowsPerPage));
  const rows = wrapTextToCells(`${own} ${practiceFillerText(own)}`, columns).map((row) => row.join(''));
  while (rows.length < pageCount * rowsPerPage) rows.push('');
  return Array.from({ length: pageCount }, (_, index) => rows.slice(index * rowsPerPage, (index + 1) * rowsPerPage));
}

// 쪽을 채울 때 이어 붙일 다른 연습 글. 고른 글 다음 순서부터 돌아가며 써서 매번 같은 문장이 붙지 않게 합니다.
function practiceFillerText(currentText) {
  const normalize = (value) => String(value || '').replace(/\s+/g, ' ').trim();
  const current = normalize(currentText);
  const texts = [...Object.values(practiceContents).filter((item) => item.author === '연습 문장'), ...Object.values(tabletExtraContents)]
    .map((item) => normalize(item.text));
  const start = Math.max(0, texts.indexOf(current) + 1);
  return [...texts.slice(start), ...texts.slice(0, start)].filter((value) => value && value !== current && !current.includes(value)).join(' ');
}

// 원고지 쓰기처럼 마침표·쉼표는 칸의 왼쪽 아래에 씁니다.
const LOW_PUNCTUATION = /^[.,。、]$/;

function tabletPoint(event) {
  const rect = tabletInkCanvas.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

function drawTabletStroke(ctx, stroke, width, height, lineWidth = 3.5) {
  if (!stroke?.length) return;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#283d30';
  if (stroke.some((point) => Number.isFinite(point.p)) && stroke.length > 1) {
    for (let index = 1; index < stroke.length; index += 1) {
      ctx.beginPath();
      ctx.lineWidth = strokeWidth(lineWidth, stroke[index]);
      ctx.moveTo(stroke[index - 1].x * width, stroke[index - 1].y * height);
      ctx.lineTo(stroke[index].x * width, stroke[index].y * height);
      ctx.stroke();
    }
    return;
  }
  ctx.beginPath();
  ctx.lineWidth = lineWidth;
  ctx.moveTo(stroke[0].x * width, stroke[0].y * height);
  for (let index = 1; index < stroke.length; index += 1) ctx.lineTo(stroke[index].x * width, stroke[index].y * height);
  if (stroke.length === 1) ctx.lineTo(stroke[0].x * width + 0.2, stroke[0].y * height + 0.2);
  ctx.stroke();
}

function drawPracticeGrid(ctx, layout, lines, guideContext = null) {
  const { width, height, cellSize, columns, pairHeight } = layout;
  ctx.fillStyle = '#fffefa';
  ctx.fillRect(0, 0, width, height);
  const innerLine = '#e8eee7';
  const outerLine = '#a7bba7';
  ctx.font = `500 ${Math.max(20, Math.round(cellSize * 0.62))}px "Noto Sans KR", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const { startX, startY } = layout;
  tabletLayout.answerBands = [];
  tabletLayout.expectedCells = [];
  lines.forEach((line, lineIndex) => {
    const guideY = startY + lineIndex * pairHeight;
    const characters = Array.from(line);
    for (let column = 0; column < columns; column += 1) {
      const x = startX + column * cellSize;
      ctx.lineWidth = Math.max(1, cellSize * 0.018);
      ctx.strokeStyle = innerLine;
      ctx.beginPath();
      ctx.moveTo(x + cellSize / 2, guideY);
      ctx.lineTo(x + cellSize / 2, guideY + cellSize);
      ctx.moveTo(x, guideY + cellSize / 2);
      ctx.lineTo(x + cellSize, guideY + cellSize / 2);
      ctx.stroke();
      ctx.lineWidth = Math.max(1.2, cellSize * 0.035);
      ctx.strokeStyle = outerLine;
      ctx.strokeRect(x, guideY, cellSize, cellSize);
      if (characters[column]) {
        const cell = { left: x, right: x + cellSize, top: guideY, bottom: guideY + cellSize, column, lineIndex, character: characters[column] };
        tabletLayout.answerBands.push(cell);
        if (!/\s/.test(characters[column])) tabletLayout.expectedCells.push(cell);
        if (guideContext) {
          guideContext.save();
          guideContext.globalAlpha = 0.84;
          guideContext.fillStyle = '#b5c9b5';
          guideContext.font = `500 ${Math.max(20, Math.round(cellSize * 0.62))}px "Noto Sans KR", sans-serif`;
          guideContext.textAlign = 'center';
          if (LOW_PUNCTUATION.test(characters[column])) {
            guideContext.textBaseline = 'alphabetic';
            guideContext.fillText(characters[column], x + cellSize * 0.27, guideY + cellSize * 0.8);
          } else {
            guideContext.textBaseline = 'middle';
            guideContext.fillText(characters[column], x + cellSize / 2, guideY + cellSize / 2 + 1);
          }
          guideContext.restore();
        }
      } else {
        tabletLayout.answerBands.push({ left: x, right: x + cellSize, top: guideY, bottom: guideY + cellSize, column, lineIndex, character: '' });
      }
    }
  });
  const gridBottom = startY + lines.length * pairHeight - layout.rowGap;
  if (guideContext && height - gridBottom >= 26) {
    guideContext.save();
    guideContext.fillStyle = '#9baa9b';
    guideContext.font = '10px "Noto Sans KR", sans-serif';
    guideContext.textAlign = 'right';
    guideContext.textBaseline = 'alphabetic';
    guideContext.fillText('옅은 글씨 위에 그대로 겹쳐 써보세요 · 한 칸에 한 글자', width - 16, height - 8);
    guideContext.restore();
  }
}

function updateTabletPageStatus() {
  const total = Math.max(1, tabletPages.length);
  document.querySelector('#tabletPageCount').textContent = `${tabletPageIndex + 1} / ${total}`;
  document.querySelector('#tabletPracticePageLabel').textContent = `${tabletPageIndex + 1} / ${total} 쪽`;
  document.querySelector('#tabletPrevPage').disabled = tabletPageIndex === 0;
  document.querySelector('#tabletNextPage').disabled = tabletPageIndex >= total - 1;
}

function tabletPageHasInk() {
  return Boolean(tabletStrokesByPage[tabletPageIndex]?.length);
}

function tabletWritingMeasure() {
  const strokesForPage = tabletStrokesByPage[tabletPageIndex] || [];
  let distance = 0;
  let sampleCount = 0;
  strokesForPage.forEach((stroke) => {
    sampleCount += stroke.length;
    for (let index = 1; index < stroke.length; index += 1) {
      const dx = (stroke[index].x - stroke[index - 1].x) * (tabletLayout?.width || 1);
      const dy = (stroke[index].y - stroke[index - 1].y) * (tabletLayout?.height || 1);
      distance += Math.hypot(dx, dy);
    }
  });
  return { distance, sampleCount };
}

// 판 크기가 조금(높이 12% 미만) 바뀔 때는 칸을 다시 나누지 않고 그대로 늘여 보여 줍니다.
// 다시 나누면 줄 수가 4↔3으로 바뀌어 화면이 흔들리고, 이미 쓴 글씨가 다른 칸에 겹쳐 보입니다.
// 획은 판 크기에 대한 비율로 저장되므로 늘여 보여도 칸과 글씨가 어긋나지 않습니다. 화면을 돌리는 등 크게 바뀌면 다시 나눕니다.
function onTabletBoardResize() {
  const rect = tabletCanvas.getBoundingClientRect();
  const layout = tabletLayout;
  if (layout?.rectHeight && Math.abs(rect.width - layout.rectWidth) < 2 && Math.abs(rect.height - layout.rectHeight) < layout.rectHeight * 0.12) return;
  renderTabletPractice();
}

function renderTabletPractice() {
  if (!tabletDialog.open) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const rect = tabletCanvas.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return;
  const layout = getTabletLayout();
  tabletLayout = { ...layout, answerBands: [] };
  tabletCanvas.width = Math.round(layout.width * ratio);
  tabletCanvas.height = Math.round(layout.height * ratio);
  tabletGuideCanvas.width = tabletCanvas.width;
  tabletGuideCanvas.height = tabletCanvas.height;
  tabletInkCanvas.width = tabletCanvas.width;
  tabletInkCanvas.height = tabletCanvas.height;
  tabletContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  tabletGuideContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  tabletInkContext.setTransform(ratio, 0, 0, ratio, 0, 0);
  tabletPages = makeTabletPages(tabletTextInput.value, layout.columns, layout.rowsPerPage);
  while (tabletStrokesByPage.length < tabletPages.length) tabletStrokesByPage.push([]);
  if (tabletPageIndex >= tabletPages.length) tabletPageIndex = tabletPages.length - 1;
  tabletGuideContext.clearRect(0, 0, layout.width, layout.height);
  tabletInkContext.clearRect(0, 0, layout.width, layout.height);
  drawPracticeGrid(tabletContext, layout, tabletPages[tabletPageIndex] || [], tabletGuideContext);
  (tabletStrokesByPage[tabletPageIndex] || []).forEach((stroke) => drawTabletStroke(tabletInkContext, stroke, layout.width, layout.height));
  updateTabletPageStatus();
  updateTabletBoundaryFeedback();
  updateTabletShapeFeedback();
}

function sampleTabletStroke(stroke, width, height) {
  const samples = [];
  stroke.forEach((point, index) => {
    if (index === 0) {
      samples.push(point);
      return;
    }
    const previous = stroke[index - 1];
    const dx = (point.x - previous.x) * width;
    const dy = (point.y - previous.y) * height;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 5));
    for (let step = 1; step <= steps; step += 1) {
      const t = step / steps;
      samples.push({ x: previous.x + (point.x - previous.x) * t, y: previous.y + (point.y - previous.y) * t });
    }
  });
  return samples;
}

function updateTabletBoundaryFeedback() {
  const strokesForPage = tabletStrokesByPage[tabletPageIndex] || [];
  const points = strokesForPage.flatMap((stroke) => sampleTabletStroke(stroke, tabletLayout?.width || 1, tabletLayout?.height || 1));
  if (!points.length || !tabletLayout?.answerBands?.length) {
    tabletBoundaryFeedback.textContent = '옅은 글씨 위에 겹쳐 쓰면 칸 경계를 확인해요.';
    return;
  }
  const measure = tabletWritingMeasure();
  if (measure.sampleCount < 4 || measure.distance < Math.max(8, tabletLayout.cellSize * 0.22)) {
    tabletBoundaryFeedback.textContent = '한 번 누른 점만으로는 판단하기 어려워요. 빈 칸 안에 글자 획을 그려주세요.';
    delete tabletBoundaryFeedback.dataset.score;
    delete tabletBoundaryFeedback.dataset.occupancy;
    return;
  }
  const margin = Math.max(2, tabletLayout.cellSize * 0.06);
  const cellsByPosition = new Map(tabletLayout.answerBands.map((cell) => [`${cell.lineIndex}:${cell.column}`, cell]));
  const countsByCell = new Map();
  let inside = 0;
  for (const point of points) {
    const x = point.x * tabletLayout.width;
    const y = point.y * tabletLayout.height;
    const lineIndex = Math.floor((y - tabletLayout.startY) / tabletLayout.pairHeight);
    if (lineIndex < 0 || lineIndex >= (tabletPages[tabletPageIndex] || []).length) continue;
    const lineTop = tabletLayout.startY + lineIndex * tabletLayout.pairHeight;
    if (y < lineTop + margin || y > lineTop + tabletLayout.cellSize - margin) continue;
    const column = Math.floor((x - tabletLayout.startX) / tabletLayout.cellSize);
    const cell = cellsByPosition.get(`${lineIndex}:${column}`);
    if (!cell || x < cell.left + margin || x > cell.right - margin) continue;
    inside += 1;
    const key = `${lineIndex}:${column}`;
    countsByCell.set(key, (countsByCell.get(key) || 0) + 1);
  }
  const percent = Math.round((inside / points.length) * 100);
  const occupiedCells = tabletLayout.answerBands.filter((cell) => (countsByCell.get(`${cell.lineIndex}:${cell.column}`) || 0) >= 2);
  const expectedCells = tabletLayout.expectedCells || [];
  const filledExpectedCells = expectedCells.filter((cell) => occupiedCells.includes(cell)).length;
  const unexpectedCells = occupiedCells.filter((cell) => !cell.character).length;
  const occupancy = expectedCells.length ? Math.round((filledExpectedCells / expectedCells.length) * 100) : null;
  tabletBoundaryFeedback.dataset.score = String(percent);
  tabletBoundaryFeedback.dataset.occupancy = String(occupancy ?? '');
  tabletBoundaryFeedback.textContent = `${percent >= 97 ? '칸 경계를 잘 지키고 있어요' : '일부 획이 사각 칸을 벗어났어요'} · 안쪽 획 ${percent}% · 목표 칸 ${filledExpectedCells}/${expectedCells.length}${unexpectedCells ? ` · 다른 칸 ${unexpectedCells}` : ''}`;
}

// 칸별 글자 모양 관찰: 획마다 무게중심이 들어간 칸에 배정한 뒤, 칸 안에서의 크기·가운데 치우침·칸 밖으로 나간 정도를 잽니다.
// 교육적으로 검증된 점수가 아니라 "작아요 / 오른쪽으로 치우쳤어요" 같은 관찰형 안내를 만들기 위한 값입니다.
const SHAPE_LIMITS = { minSize: 0.45, maxOffset: 0.14, maxOverflow: 0.05 };
function analyzeTabletShapes(pageIndex = tabletPageIndex) {
  const lines = tabletPages[pageIndex] || [];
  if (!tabletLayout || !lines.length) return null;
  const { width, height, cellSize, startX, startY, pairHeight, columns } = tabletLayout;
  const cells = new Map();
  (tabletStrokesByPage[pageIndex] || []).forEach((stroke) => {
    if (!stroke?.length) return;
    const points = stroke.map((point) => ({ x: point.x * width, y: point.y * height }));
    const centerX = points.reduce((sum, point) => sum + point.x, 0) / points.length;
    const centerY = points.reduce((sum, point) => sum + point.y, 0) / points.length;
    // 칸 밖으로 삐져나온 획도 놓치지 않도록 가장 가까운 칸 중심에 배정합니다(한 칸 거리 이내).
    const lineIndex = Math.max(0, Math.min(lines.length - 1, Math.round((centerY - startY - cellSize / 2) / pairHeight)));
    const column = Math.max(0, Math.min(columns - 1, Math.round((centerX - startX - cellSize / 2) / cellSize)));
    const cellCenterX = startX + column * cellSize + cellSize / 2;
    const cellCenterY = startY + lineIndex * pairHeight + cellSize / 2;
    if (Math.abs(centerX - cellCenterX) > cellSize || Math.abs(centerY - cellCenterY) > cellSize) return;
    const key = `${lineIndex}:${column}`;
    if (!cells.has(key)) cells.set(key, { lineIndex, column, points: [] });
    cells.get(key).points.push(...points);
  });
  const results = [];
  cells.forEach(({ lineIndex, column, points }) => {
    const character = Array.from(lines[lineIndex] || '')[column] || '';
    // 마침표·쉼표는 왼쪽 아래에 작게 쓰는 것이 맞으므로 크기·가운데 맞춤 관찰에서 뺍니다.
    if (!character.trim() || LOW_PUNCTUATION.test(character)) return;
    const xs = points.map((point) => point.x);
    const ys = points.map((point) => point.y);
    const minX = Math.min(...xs); const maxX = Math.max(...xs);
    const minY = Math.min(...ys); const maxY = Math.max(...ys);
    const left = startX + column * cellSize;
    const top = startY + lineIndex * pairHeight;
    const size = Math.max(maxX - minX, maxY - minY) / cellSize;
    const dx = ((minX + maxX) / 2 - (left + cellSize / 2)) / cellSize;
    const dy = ((minY + maxY) / 2 - (top + cellSize / 2)) / cellSize;
    const overflow = Math.max(0, left - minX, maxX - (left + cellSize), top - minY, maxY - (top + cellSize)) / cellSize;
    const issues = [];
    if (overflow > SHAPE_LIMITS.maxOverflow) issues.push('칸 밖으로 나갔어요');
    else if (size < SHAPE_LIMITS.minSize) issues.push('조금 작아요');
    if (Math.abs(dx) > SHAPE_LIMITS.maxOffset) issues.push(dx > 0 ? '오른쪽으로 치우쳤어요' : '왼쪽으로 치우쳤어요');
    if (Math.abs(dy) > SHAPE_LIMITS.maxOffset) issues.push(dy > 0 ? '아래로 치우쳤어요' : '위로 치우쳤어요');
    results.push({ character, lineIndex, column, size, dx, dy, overflow, issues });
  });
  if (!results.length) return null;
  results.sort((a, b) => a.lineIndex - b.lineIndex || a.column - b.column);
  const centered = results.filter((cell) => Math.abs(cell.dx) <= SHAPE_LIMITS.maxOffset && Math.abs(cell.dy) <= SHAPE_LIMITS.maxOffset).length;
  const sized = results.filter((cell) => cell.overflow <= SHAPE_LIMITS.maxOverflow && cell.size >= SHAPE_LIMITS.minSize).length;
  let evenness = null;
  if (results.length >= 3) {
    const mean = results.reduce((sum, cell) => sum + cell.size, 0) / results.length;
    const deviation = Math.sqrt(results.reduce((sum, cell) => sum + (cell.size - mean) ** 2, 0) / results.length);
    const variation = mean ? deviation / mean : 0;
    evenness = variation < 0.18 ? '고르게 썼어요' : variation < 0.3 ? '조금 들쭉날쭉해요' : '크기가 들쭉날쭉해요';
  }
  return {
    total: results.length,
    centered,
    sized,
    evenness,
    issues: results.filter((cell) => cell.issues.length).map((cell) => ({ character: cell.character, issues: cell.issues })),
    issueCharacters: [...new Set(results.filter((cell) => cell.issues.length).map((cell) => cell.character).filter((character) => /[가-힣]/.test(character)))]
  };
}

function shapeSummaryText(shape) {
  if (!shape) return '칸 안에 쓰면 글자 크기와 가운데 맞춤을 살펴봐요.';
  const head = `가운데 맞춤 ${shape.centered}/${shape.total} · 알맞은 크기 ${shape.sized}/${shape.total}${shape.evenness ? ` · ${shape.evenness}` : ''}`;
  const details = shape.issues.slice(0, 4).map((item) => `${item.character}: ${item.issues.join(', ')}`).join(' / ');
  return details ? `${head}. ${details}${shape.issues.length > 4 ? ` 외 ${shape.issues.length - 4}글자` : ''}` : `${head}. 칸 가운데에 알맞은 크기로 잘 썼어요.`;
}

function updateTabletShapeFeedback() {
  const feedback = document.querySelector('#tabletShapeFeedback');
  if (feedback) feedback.textContent = shapeSummaryText(analyzeTabletShapes());
}

function scheduleTabletBoundaryFeedback() {
  if (tabletBoundaryFrame) return;
  tabletBoundaryFrame = requestAnimationFrame(() => {
    tabletBoundaryFrame = 0;
    updateTabletBoundaryFeedback();
  });
}

function drawTabletSegment(previous, point) {
  if (!tabletLayout) return;
  tabletInkContext.beginPath();
  tabletInkContext.lineCap = 'round';
  tabletInkContext.lineJoin = 'round';
  tabletInkContext.strokeStyle = '#283d30';
  tabletInkContext.lineWidth = strokeWidth(3.5, point);
  tabletInkContext.moveTo(previous.x * tabletLayout.width, previous.y * tabletLayout.height);
  tabletInkContext.lineTo(point.x * tabletLayout.width, point.y * tabletLayout.height);
  tabletInkContext.stroke();
}

// OCR에는 필기 획만, 획이 있는 영역만 잘라 보냅니다. 판 전체를 보내면 글씨가 작아지고 빈 여백이 커져 인식이 떨어집니다.
function tabletInkImage() {
  if (!tabletLayout || !tabletPageHasInk()) return null;
  const strokesForPage = tabletStrokesByPage[tabletPageIndex] || [];
  const { width, height, cellSize } = tabletLayout;
  let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
  strokesForPage.forEach((stroke) => stroke.forEach((point) => {
    minX = Math.min(minX, point.x * width); maxX = Math.max(maxX, point.x * width);
    minY = Math.min(minY, point.y * height); maxY = Math.max(maxY, point.y * height);
  }));
  const pad = cellSize * 0.6;
  const left = Math.max(0, minX - pad);
  const top = Math.max(0, minY - pad);
  const cropWidth = Math.max(cellSize, Math.min(width, maxX + pad) - left);
  const cropHeight = Math.max(cellSize, Math.min(height, maxY + pad) - top);
  const scale = 2;
  const output = document.createElement('canvas');
  output.width = Math.round(cropWidth * scale);
  output.height = Math.round(cropHeight * scale);
  const ctx = output.getContext('2d');
  ctx.fillStyle = '#fffefa';
  ctx.fillRect(0, 0, output.width, output.height);
  ctx.setTransform(scale, 0, 0, scale, -left * scale, -top * scale);
  strokesForPage.forEach((stroke) => drawTabletStroke(ctx, stroke, width, height, 3.5));
  return output.toDataURL('image/png');
}

function tabletPracticeImageDataURL(scale = 1, mimeType = 'image/png', quality = 0.84) {
  if (!tabletLayout) return null;
  const output = document.createElement('canvas');
  output.width = Math.max(1, Math.round(tabletLayout.width * scale));
  output.height = Math.max(1, Math.round(tabletLayout.height * scale));
  const ctx = output.getContext('2d');
  const gridCanvas = document.createElement('canvas');
  gridCanvas.width = output.width;
  gridCanvas.height = output.height;
  const gridCtx = gridCanvas.getContext('2d');
  gridCtx.scale(scale, scale);
  const guideCanvas = document.createElement('canvas');
  guideCanvas.width = output.width;
  guideCanvas.height = output.height;
  const guideCtx = guideCanvas.getContext('2d');
  guideCtx.scale(scale, scale);
  drawPracticeGrid(gridCtx, tabletLayout, tabletPages[tabletPageIndex] || [], guideCtx);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.drawImage(gridCanvas, 0, 0);
  ctx.drawImage(guideCanvas, 0, 0);
  // 학생의 필기는 안내 글자 위에 합성해 바탕 글자보다 앞에 보이게 합니다.
  const inkCanvas = document.createElement('canvas');
  inkCanvas.width = output.width;
  inkCanvas.height = output.height;
  const inkCtx = inkCanvas.getContext('2d');
  inkCtx.scale(scale, scale);
  (tabletStrokesByPage[tabletPageIndex] || []).forEach((stroke) => drawTabletStroke(inkCtx, stroke, tabletLayout.width, tabletLayout.height, 3.5));
  ctx.drawImage(inkCanvas, 0, 0);
  return output.toDataURL(mimeType, quality);
}

// 학생이 실제로 획을 그은 칸의 안내 글자만 골라 줄별로 돌려줍니다. 페이지를 채우려고 반복해 둔
// 안내 줄이나 아직 쓰지 않은 칸까지 정답으로 쓰면, 쓰지 않은 글자가 모두 '어려운 글자'로 잡히기 때문입니다.
function tabletWrittenLines(pageIndex = tabletPageIndex) {
  const lines = tabletPages[pageIndex] || [];
  if (!tabletLayout || !lines.length) return [];
  const counts = new Map();
  (tabletStrokesByPage[pageIndex] || []).forEach((stroke) => {
    sampleTabletStroke(stroke, tabletLayout.width, tabletLayout.height).forEach((point) => {
      const x = point.x * tabletLayout.width;
      const y = point.y * tabletLayout.height;
      const lineIndex = Math.floor((y - tabletLayout.startY) / tabletLayout.pairHeight);
      const column = Math.floor((x - tabletLayout.startX) / tabletLayout.cellSize);
      if (lineIndex < 0 || lineIndex >= lines.length || column < 0 || column >= tabletLayout.columns) return;
      const key = `${lineIndex}:${column}`;
      counts.set(key, (counts.get(key) || 0) + 1);
    });
  });
  return lines.map((line, lineIndex) => Array.from(line)
    .filter((character, column) => character.trim() && (counts.get(`${lineIndex}:${column}`) || 0) >= 3)
    .join(''))
    .filter(Boolean);
}

async function inspectTabletWriting({ automatic = false } = {}) {
  if (tabletInspectBusy) return;
  const provider = document.querySelector('#analysisProvider').value;
  if (automatic && provider !== 'local' && provider !== 'paddle') {
    tabletOcrFeedback.textContent = '외부 API 비용을 막기 위해 자동 호출은 꺼져 있어요. 원하실 때 ‘지금 검사’를 눌러주세요.';
    return;
  }
  const image = tabletInkImage();
  if (!image) {
    if (!automatic) showToast('먼저 사각 칸에 글씨를 써주세요.');
    return;
  }
  const measure = tabletWritingMeasure();
  if (measure.sampleCount < 4 || measure.distance < Math.max(8, tabletLayout.cellSize * 0.22)) {
    tabletOcrFeedback.textContent = '아직 OCR할 만한 글씨가 없어요. 사각 칸 안에 한 글자를 써주세요.';
    tabletConfidence.textContent = '읽힘 확인 대기';
    return;
  }
  // 검사 도중 페이지를 넘기거나 글을 바꿔도 결과가 원래 페이지 기록으로 들어가도록 지금 상태를 고정합니다.
  const pageIndex = tabletPageIndex;
  const sessionId = tabletSessionId;
  const pageLines = [...(tabletPages[pageIndex] || [])];
  const writtenLines = tabletWrittenLines(pageIndex);
  const boundary = { score: tabletBoundaryFeedback.dataset.score, occupancy: tabletBoundaryFeedback.dataset.occupancy };
  const writingImage = tabletReportThumbnail();
  const shape = analyzeTabletShapes(pageIndex);
  tabletInspectBusy = true;
  analysisRunId += 1;
  document.querySelector('#tabletInspectNow').disabled = true;
  tabletOcrFeedback.textContent = provider === 'paddle' ? 'PaddleOCR가 읽고 있어요…' : provider === 'local' ? '기기 OCR이 읽고 있어요…' : '선택한 API로 읽고 있어요…';
  try {
    const result = await recognizeImageWithProvider(image, provider, () => {}, { photoCrop: false });
    const recognized = String(result.text || '').trim();
    const targetText = writtenLines.length ? writtenLines.join('\n') : pageLines.filter((line) => line.trim()).join('\n');
    let difference = null;
    if (recognized && writtenLines.length) difference = characterErrorRate(writtenLines.join(''), recognized);
    else if (recognized) {
      const candidates = pageLines.filter((line) => line.trim()).map((line) => characterErrorRate(line, recognized)).filter(Number.isFinite);
      difference = candidates.length ? Math.min(...candidates) : null;
    }
    const readable = Number.isFinite(difference) ? Math.max(0, Math.round((1 - difference) * 100)) : null;
    const stillSamePage = sessionId === tabletSessionId && pageIndex === tabletPageIndex;
    if (stillSamePage) {
      tabletOcrFeedback.textContent = recognized
        ? `읽힌 글자: ${recognized.replace(/\n+/g, ' · ')}`
        : '글자를 아직 읽지 못했어요. 획을 조금 크게 써보세요.';
      tabletConfidence.textContent = `OCR ${confidencePercent(result.confidence) ?? '—'}% · 목표 일치 ${readable ?? '—'}%`;
      tabletConfidence.title = 'OCR confidence와 목표 문장 일치율은 글씨 모양의 정답 점수가 아닌 참고값입니다.';
    }
    const record = saveTabletReportRecord({ result, recognized, readable, targetText, pageIndex, sessionId, boundary, writingImage, shape });
    showTabletResultInCoach(record, result);
    document.querySelector('#showTabletCoachResult').classList.remove('hidden');
    // '지금 검사'를 직접 눌렀으면 검사가 끝난 뒤 결과 화면으로 옮겨 갑니다(자동 검사는 쓰던 판에 그대로 둡니다).
    if (!automatic && tabletDialog.open && stillSamePage) goToTabletResult();
  } catch (error) {
    tabletOcrFeedback.textContent = error.message || '검사를 완료하지 못했어요.';
    tabletConfidence.textContent = 'OCR 확인 필요';
  } finally {
    tabletInspectBusy = false;
    document.querySelector('#tabletInspectNow').disabled = false;
  }
}

function tabletReportThumbnail() {
  const maxWidth = 420;
  const scale = Math.min(1, maxWidth / (tabletLayout?.width || maxWidth));
  return tabletPracticeImageDataURL(scale, 'image/jpeg', 0.56) || '';
}

function saveTabletReportRecord({ result, recognized, readable, targetText, pageIndex = tabletPageIndex, sessionId = tabletSessionId, boundary = {}, writingImage = '', shape = null }) {
  const recordId = `${sessionId || 'tablet-session'}:${pageIndex}`;
  const existing = analysisHistory.find((item) => item.id === recordId);
  // 예전에는 weakCharacters 키가 두 번 있어 뒤의 빈 배열이 계산 결과를 덮어썼습니다.
  // OCR로 읽히지 않은 글자에 더해, 칸 밖으로 나가거나 치우치게 쓴 글자도 다시 연습할 글자로 모읍니다.
  const weakCharacters = [...new Set([...weakCharactersFor(recognized, result.words, targetText), ...(shape?.issueCharacters || [])])];
  const boundaryScore = Number(boundary.score);
  const record = {
    ...(existing || {}),
    id: recordId,
    mode: '태블릿 연습',
    text: recognized,
    tabletOcrText: recognized,
    confidence: confidencePercent(result.confidence),
    targetText: String(targetText || '').trim(),
    targetMatchPercent: readable,
    tabletBoundaryPercent: boundary.score !== undefined && boundary.score !== '' && Number.isFinite(boundaryScore) ? boundaryScore : null,
    tabletExpectedCellsFilled: boundary.occupancy || null,
    weakCharacters,
    tabletShape: shape ? { total: shape.total, centered: shape.centered, sized: shape.sized, evenness: shape.evenness, summary: shapeSummaryText(shape) } : null,
    tabletPage: pageIndex + 1,
    spelling: '',
    writingImage: writingImage || existing?.writingImage || '',
    provider: result.source || document.querySelector('#analysisProvider').value,
    createdAt: new Date().toISOString()
  };
  analysisHistory = [record, ...analysisHistory.filter((item) => item.id !== recordId)].slice(0, HISTORY_LIMIT);
  lastAnalysis = record;
  persistHistory();
  return record;
}

function showTabletResultInCoach(record, ocrResult) {
  const text = record.tabletOcrText || record.text || '글자를 읽지 못했어요. 획을 조금 크게 써보세요.';
  resultEmpty.classList.add('hidden');
  resultError.classList.add('hidden');
  resultContent.classList.remove('hidden');
  document.querySelector('#resultModeTag').classList.remove('hidden');
  showScore(record, `칸 연습 · 칸 안쪽 획 ${record.tabletBoundaryPercent ?? '—'}% · 목표 칸 채움 ${record.tabletExpectedCellsFilled ? `${record.tabletExpectedCellsFilled}%` : '—'}.`);
  showRedPen(text, record.targetText);
  document.querySelector('#recognizedEditor').value = flowText(text);
  document.querySelector('#proofreadComparison').classList.add('hidden');
  record.spelling = renderRuleCheck(record.tabletOcrText || record.text, record.targetText);
  persistHistory();
  setProofreadButton();
  renderWordChips(ocrResult.words);
  document.querySelector('#weakPracticeLetters').textContent = record.weakCharacters?.length
    ? record.weakCharacters.join(' · ')
    : '이번 검사에서 뚜렷하게 어려운 글자를 찾지 못했어요.';
  document.querySelector('#printWeakWorksheet').disabled = !record.weakCharacters?.length;
  document.querySelector('#shapeFeedback').textContent = record.tabletShape?.summary
    ? `태블릿 사각 칸 관찰 · ${record.tabletShape.summary} (참고용 관찰이며 공인 점수가 아니에요.)`
    : '사각 칸 안에 쓴 글자가 없어 모양을 살펴보지 못했어요.';
  document.querySelector('.api-status').innerHTML = '<span></span> 태블릿 연습 결과';
  askAiImage = record.writingImage || '';
  // (2026-12-15, 2.46 → 2.49) 결과 화면 왼쪽에는 검사한 칸 연습 쪽을 보여 줍니다(예전에는 앞서 올린 스캔 사진이 남아 있었음).
  // 쓰는 중 자동 검사도 결과 칸을 바꾸므로 머리글·그림도 함께 칸 연습으로 맞춥니다. 화면 이동은 '지금 검사'·'결과 보기'만.
  const scale = Math.min(1, 1400 / Math.max(1, tabletLayout?.width || 1));
  lastTabletResultImage = tabletPracticeImageDataURL(scale, 'image/jpeg', 0.86) || record.writingImage || '';
  prepareTabletResult();
}
let lastTabletResultImage = '';
function prepareTabletResult() {
  prepareResult('write', { from: 'tablet', image: lastTabletResultImage, label: '칸 연습', figureTitle: '칸 연습 쪽' });
}

// 결과 화면으로 갈 때는 쓰던 칸 연습을 그대로 남겨 두고, 다시 '칸 연습'을 누르면 이어서 씁니다.
let tabletResumeSession = null;
function goToTabletResult() {
  tabletResumeSession = tabletSessionId;
  tabletDialog.close();
  if (resultState.from !== 'tablet') prepareTabletResult();
  if (location.hash !== '#result') history.pushState(null, '', '#result');
  showView('result', { scroll: true });
  showToast('칸 연습 검사 결과예요. ‘칸 연습 이어 쓰기’를 누르면 쓰던 곳에서 이어서 써요.');
}
document.querySelector('#showTabletCoachResult').addEventListener('click', goToTabletResult);

function scheduleTabletAutoInspect() {
  clearTimeout(tabletAutoInspectTimer);
  tabletAutoInspectTimer = setTimeout(() => inspectTabletWriting({ automatic: true }), 1250);
}

function openTabletPractice() {
  if (tabletResumeSession && tabletResumeSession === tabletSessionId && tabletStrokesByPage.some((page) => page?.length)) {
    tabletResumeSession = null;
    tabletDialog.showModal();
    requestAnimationFrame(() => {
      renderTabletPractice();
      tabletResizeObserver?.disconnect();
      tabletResizeObserver = new ResizeObserver(onTabletBoardResize);
      tabletResizeObserver.observe(tabletCanvas);
    });
    return;
  }
  tabletResumeSession = null;
  tabletTextTouched = false;
  const initialText = document.querySelector('#practicePrompt').textContent.trim();
  tabletTextInput.value = initialText;
  const matchingContent = Object.entries(tabletPracticeContents).find(([, item]) => item.text === initialText);
  tabletContentSelect.value = matchingContent?.[0] || 'custom';
  tabletPageIndex = 0;
  tabletStrokesByPage = [];
  tabletSessionId = `tablet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  tabletOcrFeedback.textContent = '옅은 글씨 위에 겹쳐 쓰면 OCR 결과와 비교해요.';
  tabletConfidence.textContent = '읽힘 —';
  tabletDialog.showModal();
  requestAnimationFrame(() => {
    renderTabletPractice();
    tabletResizeObserver?.disconnect();
    tabletResizeObserver = new ResizeObserver(onTabletBoardResize);
    tabletResizeObserver.observe(tabletCanvas);
  });
}

document.querySelector('#tabletPracticeOpen').addEventListener('click', openTabletPractice);
document.querySelector('#tabletPracticeClose').addEventListener('click', () => tabletDialog.close());
tabletDialog.addEventListener('close', () => {
  tabletResizeObserver?.disconnect();
  clearTimeout(tabletAutoInspectTimer);
  tabletInk.reset();
  // (2026-12-16, 2.54) 글을 고르거나 바꾸거나 판에 써 봤으면, 쓰기에서 올린 사진을 이 글과 견줍니다.
  if (tabletTextTouched && tabletTextInput.value.trim()) tabletChosenText = tabletTextInput.value.trim();
  refreshUploadCompare();
});
tabletTextInput.addEventListener('input', () => {
  tabletTextTouched = true;
  if (tabletContentSelect.value !== 'custom' && tabletTextInput.value !== tabletPracticeContents[tabletContentSelect.value]?.text) tabletContentSelect.value = 'custom';
  tabletPageIndex = 0;
  tabletStrokesByPage = [];
  tabletSessionId = `tablet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  tabletOcrFeedback.textContent = '옅은 글씨 위에 겹쳐 써보세요.';
  tabletConfidence.textContent = '읽힘 —';
  renderTabletPractice();
});
function eraseOnTablet(event) {
  if (!tabletLayout) return;
  const list = tabletStrokesByPage[tabletPageIndex] || [];
  const next = strokesAfterErase(list, tabletPoint(event), 16 / tabletLayout.width, 16 / tabletLayout.height);
  if (next.length === list.length) return;
  tabletStrokesByPage[tabletPageIndex] = next;
  renderTabletPractice();
  scheduleTabletAutoInspect();
}
function redrawTabletInk() {
  if (!tabletLayout) return;
  tabletInkContext.clearRect(0, 0, tabletLayout.width, tabletLayout.height);
  [...(tabletStrokesByPage[tabletPageIndex] || []), ...(tabletInk?.live() || [])].forEach((stroke) => drawTabletStroke(tabletInkContext, stroke, tabletLayout.width, tabletLayout.height));
}
tabletInk = InkGuard.attach(tabletInkCanvas, {
  ready: () => Boolean(tabletLayout),
  allow: allowPointer,
  point: (event) => withPressure(tabletPoint(event), event),
  // 다음 획을 쓰기 시작하면 자동 검사를 미뤄, 글자를 쓰는 도중에 OCR이 돌지 않게 합니다.
  start: () => clearTimeout(tabletAutoInspectTimer),
  draw(points, from) {
    if (from === 0) return drawTabletStroke(tabletInkContext, points, tabletLayout.width, tabletLayout.height);
    for (let index = from; index < points.length; index += 1) drawTabletSegment(points[index - 1], points[index]);
  },
  redraw: redrawTabletInk,
  commit(points) {
    tabletTextTouched = true;
    if (!tabletStrokesByPage[tabletPageIndex]) tabletStrokesByPage[tabletPageIndex] = [];
    tabletStrokesByPage[tabletPageIndex].push(points);
    updateTabletBoundaryFeedback();
    updateTabletShapeFeedback();
    scheduleTabletAutoInspect();
  },
  erase: eraseOnTablet
});

document.querySelector('#tabletPrevPage').addEventListener('click', () => {
  if (tabletPageIndex <= 0) return;
  tabletPageIndex -= 1;
  renderTabletPractice();
});
document.querySelector('#tabletNextPage').addEventListener('click', () => {
  if (tabletPageIndex >= tabletPages.length - 1) return;
  tabletPageIndex += 1;
  renderTabletPractice();
});
document.querySelector('#tabletUndo').addEventListener('click', () => {
  tabletStrokesByPage[tabletPageIndex]?.pop();
  renderTabletPractice();
  scheduleTabletAutoInspect();
});
document.querySelector('#tabletClear').addEventListener('click', () => {
  tabletStrokesByPage[tabletPageIndex] = [];
  tabletOcrFeedback.textContent = '이 페이지를 지웠어요. 다시 써보세요.';
  tabletConfidence.textContent = '읽힘 —';
  renderTabletPractice();
});
document.querySelector('#tabletSaveImage').addEventListener('click', async () => {
  if (!tabletPageHasInk()) return showToast('먼저 저장할 글씨를 써주세요.');
  try {
    const imageData = tabletPracticeImageDataURL(2, 'image/png');
    if (!imageData) return showToast('이미지를 만들지 못했어요. 다시 시도해 주세요.');
    await downloadDataURL(imageData, `또박또박-연습-${tabletPageIndex + 1}-${new Date().toISOString().slice(0, 10)}.png`);
    showToast('연습한 페이지를 이미지로 저장했어요. ‘사진 올리기’로 다시 불러와 검사할 수 있어요.');
  } catch {
    showToast('이미지를 저장하지 못했어요. 다시 시도해 주세요.');
  }
});
document.querySelector('#tabletInspectNow').addEventListener('click', () => inspectTabletWriting());

document.querySelector('#speakPrompt').addEventListener('click', () => {
  if (!('speechSynthesis' in window)) return showToast('이 브라우저에서는 문장 듣기를 지원하지 않아요.');
  window.speechSynthesis.cancel();
  const utterance = new SpeechSynthesisUtterance(document.querySelector('#practicePrompt').textContent);
  utterance.lang = 'ko-KR';
  utterance.rate = 0.82;
  window.speechSynthesis.speak(utterance);
});

async function startCamera(deviceId = '') {
  stopCamera();
  try {
    const video = { width: { ideal: 1920 }, height: { ideal: 1080 } };
    if (deviceId) video.deviceId = { exact: deviceId };
    else video.facingMode = { ideal: 'environment' };
    cameraStream = await navigator.mediaDevices.getUserMedia({ video, audio: false });
    cameraVideo.srcObject = cameraStream;
    cameraMessage.classList.add('hidden');
    const devices = await navigator.mediaDevices.enumerateDevices();
    const cameras = devices.filter((device) => device.kind === 'videoinput');
    cameraSelect.replaceChildren();
    cameras.forEach((camera, index) => {
      const option = document.createElement('option');
      option.value = camera.deviceId;
      option.textContent = camera.label || `카메라 ${index + 1}`;
      option.selected = camera.deviceId === cameraStream.getVideoTracks()[0]?.getSettings().deviceId;
      cameraSelect.append(option);
    });
    cameraSelect.disabled = cameras.length < 2;
    if (!cameras.length) {
      const option = new Option('사용 가능한 카메라 없음', '');
      cameraSelect.append(option);
      cameraSelect.disabled = true;
    }
  } catch (error) {
    cameraMessage.textContent = error.name === 'NotAllowedError'
      ? '카메라 권한이 필요해요. 브라우저 설정에서 카메라 접근을 허용해 주세요.'
      : '카메라를 열 수 없어요. 사진을 올리는 방법을 이용해 주세요.';
    cameraMessage.classList.remove('hidden');
    document.querySelector('#captureButton').disabled = true;
  }
}
// (2026-12-17, 2.57) 카메라 화면을 실제로 찍히는 비율(영상의 가로:세로)로 보여 줍니다.
// 예전에는 4:3 상자에 영상을 꽉 채워(cover) 위아래나 좌우가 잘려 보였는데, 찍힌 사진에는 그 잘린 부분까지 들어가 연습지 테두리를 맞추기 어려웠습니다.
// 휴대폰을 돌려 영상 크기가 바뀌면(resize) 다시 맞춥니다. 찍기는 예전처럼 영상 전체를 그대로 씁니다.
const cameraView = document.querySelector('.camera-view');
function fitCameraView() {
  if (!cameraVideo.videoWidth || !cameraVideo.videoHeight) return;
  cameraView.style.setProperty('--camera-ratio', (cameraVideo.videoWidth / cameraVideo.videoHeight).toFixed(4));
}
cameraVideo.addEventListener('loadedmetadata', fitCameraView);
cameraVideo.addEventListener('resize', fitCameraView);
function stopCamera() {
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  cameraVideo.srcObject = null;
}
document.querySelector('#cameraButton').addEventListener('click', async () => {
  cameraCaptureHandler = null;
  document.querySelector('#cameraHint').textContent = '밝은 곳에서 글씨가 화면 안에 잘 들어오게 찍어 주세요.';
  if (!navigator.mediaDevices?.getUserMedia) return showToast('카메라 사용을 지원하지 않는 브라우저예요. 사진을 올려주세요.');
  document.querySelector('#captureButton').disabled = false;
  cameraDialog.showModal();
  await startCamera();
});
cameraSelect.addEventListener('change', () => startCamera(cameraSelect.value));
document.querySelector('#closeCamera').addEventListener('click', () => cameraDialog.close());
cameraDialog.addEventListener('close', () => {
  stopCamera();
  // 찍지 않고 닫으면 도전 채점 연결을 풉니다(다음에 쓰기 화면 카메라가 도전으로 가지 않게).
  setTimeout(() => { if (!cameraDialog.open) cameraCaptureHandler = null; }, 0);
});
let cameraCaptureHandler = null;
document.querySelector('#captureButton').addEventListener('click', () => {
  if (!cameraVideo.videoWidth) return showToast('카메라 화면이 준비될 때까지 잠시 기다려 주세요.');
  const photoCanvas = document.querySelector('#captureCanvas');
  photoCanvas.width = cameraVideo.videoWidth;
  photoCanvas.height = cameraVideo.videoHeight;
  photoCanvas.getContext('2d').drawImage(cameraVideo, 0, 0);
  if (cameraCaptureHandler) {
    const handler = cameraCaptureHandler;
    cameraCaptureHandler = null;
    const shot = photoCanvas.toDataURL('image/jpeg', 0.92);
    cameraDialog.close();
    handler(shot);
    return;
  }
  setUploadedPhoto(photoCanvas.toDataURL('image/jpeg', 0.9));
  strokes = [];
  redoStack = [];
  hasInk = false;
  updatePlaceholder();
  cameraDialog.close();
  showToast('촬영했어요. 사진이 잘 보이면 분석해 보세요.');
});

function escapeHTML(value) {
  return String(value).replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
}

const worksheetType = document.querySelector('#worksheetType');
const worksheetText = document.querySelector('#worksheetText');
const weakLetterField = document.querySelector('#weakLetterField');
const weakLetters = document.querySelector('#weakLetters');
const worksheetPreview = document.querySelector('#worksheetPreview');
const worksheetPromptSelect = document.querySelector('#worksheetPromptSelect');
const squareSizeField = document.querySelector('#squareSizeField');
const squareSizeSelect = document.querySelector('#squareSizeSelect');
const squareSizeRatios = [1, 1.33, 1.66, 2];
const practiceContents = {
  'sentence-spring': { label: '봄이 오면 꽃이 핍니다.', text: '봄이 오면 꽃이 핍니다.', author: '연습 문장' },
  'sentence-school': { label: '학교 가는 길에 새를 보았습니다.', text: '학교 가는 길에 새를 보았습니다.', author: '연습 문장' },
  'sentence-friends': { label: '친구와 사이좋게 지내요.', text: '친구와 사이좋게 지내요.', author: '연습 문장' },
  'sentence-family': { label: '우리 가족은 함께 산책을 합니다.', text: '우리 가족은 함께 산책을 합니다.', author: '연습 문장' },
  'sentence-book': { label: '책을 읽고 생각을 나누었습니다.', text: '책을 읽고 생각을 나누었습니다.', author: '연습 문장' },
  'poem-seosi': {
    label: '서시', author: '윤동주',
    text: '죽는 날까지 하늘을 우러러\n한 점 부끄럼이 없기를,\n잎새에 이는 바람에도\n나는 괴로워했다.\n별을 노래하는 마음으로\n모든 죽어가는 것을 사랑해야지\n그리고 나한테 주어진 길을\n걸어가야겠다.\n오늘 밤에도 별이 바람에 스치운다.',
    source: 'https://ko.wikisource.org/wiki/서시_(윤동주)'
  },
  'poem-jindallae': {
    label: '진달래꽃', author: '김소월',
    text: '나 보기가 역겨워\n가실 때에는\n말없이 고이 보내 드리오리다.\n영변에 약산\n진달래꽃\n아름 따다 가실 길에 뿌리오리다.\n가시는 걸음걸음\n놓인 그 꽃을\n사뿐히 즈려밟고 가시옵소서.\n나 보기가 역겨워\n가실 때에는\n죽어도 아니 눈물 흘리오리다.',
    source: 'https://ko.wikisource.org/wiki/진달래꽃_(김소월)'
  },
  'poem-omaya': {
    label: '엄마야 누나야', author: '김소월',
    text: '엄마야 누나야 강변 살자\n뜰에는 반짝이는 금모래빛\n뒷문 밖에는 갈잎의 노래\n엄마야 누나야 강변 살자',
    source: 'https://ko.wikisource.org/wiki/엄마야_누나야_(김소월)'
  },
  'poem-newroad': {
    label: '새로운 길', author: '윤동주',
    text: '내를 건너서 숲으로\n고개를 넘어서 마을로\n어제도 가고 오늘도 갈\n나의 길 새로운 길\n민들레가 피고 까치가 날고\n아가씨가 지나고 바람이 일고\n나의 길은 언제나 새로운 길\n오늘도… 내일도…\n내를 건너서 숲으로\n고개를 넘어서 마을로',
    source: 'https://ko.wikisource.org/wiki/새로운_길_(윤동주)'
  },
  'poem-sanyuhwa': {
    label: '산유화', author: '김소월',
    text: '산에는 꽃 피네\n꽃이 피네\n갈 봄 여름 없이\n꽃이 피네\n산에\n산에\n피는 꽃은\n저만치 혼자서 피어 있네\n산에서 우는 작은 새여\n꽃이 좋아\n산에서\n사노라네',
    source: 'https://ko.wikisource.org/wiki/산유화_(김소월)'
  },
  'poem-bluegrape': {
    label: '청포도 (일부)', author: '이육사',
    text: '내 고장 칠월은\n청포도가 익어 가는 시절\n이 마을 전설이 주저리주저리 열리고\n먼 데 하늘이 꿈꾸며 알알이 들어와 박혀\n하늘 밑 푸른 바다가 가슴을 열고\n흰 돛단배가 곱게 밀려서 오면\n내가 바라는 손님은 고달픈 몸으로\n청포를 입고 찾아온다고 했으니',
    source: 'https://ko.wikisource.org/wiki/청포도_(이육사)'
  },
  'poem-selfportrait': {
    label: '자화상 (일부)', author: '윤동주',
    text: '산모퉁이를 돌아 논가 외딴 우물을\n홀로 찾아가선 가만히 들여다봅니다.\n우물 속에는 달이 밝고 구름이 흐르고\n하늘이 펼치고 파아란 바람이 불고\n가을이 있습니다.\n그리고 한 사나이가 있습니다.\n어쩐지 그 사나이가 미워져 돌아갑니다.\n돌아가다 생각하니 그 사나이가 가엾어집니다.\n도로 가 들여다보니 사나이는 그대로 있습니다.\n다시 그 사나이가 미워져 돌아갑니다.\n돌아가다 생각하니 그 사나이가 그리워집니다.',
    source: 'https://ko.wikisource.org/wiki/자화상_(윤동주)'
  }
};

// 쓰기 화면 '문장 바꾸기'에만 있는 기본 문장(내 문장 중복 검사에도 씁니다).
const extraPromptSentences = ['하늘이 맑고 푸릅니다.', '나무에 작은 새가 앉았어요.', '바른 글씨는 마음을 전해요.', '오늘도 즐겁게 공부해요.', '맛있는 김치찌개를 먹었다.'];

// ---------- 내 문장 (2026-12-14, 2.37) ----------
// 직접 입력한 연습 글을 이 기기 브라우저(localStorage)에만 저장해 쓰기·도전·연습지 목록에서 함께 씁니다. 서버로 보내지 않습니다.
// 시처럼 줄바꿈이 있는 글은 줄바꿈을 지켜 저장합니다. 목록을 바꾸면 'mysentences-change' 이벤트로 각 화면이 다시 그립니다.
const MY_SENTENCES_KEY = 'ttoBakMySentences';
const MY_SENTENCES_MAX = 30;
const MY_SENTENCE_MAX_LENGTH = 300;
const MySentences = {
  normalize(text) {
    return String(text || '').replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, ' ').split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n').slice(0, MY_SENTENCE_MAX_LENGTH).trim();
  },
  key(text) {
    return MySentences.normalize(text).replace(/\s+/g, ' ');
  },
  isBuiltin(text) {
    const key = MySentences.key(text);
    return Boolean(key) && [...Object.values(practiceContents).map((item) => item.text), ...extraPromptSentences].some((value) => MySentences.key(value) === key);
  },
  list() {
    try {
      const value = JSON.parse(localStorage.getItem(MY_SENTENCES_KEY) || '[]');
      return Array.isArray(value)
        ? value.filter((item) => item && typeof item.id === 'string' && typeof item.text === 'string' && item.text.trim()).slice(0, MY_SENTENCES_MAX)
        : [];
    } catch {
      return [];
    }
  },
  get(id) {
    return MySentences.list().find((item) => item.id === id) || null;
  },
  find(text) {
    const key = MySentences.key(text);
    return key ? MySentences.list().find((item) => MySentences.key(item.text) === key) || null : null;
  },
  store(list) {
    localStorage.setItem(MY_SENTENCES_KEY, JSON.stringify(list));
    window.dispatchEvent(new CustomEvent('mysentences-change'));
  },
  add(text) {
    const clean = MySentences.normalize(text);
    if ((clean.match(/[가-힣]/g) || []).length < 2) return { ok: false, message: '한글을 두 글자 이상 써 주세요.' };
    if (MySentences.isBuiltin(clean)) return { ok: false, message: '기본 목록에 이미 있는 글이에요.' };
    const existing = MySentences.find(clean);
    if (existing) return { ok: true, item: existing, message: '이미 내 문장에 있어요.' };
    const list = MySentences.list();
    if (list.length >= MY_SENTENCES_MAX) return { ok: false, message: `내 문장은 ${MY_SENTENCES_MAX}개까지 저장돼요. 설정에서 안 쓰는 문장을 지워 주세요.` };
    const item = { id: `m${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, text: clean, savedAt: new Date().toISOString() };
    try {
      MySentences.store([item, ...list]);
    } catch {
      return { ok: false, message: '저장 공간이 모자라 저장하지 못했어요.' };
    }
    const cut = MySentences.key(text).length > MY_SENTENCE_MAX_LENGTH;
    return { ok: true, item, added: true, message: cut ? `${MY_SENTENCE_MAX_LENGTH}자까지만 저장했어요. 쓰기·도전·연습지 목록에서 고를 수 있어요.` : '내 문장에 저장했어요. 쓰기·도전·연습지 목록에서 고를 수 있어요.' };
  },
  remove(id) {
    MySentences.store(MySentences.list().filter((item) => item.id !== id));
  },
  label(text, max = 28) {
    const line = String(text).replace(/\n/g, ' / ');
    return line.length > max ? `${line.slice(0, max)}…` : line;
  }
};
window.MySentences = MySentences;
window.addEventListener('storage', (event) => {
  if (event.key === MY_SENTENCES_KEY) window.dispatchEvent(new CustomEvent('mysentences-change'));
});

const tabletExtraContents = {
  'tablet-garden': {
    label: '작은 텃밭', author: '또박또박 연습 글',
    text: '우리 집 작은 텃밭에 상추와 토마토를 심었습니다. 아침마다 물을 주고 흙을 살펴봅니다. 햇빛을 받은 잎이 하루하루 자랍니다. 가족과 함께 키운 채소를 수확할 날이 기다려집니다.'
  },
  'tablet-rain': {
    label: '비 오는 날', author: '또박또박 연습 글',
    text: '창문에 빗방울이 톡톡 떨어집니다. 우산을 쓰고 천천히 길을 걸었습니다. 빗물이 고인 곳에는 작은 동그라미가 생겼습니다. 비가 그친 뒤 맑은 하늘에 무지개가 나타났습니다.'
  },
  'tablet-sea': {
    label: '바닷가 산책', author: '또박또박 연습 글',
    text: '파란 바다 위로 하얀 파도가 밀려옵니다. 모래 위에는 작은 조개가 반짝입니다. 친구와 발자국을 나란히 남기며 걸었습니다. 바닷바람을 맞으니 마음까지 시원해졌습니다.'
  },
  'tablet-neighborhood': {
    label: '우리 동네', author: '또박또박 연습 글',
    text: '우리 동네에는 빵집과 도서관이 있습니다. 아침이면 가게 문이 하나씩 열립니다. 이웃들은 서로 반갑게 인사를 나눕니다. 깨끗한 길을 함께 가꾸며 즐겁게 살아갑니다.'
  },
  'tablet-stars': {
    label: '별이 빛나는 밤', author: '또박또박 연습 글',
    text: '해가 지고 하늘이 어두워지면 별이 하나씩 보입니다. 작은 별과 큰 별이 반짝입니다. 나는 가장 밝은 별을 찾아봅니다. 조용한 밤하늘을 바라보며 내일 할 일을 생각합니다.'
  },
  'tablet-market': {
    label: '시장 구경', author: '또박또박 연습 글',
    text: '시장에는 여러 가지 과일과 채소가 가득합니다. 빨간 사과와 노란 배가 바구니에 담겨 있습니다. 상인 아저씨가 환한 목소리로 손님을 맞이합니다. 필요한 것을 고르고 감사 인사를 했습니다.'
  },
  'tablet-bicycle': {
    label: '안전한 자전거 타기', author: '또박또박 연습 글',
    text: '자전거를 탈 때에는 헬멧을 꼭 씁니다. 출발하기 전에 브레이크와 바퀴를 확인합니다. 길에서는 천천히 달리고 사람을 조심합니다. 안전 약속을 지키면 모두가 즐겁게 탈 수 있습니다.'
  },
  'tablet-water': {
    label: '물을 아껴 써요', author: '또박또박 연습 글',
    text: '물은 사람과 동물과 식물에게 꼭 필요합니다. 이를 닦을 때에는 수도꼭지를 잠급니다. 물을 아껴 쓰면 깨끗한 물을 오래 지킬 수 있습니다. 작은 습관을 오늘부터 함께 실천해요.'
  },
  'tablet-sprout': {
    label: '새싹 관찰 일기', author: '또박또박 연습 글',
    text: '화분에 강낭콩 씨앗을 심었습니다. 며칠 뒤 흙 사이로 초록 싹이 올라왔습니다. 줄기는 햇빛을 향해 조금씩 자랍니다. 매일 달라지는 모습을 그림과 글로 기록합니다.'
  },
  'tablet-paperplane': {
    label: '종이비행기 만들기', author: '또박또박 연습 글',
    text: '종이를 반으로 접고 양쪽 모서리를 맞춥니다. 날개를 가지런히 접으면 종이비행기가 완성됩니다. 운동장에서 바람을 살펴 힘껏 날렸습니다. 친구의 비행기와 누가 더 멀리 가는지 살펴보았습니다.'
  }
};

const tabletPracticeContents = { ...practiceContents, ...tabletExtraContents };

function populateTabletContents() {
  tabletContentSelect.replaceChildren();
  const existing = document.createElement('optgroup');
  existing.label = '기본 연습 글';
  Object.entries(practiceContents).forEach(([id, item]) => existing.append(new Option(item.label, id)));
  const extra = document.createElement('optgroup');
  extra.label = '새 연습 글 10가지';
  Object.entries(tabletExtraContents).forEach(([id, item]) => extra.append(new Option(item.label, id)));
  tabletContentSelect.append(existing, extra, new Option('직접 입력하기', 'custom'));
  const quickPicks = document.querySelector('#tabletExtraPickList');
  quickPicks.replaceChildren();
  Object.entries(tabletExtraContents).forEach(([id, item]) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'tablet-extra-pick';
    button.dataset.content = id;
    button.textContent = item.label;
    button.addEventListener('click', () => {
      tabletContentSelect.value = id;
      setTabletContent(id);
    });
    quickPicks.append(button);
  });
}

populateTabletContents();

function setTabletContent(value) {
  const content = tabletPracticeContents[value];
  if (content) tabletTextInput.value = content.text;
  tabletPageIndex = 0;
  tabletStrokesByPage = [];
  tabletSessionId = `tablet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  tabletOcrFeedback.textContent = '옅은 글씨 위에 겹쳐 써보세요.';
  tabletConfidence.textContent = '읽힘 —';
  renderTabletPractice();
}

tabletContentSelect.addEventListener('change', () => {
  tabletTextTouched = true;
  if (tabletContentSelect.value === 'custom') {
    tabletTextInput.value = '';
    tabletPageIndex = 0;
    tabletStrokesByPage = [];
    tabletSessionId = `tablet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    renderTabletPractice();
    tabletTextInput.focus();
  } else setTabletContent(tabletContentSelect.value);
});

// ---------- 연습지(A4) ----------
// 2026-12-13 새로 만듦: 미리보기와 인쇄가 같은 HTML·같은 mm 규칙(styles.css의 .ws)을 씁니다.
// 쪽 크기 210×297mm, 여백 위 12·좌우 14·아래 10mm → 본문 182mm 폭. 머리말 30mm·꼬리말 6mm를 빼면 칸 영역은 239mm.
// 칸 수·줄 수는 이 높이를 꽉 채우도록 계산해 종이에 빈 곳이 남지 않게 합니다. 값을 바꾸면 styles.css의 .ws 규칙도 함께 바꾸세요.
const SHEET_BODY = { width: 182, height: 239 };

// 원고지 쓰기 방식: 한 글자에 한 칸, 띄어 쓰는 곳은 한 칸을 비우고, 줄 끝까지 빈칸 없이 채웁니다(낱말이 다음 줄로 이어질 수 있음).
// 줄의 첫 칸에는 띄어쓰기 빈칸을 두지 않습니다. 시처럼 줄바꿈(\n)이 있는 글은 그 줄바꿈을 지킵니다.
function wrapTextToCells(text, columns) {
  const rows = [];
  String(text || '').split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).forEach((line) => {
    let row = [];
    Array.from(line).forEach((character) => {
      if (row.length === columns) {
        rows.push(row);
        row = [];
      }
      if (character === ' ' && !row.length) return;
      row.push(character);
    });
    if (row.length) rows.push(row);
  });
  return rows;
}

// (2026-12-14) '연습할 내용' 상자: 예전에는 높이 14mm·2줄로 고정되어 긴 시(120자 이상)는 뒷부분이 잘렸습니다(2.37).
// 이제 글 길이로 줄 수를 어림해 상자 높이를 정하고, 길면 글씨를 조금 줄입니다. 시의 줄바꿈은 ' / '로 이어 보여 줍니다.
// 그래도 10줄을 넘는 아주 긴 글만 뒷부분을 줄이고, 줄였다는 것을 상자 안에 적습니다.
const PRACTICE_BOX_MAX_LINES = 10;
function practiceTextBox(text, emptyText) {
  const plain = String(text || '').split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ');
  if (!plain) return { html: `<p class="ws-text">${escapeHTML(emptyText)}</p>`, height: 14 };
  const content = `연습할 내용: ${plain}`;
  const width = (SHEET_BODY.width - 6) * 0.94; // 안쪽 여백 3mm × 2, 어림 오차 6%
  const countLines = (characters, pt) => {
    const em = pt * 0.3528;
    let lines = 1;
    let x = 0;
    characters.forEach((character) => {
      const w = (/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3\u4e00-\u9fff]/.test(character) ? 1 : character === ' ' ? 0.3 : 0.6) * em;
      if (x + w > width) { lines += 1; x = 0; }
      x += w;
    });
    return lines;
  };
  let characters = Array.from(content);
  let pt = 10.5;
  let lineHeight = 7;
  let lines = countLines(characters, pt);
  if (lines > 3) { pt = 9.5; lineHeight = 5.6; lines = countLines(characters, pt); }
  let shortened = false;
  while (lines > PRACTICE_BOX_MAX_LINES) {
    characters = characters.slice(0, Math.floor(characters.length * 0.95));
    shortened = true;
    lines = countLines([...characters, ...' … (글이 길어 여기까지 실었어요)'], pt);
  }
  lines = Math.max(2, lines);
  const height = Math.max(14, Math.round((lines * lineHeight + (pt < 10 ? 0.6 : 0)) * 10) / 10); // 짧은 글은 예전과 같은 14mm
  const shown = escapeHTML(characters.join('')) + (shortened ? ' <b>… (글이 길어 여기까지 실었어요)</b>' : '');
  return { html: `<p class="ws-text" style="height:${height}mm;font-size:${pt}pt;line-height:${lineHeight}mm;-webkit-line-clamp:${lines}">${shown}</p>`, height };
}

function sheetCellRow(characters, columns, guide = false) {
  return `<div class="sr">${Array.from({ length: columns }, (_, index) => {
    const character = characters[index] || '';
    const visible = guide && character && character !== ' ';
    const low = visible && LOW_PUNCTUATION.test(character) ? ' p' : '';
    return `<span class="sc${visible ? ' g' : ''}${low}">${visible ? escapeHTML(character) : ''}</span>`;
  }).join('')}</div>`;
}

function sheetPage({ kind, title, page = 1, pages = 1, guide, source = '', body, foot, code = null }) {
  return `<section class="print-page ws ws-${kind}">
    ${code ? WorksheetCode.html(code) : ''}
    <header class="ws-head">
      <div class="ws-title"><h3>${title}</h3><small>${pages > 1 ? `${page} / ${pages}쪽 · ` : ''}또박또박${code ? ` · 연습지 번호 ${escapeHTML(WorksheetCode.label(code))}` : ''}</small></div>
      <div class="ws-meta"><span>이름<i></i></span><span>날짜<i class="short"></i>년<i class="tiny"></i>월<i class="tiny"></i>일</span></div>
      <p class="ws-guide">${guide}</p>
      <p class="ws-source">${source}</p>
    </header>
    <div class="ws-body">${body}</div>
    <footer class="ws-foot">${foot}</footer>
  </section>`;
}

// ---------- (2026-12-14, 2.37) 연습지 표시: 네 모서리 검은 네모 + 번호 띠 ----------
// 사각 칸 공책과 따라 쓰기 연습지에 찍습니다. 사진을 올리면 worksheet-scan.js가 네모로 종이를 반듯하게 펴고,
// 번호 띠를 읽어 어떤 연습지(종류·칸 크기·연습할 내용·쪽)인지 알아낸 뒤 칸마다 검사합니다.
// 위치는 쪽 왼쪽 위 기준 mm입니다. 바꾸면 이미 인쇄한 연습지를 읽지 못하니 바꾸지 마세요.
// 번호 띠: 30비트를 한 비트에 1.5mm 칸 두 개(검정·흰색 = 1, 흰색·검정 = 0)로 찍습니다(맨체스터 부호).
// 비트마다 검정과 흰색이 함께 있어 그림자로 밝기가 달라도 두 칸을 견주어 읽을 수 있습니다.
const WorksheetCode = {
  marker: { size: 6, centers: [[9, 9], [201, 9], [201, 288], [9, 288]] },
  strip: { x: 60, y: 6.6, half: 1.5, height: 3.6 },
  // kind 1 = 사각 칸, 2 = 따라 쓰기 · level = 칸 크기 단계(0부터) · box = '연습할 내용' 상자 높이 − 14mm
  // record 0이면 content = 기본 내용 번호(practiceContents 순서), 1이면 이 기기의 인쇄 기록 번호 · content 511 = 내용 없음
  fields: [['kind', 2], ['level', 3], ['box', 6], ['page', 4], ['record', 1], ['content', 9]],
  NONE: 511,
  crc5(bits) {
    let crc = 0x1f;
    bits.forEach((bit) => {
      const top = (crc >> 4) & 1;
      crc = (crc << 1) & 0x1f;
      if (top ^ bit) crc ^= 0x05;
    });
    return crc;
  },
  encode(values) {
    const bits = [];
    this.fields.forEach(([name, size]) => {
      const value = Math.max(0, Math.min((1 << size) - 1, Math.round(Number(values[name]) || 0)));
      for (let shift = size - 1; shift >= 0; shift -= 1) bits.push((value >> shift) & 1);
    });
    const crc = this.crc5(bits);
    for (let shift = 4; shift >= 0; shift -= 1) bits.push((crc >> shift) & 1);
    return bits;
  },
  decode(bits) {
    if (!Array.isArray(bits) || bits.length !== 30) return null;
    const data = bits.slice(0, 25);
    const crc = bits.slice(25).reduce((value, bit) => (value << 1) | bit, 0);
    if (this.crc5(data) !== crc) return null;
    const values = {};
    let index = 0;
    this.fields.forEach(([name, size]) => {
      values[name] = data.slice(index, index + size).reduce((value, bit) => (value << 1) | bit, 0);
      index += size;
    });
    if (values.kind !== 1 && values.kind !== 2) return null;
    values.kindName = values.kind === 1 ? 'square' : 'trace';
    return values;
  },
  html(code) {
    const values = { ...code, kind: code.kind === 'trace' ? 2 : 1 };
    const { size, centers } = this.marker;
    const marks = centers.map(([x, y]) => `<i class="ws-mark" style="left:${x - size / 2}mm;top:${y - size / 2}mm"></i>`).join('');
    const { x, y, half, height } = this.strip;
    const bars = this.encode(values).map((bit, index) => `<i style="left:${(x + (index * 2 + (bit ? 0 : 1)) * half).toFixed(2)}mm;top:${y}mm;width:${half}mm;height:${height}mm"></i>`).join('');
    return `<div class="ws-marks" aria-hidden="true">${marks}<span class="ws-code">${bars}</span></div>`;
  },
  label(code) {
    const kind = code.kind === 'trace' || code.kind === 2 ? '따라' : `칸${(code.level || 0) + 1}`;
    const content = code.content === this.NONE ? '빈' : `${code.record ? 'M' : 'B'}${String(code.content).padStart(3, '0')}`;
    return `${kind}-${content}${code.page ? `-${code.page + 1}` : ''}`;
  }
};

function normalizeSheetText(text) {
  return String(text || '').split(/\n+/).map((line) => line.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
}

// 직접 입력한 글·내 문장으로 인쇄한 연습지는 번호 띠에 글을 다 담을 수 없어, 이 기기에 '인쇄 기록'을 남기고 그 번호를 찍습니다.
// 그래서 다른 기기에서 사진을 올리면 어떤 글인지 물어봅니다(2.37 결정).
const PRINTED_SHEETS_KEY = 'ttoBakPrintedSheets';
const PRINTED_SHEETS_MAX = 120;
const PrintedSheets = {
  list() {
    try {
      const value = JSON.parse(localStorage.getItem(PRINTED_SHEETS_KEY) || '[]');
      return Array.isArray(value) ? value.filter((item) => item && Number.isInteger(item.n) && item.n >= 1 && item.n <= 510 && typeof item.text === 'string') : [];
    } catch {
      return [];
    }
  },
  find(text) {
    const plain = normalizeSheetText(text);
    return plain ? this.list().find((item) => normalizeSheetText(item.text) === plain) || null : null;
  },
  get(n) {
    return this.list().find((item) => item.n === n) || null;
  },
  // 미리보기와 인쇄가 같은 번호를 쓰도록, 아직 저장하지 않은 글에는 '다음 번호'를 미리 알려 줍니다.
  peek(text) {
    const found = this.find(text);
    if (found) return found.n;
    const list = this.list();
    const used = new Set(list.map((item) => item.n));
    let n = list.length ? list[list.length - 1].n : 0;
    for (let step = 0; step < 510; step += 1) {
      n = (n % 510) + 1;
      if (!used.has(n)) return n;
    }
    return 1;
  },
  remember(text) {
    const plain = normalizeSheetText(text);
    if (!plain || worksheetBuiltinIndex(plain) >= 0) return null;
    let list = this.list();
    const now = new Date().toISOString();
    const found = list.find((item) => normalizeSheetText(item.text) === plain);
    if (found) found.at = now;
    else list.push({ n: this.peek(plain), text: String(text).trim().slice(0, 2000), at: now });
    while (list.length > PRINTED_SHEETS_MAX) {
      const oldest = list.reduce((a, b) => (String(a.at) <= String(b.at) ? a : b));
      list = list.filter((item) => item !== oldest);
    }
    try {
      localStorage.setItem(PRINTED_SHEETS_KEY, JSON.stringify(list));
    } catch { /* 저장 공간이 가득 차도 인쇄는 그대로 합니다. 다른 기기처럼 내용을 물어보게 됩니다. */ }
    return found || list[list.length - 1];
  }
};
// 기본 내용 번호는 practiceContents에 적은 순서입니다. 이미 인쇄한 연습지를 읽을 수 있도록 새 내용은 맨 뒤에만 덧붙이세요.
function worksheetBuiltinIndex(text) {
  const plain = normalizeSheetText(text);
  return Object.keys(practiceContents).findIndex((key) => normalizeSheetText(practiceContents[key].text) === plain);
}
function worksheetContentRef(text) {
  const plain = normalizeSheetText(text);
  if (!plain) return { record: 0, content: WorksheetCode.NONE };
  const index = worksheetBuiltinIndex(plain);
  if (index >= 0 && index < 500) return { record: 0, content: index };
  return { record: 1, content: PrintedSheets.peek(plain) };
}

// 사각 칸: 위 '연습할 내용' 상자(글 길이에 따라 14mm부터) + 크기 안내 6.5mm + 사이 1.5mm를 뺀 높이를 칸으로 꽉 채웁니다.
// 고른 단계 크기(13mm × 배율)에 가깝게 줄 수를 정한 뒤, 칸 크기를 조금 맞춰 아래 빈 곳이 남지 않게 합니다.
function squareGridSpec(ratio, boxHeight) {
  const target = 13 * ratio;
  const gridHeight = SHEET_BODY.height - boxHeight - 8 - 0.5; // 8mm: 크기 안내 6.5mm + 사이 1.5mm, 0.5mm: 맨 아래 칸 테두리가 잘리지 않게
  const columns = Math.floor(SHEET_BODY.width / target);
  const rowCount = Math.ceil(gridHeight / target - 0.2);
  const cell = Number(Math.min(gridHeight / rowCount, (SHEET_BODY.width - 0.4) / columns).toFixed(2));
  return { columns, rowCount, cell };
}
// 따라 쓰기: 칸 12.9mm × 14칸(181mm). 본보기 줄 + 따라 쓰는 줄 = 한 묶음 → 한 쪽에 9묶음.
// 남는 묶음은 같은 문장을 되풀이하지 않고 다른 연습 문장(practiceFillerText)으로 채웁니다.
const TRACE_SHEET = { columns: 14, cell: 12.9, perPage: 9, placeholder: '따라 쓸 문장을 입력해 주세요.' };
function traceSheetRows(text) {
  const own = text || TRACE_SHEET.placeholder;
  const ownRows = wrapTextToCells(own, TRACE_SHEET.columns).length;
  const pageCount = Math.max(1, Math.ceil(ownRows / TRACE_SHEET.perPage));
  const rows = wrapTextToCells(`${own} ${practiceFillerText(own)}`, TRACE_SHEET.columns).slice(0, pageCount * TRACE_SHEET.perPage);
  while (rows.length < pageCount * TRACE_SHEET.perPage) rows.push([]);
  return { rows, ownRows, pageCount };
}

// 사진 검사(worksheet-scan.js)가 쓰는 칸 위치(쪽 왼쪽 위 기준 mm). styles.css의 .ws 여백(위 12·좌우 14mm)·머리말 30mm,
// 칸 선 0.3mm(.sr 왼쪽·첫 줄 위 + 칸 오른쪽·아래)와 짝을 이룹니다. 칸 네모는 선의 가운데부터 잽니다.
window.WorksheetSpec = {
  code: WorksheetCode,
  printed: PrintedSheets,
  squareGeometry(level, boxHeight) {
    const ratio = squareSizeRatios[level] ?? 1;
    const { columns, rowCount, cell } = squareGridSpec(ratio, boxHeight);
    const gridTop = 12 + 30 + boxHeight + 8;
    const rowLeft = 14 + (SHEET_BODY.width - (0.3 + columns * cell)) / 2;
    return { columns, cell, gridX: rowLeft + 0.15, rowTops: Array.from({ length: rowCount }, (_, row) => gridTop + 0.15 + row * cell) };
  },
  traceGeometry(text, page) {
    const { rows, ownRows, pageCount } = traceSheetRows(text);
    const { columns, cell, perPage } = TRACE_SHEET;
    const pairHeight = 0.3 + cell * 2;
    const gap = (SHEET_BODY.height - perPage * pairHeight) / (perPage - 1); // .ws-body의 justify-content: space-between
    const rowLeft = 14 + (SHEET_BODY.width - (0.3 + columns * cell)) / 2;
    const first = Math.min(page, pageCount - 1) * perPage;
    return {
      columns,
      cell,
      gridX: rowLeft + 0.15,
      pageCount,
      // 혼자 쓰는 줄(묶음의 두 번째 줄)만 검사합니다. 위 줄은 연한 본보기 글자를 따라 쓰는 줄입니다.
      rows: rows.slice(first, first + perPage).map((characters, index) => ({
        top: 42 + index * (pairHeight + gap) + 0.15 + cell,
        characters,
        own: first + index < ownRows
      }))
    };
  },
  // 번호 띠의 내용 번호 → 연습할 글. 다른 기기에서 인쇄한 글이면 known: false.
  contentText(values) {
    if (values.content === WorksheetCode.NONE) return { known: true, text: '' };
    if (!values.record) {
      const item = Object.values(practiceContents)[values.content];
      return item ? { known: true, text: item.text, label: item.label } : { known: false, text: '' };
    }
    const item = PrintedSheets.get(values.content);
    return item ? { known: true, text: item.text, label: MySentences.label(item.text, 30) } : { known: false, text: '' };
  },
  contentOptions() {
    return [
      ...Object.values(practiceContents).map((item) => ({ label: item.author === '연습 문장' ? item.label : `${item.label} · ${item.author}`, text: item.text })),
      ...MySentences.list().map((item) => ({ label: `내 문장 · ${MySentences.label(item.text, 30)}`, text: item.text })),
      ...PrintedSheets.list().slice().reverse().filter((item) => !MySentences.find(item.text)).slice(0, 20).map((item) => ({ label: `인쇄한 글 · ${MySentences.label(item.text, 30)}`, text: item.text }))
    ];
  }
};

function buildWorksheetHTML() {
  const type = worksheetType.value;
  const selectedContent = practiceContents[worksheetPromptSelect.value];
  const text = worksheetText.value.trim();
  const source = selectedContent && selectedContent.author !== '연습 문장' && text === selectedContent.text
    ? `${escapeHTML(selectedContent.author)} · 「${escapeHTML(selectedContent.label)}」 · 저작권 보호기간이 끝난 작품(위키문헌)` : '';

  if (type === 'trace') {
    // 칸·묶음 크기는 TRACE_SHEET, 줄 나누기는 traceSheetRows(사진 검사와 같은 함수)를 씁니다.
    const { columns, perPage } = TRACE_SHEET;
    const { rows: filled, ownRows, pageCount } = traceSheetRows(text);
    const contentRef = worksheetContentRef(text);
    return Array.from({ length: pageCount }, (_, pageIndex) => sheetPage({
      kind: 'trace',
      title: '따라 쓰기 연습지',
      page: pageIndex + 1,
      pages: pageCount,
      guide: '연한 글씨를 따라 쓰고, 바로 아래 칸에 혼자 한 번 더 써요. 빈칸은 띄어 쓰는 곳이에요.',
      source,
      code: { kind: 'trace', level: 0, box: 0, page: pageIndex, ...contentRef },
      body: filled.slice(pageIndex * perPage, (pageIndex + 1) * perPage)
        .map((row) => `<div class="trace-pair" style="--cell:12.9mm">${sheetCellRow(row, columns, true)}${sheetCellRow([], columns)}</div>`).join(''),
      foot: ownRows < perPage * pageCount ? '고른 글 뒤에는 다른 연습 문장을 이어 두었어요 · 마침표·쉼표는 칸의 왼쪽 아래에 써요.' : '한 칸에 한 글자 · 마침표·쉼표는 칸의 왼쪽 아래에 써요.'
    })).join('');
  }

  if (type === 'square') {
    const ratio = squareSizeRatios.includes(Number(squareSizeSelect.value)) ? Number(squareSizeSelect.value) : 1;
    const box = practiceTextBox(text, '쓰고 싶은 글을 한 칸에 한 글자씩 써 보세요.');
    const { columns, rowCount, cell } = squareGridSpec(ratio, box.height);
    const level = squareSizeRatios.indexOf(ratio) + 1;
    return sheetPage({
      kind: 'square',
      title: '사각 칸 바른 글씨 공책',
      guide: '한 칸에 글자 하나씩, 점선 십자의 가운데에 맞춰 써요.',
      source,
      code: { kind: 'square', level: level - 1, box: box.height - 14, page: 0, ...worksheetContentRef(text) },
      body: `${box.html}
        <p class="ws-note">${level}단계 칸 · 한 칸 ${cell.toFixed(1)}mm · ${columns}칸 × ${rowCount}줄</p>
        <div class="ws-grid" style="--cell:${cell.toFixed(2)}mm">${Array.from({ length: rowCount }, () => sheetCellRow([], columns)).join('')}</div>`,
      foot: '또박또박 · 한 글자씩 천천히, 읽기 쉽게 써요.'
    });
  }

  if (type === 'weak') {
    const characters = [...new Set(weakLetters.value.match(/[가-힣]/g) || [])];
    if (!characters.length) {
      return sheetPage({ kind: 'weak', title: '나의 어려운 글자 연습지', guide: '검사 결과에서 연습할 글자를 찾으면 여기에 채워져요. 아래 칸에 직접 글자를 적어도 돼요.', body: '<p class="ws-text">연습할 글자가 아직 없어요. ‘쓰기’에서 글씨를 검사하거나 왼쪽 칸에 글자를 적어 주세요.</p>', foot: '또박또박' });
    }
    // 한 글자에 두 줄(17mm 칸 × 9칸): 첫 줄 앞 3칸은 따라 쓰기, 나머지 15칸은 혼자 쓰기. 한 쪽에 6글자.
    const perPage = 6;
    const pageCount = Math.ceil(characters.length / perPage);
    return Array.from({ length: pageCount }, (_, pageIndex) => {
      const pageCharacters = characters.slice(pageIndex * perPage, (pageIndex + 1) * perPage);
      const body = pageCharacters.map((character) => `<div class="weak-unit" style="--cell:17mm">
          <div class="weak-tile"><small>연습 글자</small><b>${escapeHTML(character)}</b></div>
          <div class="weak-cells">${sheetCellRow([character, character, character], 9, true)}${sheetCellRow([], 9)}</div>
        </div>`).join('');
      return sheetPage({
        kind: 'weak',
        title: '나의 어려운 글자 연습지',
        page: pageIndex + 1,
        pages: pageCount,
        guide: '연한 글자 세 번을 따라 쓰고, 나머지 칸에 혼자 써요. 획의 순서와 받침 크기를 살펴봐요.',
        body,
        foot: `이번 쪽 글자: ${pageCharacters.map(escapeHTML).join(' · ')}`
      });
    }).join('');
  }

  if (type === 'diagnostic') {
    const syllable = (initialIndex, vowelIndex, finalIndex = 0) => String.fromCharCode(0xac00 + (initialIndex * 21 + vowelIndex) * 28 + finalIndex);
    const groups = hangulInitials.map((initial, initialIndex) => ({ label: initial, cells: hangulVowels.map((_, vowelIndex) => syllable(initialIndex, vowelIndex)) }));
    const pageGroups = [groups.slice(0, 5), groups.slice(5, 10), groups.slice(10, 15), groups.slice(15)];
    const total = pageGroups.length + 1;
    const unit = (label, cells, rowsCount = 2) => `<div class="diag-unit" style="--cell:17mm">
        <div class="diag-head"><b>${escapeHTML(label)}</b><span>${cells.map(escapeHTML).join(' ')}</span></div>
        ${Array.from({ length: rowsCount }, () => sheetCellRow([], 10)).join('')}
      </div>`;
    const pages = pageGroups.map((list, index) => sheetPage({
      kind: 'diagnostic',
      title: '바른 글씨 기본 진단 연습지',
      page: index + 1,
      pages: total,
      guide: '연한 글자 조합을 보고, 아래 칸에 골라서 크게 써 봐요. 선생님과 함께 어려운 모양을 찾아요.',
      body: list.map((group) => unit(group.label, group.cells)).join(''),
      foot: '한글 기본 초성 19자 × 중성 21자 · 받침 27가지 모양'
    }));
    const finals = Array.from({ length: 27 }, (_, index) => syllable(0, 0, index + 1));
    const sentence = '바른 글씨는 읽는 사람을 기분 좋게 합니다.';
    const pairs = wrapTextToCells(`${sentence} ${practiceFillerText(sentence)}`, 15).slice(0, 6);
    pages.push(sheetPage({
      kind: 'diagnostic',
      title: '바른 글씨 기본 진단 연습지',
      page: total,
      pages: total,
      guide: '받침 글자와 문장을 써 보며 글자 크기와 띄어쓰기를 살펴봐요.',
      body: `${unit('받침', finals)}<p class="diag-title">문장 따라 쓰기</p>${pairs.map((row) => `<div class="trace-pair" style="--cell:12mm">${sheetCellRow(row, 15, true)}${sheetCellRow([], 15)}</div>`).join('')}`,
      foot: '한글 기본 초성 19자 × 중성 21자 · 받침 27가지 모양'
    }));
    return pages.join('');
  }

  // 나만의 글씨 연습지: 연습할 내용 상자 + 13mm 줄 공책(가운데 점선)
  const box = practiceTextBox(text, '내가 쓰고 싶은 글을 자유롭게 써 보세요.');
  const lineCount = Math.floor((SHEET_BODY.height - box.height - 4) / 13);
  return sheetPage({
    kind: 'blank',
    title: '나만의 글씨 연습지',
    guide: '줄 위에 글씨를 알맞은 크기로 써요. 가운데 점선까지 오는 글자 높이를 맞춰 봐요.',
    source,
    body: `${box.html}<div class="ws-lines">${Array.from({ length: lineCount }, () => '<div class="sl"></div>').join('')}</div>`,
    foot: '또박또박 · 한 글자씩 천천히, 읽기 쉽게 써요.'
  });
}

// 미리보기: 인쇄할 A4 쪽을 그대로 줄여서 보여 줍니다(미리보기 = 인쇄).
const worksheetPreviewCaption = document.querySelector('.worksheet-preview-shell .preview-caption');
function fitWorksheetPreview() {
  const stack = worksheetPreview.querySelector('.ws-stack');
  if (!stack) return;
  const width = worksheetPreview.clientWidth;
  if (width <= 0) return;
  // transform으로 줄이고, 줄어든 크기만큼 바깥 상자 높이를 맞춥니다(zoom은 브라우저마다 다르게 계산돼 쓰지 않음).
  const scale = Math.min(1, width / 794);
  stack.style.transform = `scale(${scale})`;
  worksheetPreview.style.height = `${Math.ceil(stack.offsetHeight * scale)}px`;
}
new ResizeObserver(fitWorksheetPreview).observe(worksheetPreview);

function refreshWorksheet() {
  const type = worksheetType.value;
  weakLetterField.classList.toggle('hidden', type !== 'weak');
  squareSizeField.classList.toggle('hidden', type !== 'square');
  if (type === 'weak' && !weakLetters.value && lastAnalysis?.weakCharacters?.length) weakLetters.value = lastAnalysis.weakCharacters.join('、 ');
  worksheetText.disabled = type === 'diagnostic' || type === 'weak' || worksheetPromptSelect.value !== 'custom';
  updateWorksheetSaveButton();
  worksheetPreview.innerHTML = `<div class="ws-stack">${buildWorksheetHTML()}</div>`;
  const pages = worksheetPreview.querySelectorAll('.ws').length;
  if (worksheetPreviewCaption) worksheetPreviewCaption.textContent = `A4 미리보기 · ${pages}장 · 인쇄하면 이대로 나와요`;
  fitWorksheetPreview();
  syncWorksheetTypeCards();
}

document.querySelector('#printWeakWorksheet').addEventListener('click', () => {
  if (!lastAnalysis?.weakCharacters?.length) return showToast('먼저 글씨를 검사해 어려운 글자를 찾아 주세요.');
  worksheetType.value = 'weak';
  weakLetters.value = lastAnalysis.weakCharacters.join('、 ');
  showView('worksheet');
});
// 연습지 종류 카드: 숨겨 둔 select와 값을 맞춥니다(인쇄 코드·점검 스크립트는 select 값을 씁니다).
const worksheetTypeCards = [...document.querySelectorAll('#worksheetTypeCards .type-card')];
function syncWorksheetTypeCards() {
  worksheetTypeCards.forEach((card) => card.setAttribute('aria-checked', String(card.dataset.type === worksheetType.value)));
}
worksheetTypeCards.forEach((card) => card.addEventListener('click', () => {
  worksheetType.value = card.dataset.type;
  if (card.dataset.type === 'weak' && !weakLetters.value && lastAnalysis?.weakCharacters?.length) weakLetters.value = lastAnalysis.weakCharacters.join('、 ');
  refreshWorksheet();
}));
worksheetType.addEventListener('change', refreshWorksheet);
squareSizeSelect.addEventListener('change', refreshWorksheet);
weakLetters.addEventListener('input', refreshWorksheet);
// (2026-12-14) 내 문장을 '연습할 내용' 목록에 넣고, '직접 입력하기'로 돌아오면 전에 쓰던 글을 되살립니다.
// 예전에는 다른 글을 골랐다 돌아오면 직접 쓴 글이 지워졌습니다(2.37).
const WORKSHEET_CUSTOM_KEY = 'ttoBakWorksheetCustom';
function worksheetSelectedText(value = worksheetPromptSelect.value) {
  if (value.startsWith('my:')) return MySentences.get(value.slice(3))?.text || '';
  return practiceContents[value]?.text;
}
function populateWorksheetPromptSelect() {
  const current = worksheetPromptSelect.value;
  worksheetPromptSelect.querySelector('#myWorksheetGroup')?.remove();
  const saved = MySentences.list();
  if (saved.length) {
    const group = document.createElement('optgroup');
    group.id = 'myWorksheetGroup';
    group.label = '내 문장';
    saved.forEach((item) => group.append(new Option(MySentences.label(item.text, 30), `my:${item.id}`)));
    worksheetPromptSelect.insertBefore(group, worksheetPromptSelect.querySelector('option[value="custom"]'));
  }
  worksheetPromptSelect.value = current;
  if (worksheetPromptSelect.value !== current) worksheetPromptSelect.value = 'custom';
}
function updateWorksheetSaveButton() {
  const saveWorksheetTextButton = document.querySelector('#saveWorksheetText');
  const text = worksheetText.value.trim();
  const usesText = !['diagnostic', 'weak'].includes(worksheetType.value);
  const saved = Boolean(text) && Boolean(MySentences.find(text));
  saveWorksheetTextButton.hidden = !usesText || !text || MySentences.isBuiltin(text);
  saveWorksheetTextButton.disabled = saved;
  saveWorksheetTextButton.textContent = saved ? '내 문장에 있어요 ✓' : '내 문장에 저장';
}
worksheetPromptSelect.addEventListener('change', () => {
  const value = worksheetPromptSelect.value;
  worksheetText.value = value === 'custom' ? (localStorage.getItem(WORKSHEET_CUSTOM_KEY) || '') : (worksheetSelectedText(value) || '');
  refreshWorksheet();
});
worksheetText.addEventListener('input', () => {
  if (worksheetText.value !== worksheetSelectedText()) worksheetPromptSelect.value = 'custom';
  if (worksheetPromptSelect.value === 'custom') localStorage.setItem(WORKSHEET_CUSTOM_KEY, worksheetText.value.slice(0, 2000));
  refreshWorksheet();
});
document.querySelector('#saveWorksheetText').addEventListener('click', () => {
  const result = MySentences.add(worksheetText.value);
  showToast(result.message);
  if (result.ok) {
    worksheetPromptSelect.value = `my:${result.item.id}`;
    worksheetText.value = result.item.text;
    refreshWorksheet();
  }
});
window.addEventListener('mysentences-change', () => {
  populateWorksheetPromptSelect();
  updateWorksheetSaveButton();
});
populateWorksheetPromptSelect();
document.querySelector('#printWorksheet').addEventListener('click', () => {
  if (worksheetType.value === 'square' || worksheetType.value === 'trace') PrintedSheets.remember(worksheetText.value.trim());
  printDocument({ kind: 'fixed', fileName: `또박또박-연습지-${new Date().toISOString().slice(0, 10)}.pdf`, build: buildWorksheetHTML });
});

// localStorage에서 읽은 값이므로 우리가 만든 data URL 형식일 때만 이미지로 넣습니다.
function safeReportImage(src, alt) {
  return /^data:image\/(?:png|jpeg);base64,[A-Za-z0-9+/=]+$/.test(src || '') ? `<img class="report-tablet-image" src="${src}" alt="${escapeHTML(alt)}" />` : '';
}

function buildReportHTML() {
  // (2.50) 도전·연습지 검사 기록도 함께 쌓이므로, '최근 글씨 읽기 결과'·평균은 쓰기·칸 연습 기록에서만 봅니다.
  const readingHistory = analysisHistory.filter((item) => !item.mode || item.mode === '태블릿 연습');
  const entry = readingHistory[0] || lastAnalysis;
  const average = readingHistory.length
    ? Math.round(readingHistory.reduce((sum, item) => sum + (Number.isFinite(item.confidence) ? item.confidence : 0), 0) / readingHistory.length)
    : null;
  const weak = [...new Set(analysisHistory.flatMap((item) => item.weakCharacters || []))].slice(0, 10);
  const tabletAll = analysisHistory.filter((item) => item.mode === '태블릿 연습');
  const tabletEntries = tabletAll.slice(0, 5);
  // (2026-12-17, 2.57) 검사 종류별 횟수. 아래 '연습 기록'에는 남아 있는 검사를 모두 적습니다(예전에는 최근 8개만).
  const kindTotals = analysisHistory.reduce((totals, item) => totals.set(checkKindLabel(item), (totals.get(checkKindLabel(item)) || 0) + 1), new Map());
  const kindCounts = [...kindTotals].map(([label, count]) => `${escapeHTML(label)} ${count}회`).join(' · ');
  const shortText = (value) => { const text = String(value || '').replace(/\s+/g, ' ').trim(); return text.length > 60 ? `${text.slice(0, 60)}…` : text; };
  const timestamp = entry ? new Date(entry.createdAt).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' }) : new Date().toLocaleDateString('ko-KR');
  const tabletMarkup = tabletEntries.length
    ? tabletEntries.map((item) => `<article class="report-tablet-entry"><div class="report-tablet-entry-head"><b>${new Date(item.createdAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} · 태블릿 ${item.tabletPage || 1}쪽</b><span>OCR ${item.confidence ?? '—'}${item.confidence == null ? '' : '%'}</span></div><p><b>따라 쓴 글</b> ${escapeHTML(item.targetText || '연습 글 정보 없음')}</p><p><b>읽힌 글</b> ${escapeHTML(item.tabletOcrText || item.text || '글자를 읽지 못했어요.')}</p><div class="report-tablet-metrics"><span>칸 안쪽 획 ${item.tabletBoundaryPercent ?? '—'}%</span><span>목표 칸 채움 ${item.tabletExpectedCellsFilled ? `${item.tabletExpectedCellsFilled}%` : '—'}</span><span>목표 글 일치 ${item.targetMatchPercent ?? '—'}%</span>${item.tabletShape ? `<span>가운데 맞춤 ${item.tabletShape.centered}/${item.tabletShape.total}</span><span>알맞은 크기 ${item.tabletShape.sized}/${item.tabletShape.total}</span>` : ''}</div>${item.tabletShape?.summary ? `<p><b>글자 모양</b> ${escapeHTML(item.tabletShape.summary)}</p>` : ''}${safeReportImage(item.writingImage, '태블릿 연습 필기 이미지')}</article>`).join('')
    : '<p>태블릿 연습을 마치고 OCR 검사를 하면 쓴 글씨와 검사 결과가 여기에 기록됩니다.</p>';
  return `<div class="${document.querySelector('#printStage').innerHTML ? 'print-report' : ''}"><div class="report-cover"><span class="report-overline">TTOBAK TTOBAK · WRITING REPORT</span><h3>나의 글씨 연습 결과</h3><p>작성일 ${timestamp} · 연습 기록 ${analysisHistory.length}회</p></div><div class="report-stats"><div class="report-stat">${Number.isFinite(entry?.score) && Number.isFinite(entry?.targetMatchPercent) ? `<span>최근 점수</span><b>${entry.score}점</b><small class="report-stat-sub">문장 일치 ${entry.targetMatchPercent}% · 읽힘 ${entry.confidence ?? '—'}${entry.confidence == null ? '' : '%'}</small>` : `<span>최근 읽힘 인식률</span><b>${entry?.confidence ?? '—'}${entry?.confidence == null ? '' : '%'}</b>`}</div><div class="report-stat"><span>누적 분석 횟수</span><b>${analysisHistory.length}회</b></div><div class="report-stat"><span>연습이 필요한 글자</span><b>${weak.length}개</b></div></div><section class="report-section"><h4>최근 글씨 읽기 결과${entry?.mode === '태블릿 연습' ? ' · 태블릿' : ''}</h4><p>${escapeHTML(entry?.text || '아직 분석한 글씨가 없어요. 글씨를 분석하면 결과가 여기에 기록됩니다.')}</p>${entry?.mode === '태블릿 연습' ? '' : safeReportImage(entry?.writingImage, '분석한 손글씨 이미지')}</section><section class="report-section"><h4>맞춤법·문장 피드백</h4><p>${escapeHTML(entry?.spelling || '아직 맞춤법 피드백이 없습니다.')}</p></section><section class="report-section"><h4>태블릿 연습 결과 및 필기 이미지</h4>${tabletMarkup}${tabletAll.length > tabletEntries.length ? `<p class="report-note">칸 연습 ${tabletAll.length}회 가운데 최근 ${tabletEntries.length}회를 자세히 보여 줘요. 나머지는 아래 ‘연습 기록’에 있어요.</p>` : ''}</section><section class="report-section"><h4>다시 연습해 볼 글자</h4><p>${weak.length ? weak.map(escapeHTML).join('　') : '분석 결과가 쌓이면 연습할 글자를 모아 보여드려요.'}</p></section><section class="report-section"><h4>연습 기록 · 모두 ${analysisHistory.length}회</h4>${kindCounts ? `<p>${kindCounts}</p>` : ''}<ul class="report-history">${analysisHistory.map((item) => `<li>${new Date(item.createdAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} · ${escapeHTML(checkKindLabel(item))} · ${escapeHTML(shortText(item.mode === '태블릿 연습' ? (item.tabletOcrText || item.text) : item.text) || '인식된 글자 없음')} · ${item.mode === '바른 글씨 도전' || item.mode === '연습지 검사' ? `${Number.isFinite(item.score) ? `점수 ${item.score}점` : '점수 없음'}${item.detail ? ` (${escapeHTML(item.detail)})` : ''}` : Number.isFinite(item.score) && Number.isFinite(item.targetMatchPercent) ? `점수 ${item.score}점 (문장 일치 ${item.targetMatchPercent}% · 읽힘 ${item.confidence ?? '—'}${item.confidence == null ? '' : '%'})` : `인식률 ${item.confidence ?? '측정 불가'}${item.confidence == null ? '' : '%'}`}</li>`).join('') || '<li>아직 기록이 없습니다.</li>'}</ul><p class="report-note">검사 기록은 이 기기에 최근 ${HISTORY_LIMIT}회까지 남아요.</p></section>${typeof window.challengeReportHTML === 'function' ? window.challengeReportHTML() : ''}<p class="report-note">점수는 따라 쓸 문장과 같은 정도(문장 일치)를 중심으로 읽힘을 더한 참고값입니다. 인식률(읽힘)은 OCR이 글씨를 읽은 정도이며, 글씨 모양이나 맞춤법 전체를 평가하는 공인 점수가 아닙니다. 태블릿 칸 안쪽 비율과 목표 글자 일치율, 바른 글씨 도전 점수도 연습을 돕는 참고값입니다.</p></div>`;
}

function refreshReport() {
  document.querySelector('#reportPreview').innerHTML = buildReportHTML();
}
const reportFileName = () => `또박또박-글씨-보고서-${new Date().toISOString().slice(0, 10)}.pdf`;
document.querySelector('#printReport').addEventListener('click', () => {
  printDocument({ kind: 'report', fileName: reportFileName(), build: () => `<div class="print-page print-report">${buildReportHTML()}</div>` });
});
document.querySelector('#saveReportPdf').addEventListener('click', () => {
  makePdfForUser({ kind: 'report', fileName: reportFileName(), html: `<div class="print-report">${buildReportHTML()}</div>`, intro: '보고서를 PDF로 만들었어요.' });
});

// ---------- 인쇄 · PDF로 저장 (2026-12-13) ----------
// 쪽이 정해진 A4(연습지·도전지)는 종이 여백 0에 쪽 안쪽 여백으로, 길게 이어지는 보고서는 종이 여백을 두고 인쇄합니다.
// 여백 0으로 보고서를 찍으면 둘째 쪽부터 글이 종이 끝에 붙어 잘렸습니다.
function setPrintKind(kind) {
  let style = document.querySelector('#printPageStyle');
  if (!style) {
    style = document.createElement('style');
    style.id = 'printPageStyle';
    document.head.append(style);
  }
  const m = PdfExport.REPORT_MARGIN;
  style.textContent = kind === 'report'
    ? `@page { size: A4 portrait; margin: ${m.top}mm ${m.right}mm ${m.bottom}mm ${m.left}mm; }`
    : '@page { size: A4 portrait; margin: 0; }';
  document.querySelector('#printStage').dataset.kind = kind;
}

// 인쇄 화면을 엽니다. 휴대폰 앱 안 브라우저처럼 인쇄 화면이 열리지 않으면 PDF를 만들어 저장·공유 화면을 보여 줍니다.
// (프린터가 없을 때: 안드로이드 Chrome·iPhone Safari의 인쇄 화면에는 'PDF로 저장'이 있습니다.)
async function printDocument({ kind, fileName, build }) {
  const html = build();
  document.querySelector('#printStage').innerHTML = html;
  setPrintKind(kind);
  try { await document.fonts?.ready; } catch { /* 글꼴을 기다리지 못해도 인쇄합니다. */ }
  let opened = false;
  const mark = () => { opened = true; };
  const onVisibility = () => { if (document.hidden) mark(); };
  window.addEventListener('beforeprint', mark);
  window.addEventListener('blur', mark);
  document.addEventListener('visibilitychange', onVisibility);
  try {
    window.print();
  } catch {
    /* 인쇄를 지원하지 않는 브라우저 */
  }
  setTimeout(() => {
    window.removeEventListener('beforeprint', mark);
    window.removeEventListener('blur', mark);
    document.removeEventListener('visibilitychange', onVisibility);
    if (opened) return;
    const pdfHTML = kind === 'report' ? html.replace('class="print-page print-report"', 'class="print-report"') : html;
    makePdfForUser({ kind, fileName, html: pdfHTML, intro: '이 브라우저에서는 인쇄 화면이 열리지 않아 PDF로 만들었어요.' });
  }, 1500);
}

// 인쇄가 끝나면 인쇄용 내용을 비워, 다음 미리보기·인쇄에 이전 용지가 섞이지 않게 합니다.
window.addEventListener('afterprint', () => {
  document.querySelector('#printStage').innerHTML = '';
});

const pdfDialog = document.querySelector('#pdfDialog');
let pdfReady = null;
async function makePdfForUser({ kind, fileName, html, intro }) {
  pdfReady = null;
  const text = document.querySelector('#pdfDialogText');
  const save = document.querySelector('#pdfSaveButton');
  save.disabled = true;
  text.textContent = 'PDF를 만들고 있어요…';
  if (!pdfDialog.open) pdfDialog.showModal();
  try {
    const blob = await PdfExport.make({ kind, html, onProgress: (message) => { text.textContent = message; } });
    pdfReady = { blob, fileName };
    text.textContent = `${intro} 아래 버튼으로 저장하거나 다른 앱(파일·드라이브·프린터)으로 보낼 수 있어요. (${Math.max(1, Math.round(blob.size / 1024))}KB)`;
    save.disabled = false;
  } catch (error) {
    text.textContent = `${error.message || 'PDF를 만들지 못했어요.'} 주소를 Chrome이나 Safari에서 열면 인쇄 화면에서 PDF로 저장할 수 있어요.`;
  }
}
// 버튼을 누른 순간(사용자 동작)에 공유·저장해야 휴대폰 브라우저가 막지 않습니다.
document.querySelector('#pdfSaveButton').addEventListener('click', async () => {
  if (!pdfReady) return;
  const file = new File([pdfReady.blob], pdfReady.fileName, { type: 'application/pdf' });
  const touchDevice = window.matchMedia('(pointer: coarse)').matches;
  if (touchDevice && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title: pdfReady.fileName });
      return;
    } catch (error) {
      if (error?.name === 'AbortError') return;
    }
  }
  const link = document.createElement('a');
  link.href = URL.createObjectURL(pdfReady.blob);
  link.download = pdfReady.fileName;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 4000);
  showToast('PDF를 저장했어요. 다운로드 폴더를 확인해 주세요.');
});
document.querySelector('#pdfDialogClose').addEventListener('click', () => pdfDialog.close());

document.querySelectorAll('[data-close-dialog]').forEach((button) => {
  button.addEventListener('click', () => document.querySelector(`#${button.dataset.closeDialog}`).close());
});

const sampleSentences = {
  '01': '봄이 오면 꽃이 핍니다. 따뜻한 햇살 아래 새싹이 자라고 알록달록 꽃이 피었습니다. 친구와 천천히 산책하며 봄바람을 느꼈습니다.',
  '02': '아침에 책가방을 메고 학교에 갑니다. 길가에는 작은 꽃이 피어 있고 참새들이 나무 위에서 노래합니다. 친구를 만나 반갑게 인사하고 함께 교실로 걸어갑니다. 오늘은 새로운 것을 많이 배우고 싶습니다.',
  '03': '우리 반에는 서로 다른 생각을 가진 친구들이 있습니다. 우리는 이야기를 나누고 함께 힘을 모아 문제를 해결합니다. 내가 먼저 친절하게 말하면 친구의 마음도 환해집니다. 오늘도 서로 도우며 즐겁게 지내겠습니다.',
  '04': '주말 아침 가족과 가까운 숲길을 걸었습니다. 나뭇잎 사이로 햇빛이 반짝이고 시원한 바람이 불었습니다. 길에서 만난 이웃에게 반갑게 인사했습니다. 집에 돌아와서 재미있었던 일을 그림과 글로 기록했습니다. 다음 주말에도 다시 산책하고 싶습니다.',
  '05': '도서관에 가면 여러 가지 책을 만날 수 있습니다. 나는 모험 이야기를 읽으며 새로운 세상을 상상합니다. 책 속 주인공은 어려운 일도 용기 있게 이겨냅니다. 읽고 난 뒤에는 기억에 남는 장면을 공책에 적습니다. 내일은 친구에게 이 책을 소개하고 싶습니다.'
};
const sampleFiles = Object.fromEntries(Object.keys(sampleSentences).map((id) => [id, `handwriting-multiline-${id}.png`]));
document.querySelectorAll('.sample-card').forEach((button) => {
  button.addEventListener('click', async () => {
    const id = button.dataset.sample;
    try {
      const response = await fetch(`/ai-images/${sampleFiles[id]}`);
      if (!response.ok) throw new Error('샘플을 불러오지 못했어요.');
      const blob = await response.blob();
      document.querySelector('#settingsDialog').close();
      showView('write');
      loadImage(new File([blob], sampleFiles[id], { type: 'image/png' }));
      document.querySelector('#practicePrompt').textContent = sampleSentences[id];
      syncPromptSelect();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      showToast('테스트용 손글씨 샘플을 불러왔어요.');
    } catch (error) {
      showToast(error.message);
    }
  });
});

function comparisonText(value) {
  return [...String(value || '').normalize('NFC')].filter((character) => /[가-힣]/.test(character)).join('');
}

function characterErrorRate(expected, actual) {
  const reference = comparisonText(expected);
  const prediction = comparisonText(actual);
  if (!reference.length) return null;
  const previous = new Uint16Array(prediction.length + 1);
  const current = new Uint16Array(prediction.length + 1);
  for (let column = 0; column <= prediction.length; column += 1) previous[column] = column;
  for (let row = 1; row <= reference.length; row += 1) {
    current[0] = row;
    for (let column = 1; column <= prediction.length; column += 1) {
      current[column] = Math.min(
        previous[column] + 1,
        current[column - 1] + 1,
        previous[column - 1] + (reference[row - 1] === prediction[column - 1] ? 0 : 1)
      );
    }
    previous.set(current);
  }
  return previous[prediction.length] / reference.length;
}

const benchmarkSamples = [
  ...Object.entries(sampleSentences).map(([id, target]) => ({ id, target }))
];

async function sampleImageData(id) {
  const response = await fetch(`/ai-images/${sampleFiles[id]}`);
  if (!response.ok) throw new Error(`테스트 이미지 ${id}번을 불러오지 못했어요.`);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('테스트 이미지를 읽지 못했어요.'));
    reader.readAsDataURL(blob);
  });
}

const benchmarkButton = document.querySelector('#compareModels');
const benchmarkResults = document.querySelector('#benchmarkResults');
benchmarkButton.addEventListener('click', async () => {
  benchmarkButton.disabled = true;
  benchmarkButton.textContent = '비교 중…';
  benchmarkResults.classList.remove('hidden');
  benchmarkResults.innerHTML = '<p class="benchmark-progress">OCR 모델을 준비하고 있어요. 첫 실행에는 모델 다운로드 시간이 걸릴 수 있습니다.</p><div class="benchmark-progress-track"><span></span></div>';
  const progressBar = benchmarkResults.querySelector('.benchmark-progress-track span');
  const rows = [];
  try {
    const paddle = await getPaddleOcr((message) => {
      const label = benchmarkResults.querySelector('.benchmark-progress');
      if (label) label.textContent = message;
    });
    const tesseract = await getTesseractWorker();
    for (const [index, sample] of benchmarkSamples.entries()) {
      const source = await sampleImageData(sample.id);
      const prepared = await prepareOcrImage(source, { contrast: 1 });
      const [paddleResult] = await paddle.predict(prepared);
      const paddleText = (paddleResult?.items || []).map((item) => keepKoreanOcrText(item.text)).filter(Boolean).join(' ');
      const { data: tesseractResult } = await tesseract.recognize(prepared, { rotateAuto: true });
      const tesseractText = keepKoreanOcrText(tesseractResult.text);
      rows.push({
        id: sample.id,
        target: sample.target,
        paddleText,
        tesseractText,
        paddleCer: characterErrorRate(sample.target, paddleText),
        tesseractCer: characterErrorRate(sample.target, tesseractText)
      });
      progressBar.style.width = `${((index + 1) / benchmarkSamples.length) * 100}%`;
      benchmarkResults.querySelector('.benchmark-progress').textContent = `${index + 1} / ${benchmarkSamples.length}장 비교 완료`;
    }
    const average = (key) => rows.reduce((sum, row) => sum + (row[key] ?? 1), 0) / rows.length;
    const paddleAverage = average('paddleCer');
    const tesseractAverage = average('tesseractCer');
    const winner = paddleAverage === tesseractAverage ? '두 모델의 평균 결과가 같아요.' : paddleAverage < tesseractAverage
      ? `PaddleOCR가 이 샘플에서 글자 오류를 ${(tesseractAverage - paddleAverage) * 100 | 0}%p 줄였어요.`
      : `기기 OCR이 이 샘플에서 글자 오류를 ${(paddleAverage - tesseractAverage) * 100 | 0}%p 줄였어요.`;
    benchmarkResults.innerHTML = `<table class="benchmark-table"><thead><tr><th>정답 문장</th><th>PaddleOCR 한국어</th><th>기기 OCR</th></tr></thead><tbody>${rows.map((row) => `<tr><td>${escapeHTML(row.target)}</td><td><span class="benchmark-value">${escapeHTML(row.paddleText || '인식하지 못함')}</span><span class="benchmark-wer">글자 오류 ${row.paddleCer === null ? '—' : `${Math.round(row.paddleCer * 100)}%`}</span></td><td><span class="benchmark-value">${escapeHTML(row.tesseractText || '인식하지 못함')}</span><span class="benchmark-wer">글자 오류 ${row.tesseractCer === null ? '—' : `${Math.round(row.tesseractCer * 100)}%`}</span></td></tr>`).join('')}</tbody></table><div class="benchmark-summary"><span>PaddleOCR 평균 글자 오류 ${Math.round(paddleAverage * 100)}%</span><span>기기 OCR 평균 글자 오류 ${Math.round(tesseractAverage * 100)}%</span></div><p class="benchmark-note">${winner} 이 비교는 인공 제작 샘플 5장에 대한 시험이며, 실제 학생 글씨의 정확도를 보장하지 않아요. 글자 오류율은 공백을 제외한 한글 문자를 정답과 비교한 값입니다.</p>`;
  } catch (error) {
    benchmarkResults.innerHTML = `<p class="benchmark-error">비교를 완료하지 못했어요: ${escapeHTML(error.message || '모델을 불러오지 못했습니다.')}</p><p class="benchmark-note">브라우저가 WebAssembly 메모리나 모델 다운로드를 지원하지 않는 경우가 있어요. 기기 OCR 또는 Solar API 제공자를 선택해 계속 분석할 수 있습니다.</p>`;
  } finally {
    benchmarkButton.disabled = false;
    benchmarkButton.textContent = '다시 비교';
  }
});

// ---------- 화면(탭) 전환: 쓰기 · 도전 · 연습지 · 기록 ----------
// ---------- (2026-12-15, 2.49) 결과 화면 ----------
// 쓰기(판·사진)·칸 연습·도전(화면·도전지)·연습지 검사의 결과를 모두 '결과' 화면 한 곳에서 봅니다.
// 결과 칸(#resultCard · #challengeResult · #worksheetCheckResult)은 그대로 이 화면으로 옮겼고, 어느 칸을 보일지와
// 왼쪽 '검사한 글씨' 그림, 머리글, '다시 하기' 단추만 여기서 정합니다. 검사를 시작하면 곧바로 이 화면으로 옵니다.
const RESULT_BACK = {
  write: { label: '다시 쓰기', go: () => showView('write', { scroll: true }) },
  tablet: { label: '칸 연습 이어 쓰기', go: () => { showView('write'); document.querySelector('#tabletPracticeOpen').click(); } },
  challenge: { label: '도전 화면으로', go: () => showView('challenge', { scroll: true }) },
  worksheet: { label: '연습지 화면으로', go: () => { showView('worksheet'); document.querySelector('.worksheet-check')?.scrollIntoView({ block: 'start' }); } }
};
const resultState = { kind: null, from: null, image: '' };
function prepareResult(kind, { from = kind, image = '', label = '', figureTitle = '검사한 글씨' } = {}) {
  resultState.kind = kind;
  resultState.from = from;
  resultState.image = image;
  document.querySelector('#resultNone').hidden = true;
  document.querySelector('#resultLayout').hidden = false;
  document.querySelectorAll('[data-result-panel]').forEach((panel) => { panel.hidden = panel.dataset.resultPanel !== kind; });
  document.querySelector('#resultViewKind').textContent = label || '검사 결과';
  document.querySelector('#resultViewSub').textContent = `${new Date().toLocaleString('ko-KR', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' })}에 검사했어요.`;
  const back = RESULT_BACK[from] || RESULT_BACK.write;
  document.querySelector('#resultBackLabel').textContent = back.label;
  document.querySelector('#resultBack').hidden = false;
  setResultFigure(image, figureTitle, '', '');
  if (currentView !== 'result') document.querySelector('#resultDot').hidden = false;
}
function showResult(kind, options = {}) {
  prepareResult(kind, options);
  if (location.hash !== '#result') history.pushState(null, '', '#result');
  showView('result', { scroll: true });
}
function setResultFigure(image, title, note, legendHTML) {
  const figure = document.querySelector('#resultFigure');
  figure.hidden = !image;
  if (!image) return;
  document.querySelector('#resultFigureImage').src = image;
  document.querySelector('#resultFigureTitle').textContent = title;
  document.querySelector('#resultFigureNote').textContent = note;
  document.querySelector('#resultFigureLegend').innerHTML = legendHTML; // 앱이 만든 범례(채점 그림 아래 글)만 옮깁니다.
}
document.querySelector('#resultBack').addEventListener('click', () => (RESULT_BACK[resultState.from] || RESULT_BACK.write).go());
// 도전·연습지 결과는 각 파일이 그 칸 안에 그립니다. 채점한 그림이 생기면 왼쪽 큰 그림으로 옮깁니다(칸 안의 작은 그림은 CSS로 숨김).
[['challenge', '#challengeResult', '채점한 칸'], ['worksheet', '#worksheetCheckResult', '검사한 칸']].forEach(([kind, selector, title]) => {
  const box = document.querySelector(selector);
  new MutationObserver(() => {
    if (resultState.kind !== kind) return;
    const marked = box.querySelector('.result-images img');
    if (marked) setResultFigure(marked.getAttribute('src'), title, '', box.querySelector('.result-images figcaption')?.innerHTML || '');
    else setResultFigure(resultState.image, kind === 'challenge' ? '올린 도전지' : '올린 사진', '', '');
  }).observe(box, { childList: true, subtree: true });
});
window.showResult = showResult;

// (2026-12-15, 2.50) 도전·연습지 검사도 '기록'에 남깁니다. 쓰기·칸 연습은 원래대로 setResult·saveTabletReportRecord가 남깁니다.
function recordCheck({ mode, text = '', score = null, detail = '', target = '', image = '', weakCharacters = [] }) {
  const entry = { mode, text, score, detail, target, weakCharacters, createdAt: new Date().toISOString(), writingImage: '' };
  analysisHistory = [entry, ...analysisHistory].slice(0, HISTORY_LIMIT);
  persistHistory();
  if (image) makeThumbnail(image, 420).then((thumbnail) => { if (thumbnail) { entry.writingImage = thumbnail; persistHistory(); } });
}
window.recordCheck = recordCheck;
const CHECK_KIND_LABELS = { '태블릿 연습': '칸 연습', '연습지 검사': '연습지 검사', '바른 글씨 도전': '바른 글씨 도전' };
function checkKindLabel(item) {
  return CHECK_KIND_LABELS[item.mode] || (item.source === 'photo' ? '쓰기 · 사진' : '쓰기');
}
function refreshCheckHistory() {
  const list = document.querySelector('#checkHistoryList');
  document.querySelector('#checkHistoryCount').textContent = analysisHistory.length ? `최근 ${analysisHistory.length}개` : '';
  list.innerHTML = analysisHistory.length ? analysisHistory.map((item) => {
    const score = Number.isFinite(item.score) ? `${item.score}점` : Number.isFinite(item.confidence) ? `읽힘 ${item.confidence}%` : '';
    const text = item.mode === '태블릿 연습' ? (item.tabletOcrText || item.text) : item.text;
    return `<li><span class="check-history-thumb">${safeReportImage(item.writingImage, '검사한 글씨') || ''}</span><span class="check-history-body"><span class="check-history-meta"><b class="tag">${escapeHTML(checkKindLabel(item))}</b> ${escapeHTML(new Date(item.createdAt).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</span><span class="check-history-text">${escapeHTML(String(text || '읽힌 글 없음').replace(/\s+/g, ' ').slice(0, 80))}</span>${item.detail ? `<small class="muted">${escapeHTML(item.detail)}</small>` : ''}</span><strong class="check-history-score">${escapeHTML(score)}</strong></li>`;
  }).join('') : '<li class="check-history-empty muted">아직 검사한 기록이 없어요. 검사하면 여기에 쌓여요.</li>';
}

const VIEW_TITLES = { write: '쓰고 검사받기', challenge: '바른 글씨 도전', worksheet: '연습지 만들기', result: '검사 결과', records: '내 기록' };
let currentView = 'write';
function showView(name, { scroll = false } = {}) {
  const view = Object.hasOwn(VIEW_TITLES, name) ? name : 'write';
  currentView = view;
  document.querySelectorAll('.view').forEach((panel) => { panel.hidden = panel.dataset.view !== view; });
  document.querySelectorAll('.main-nav [data-nav]').forEach((link) => {
    if (link.dataset.nav === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (location.hash !== `#${view}`) history.replaceState(null, '', `#${view}`);
  document.title = `또박또박 — ${VIEW_TITLES[view]}`;
  if (view === 'write') requestAnimationFrame(() => resizeCanvas(true));
  if (view === 'worksheet') refreshWorksheet();
  if (view === 'result') document.querySelector('#resultDot').hidden = true;
  if (view === 'records') {
    refreshCheckHistory();
    refreshReport();
    window.renderChallengeBadges?.();
  }
  if (view === 'challenge') window.onChallengeViewShown?.();
  if (scroll) window.scrollTo({ top: 0 });
}
document.querySelectorAll('[data-nav]').forEach((link) => link.addEventListener('click', (event) => {
  event.preventDefault();
  const view = link.dataset.nav;
  // 뒤로 가기 버튼으로 앞 화면에 돌아갈 수 있게 기록을 남깁니다.
  if (location.hash !== `#${view}`) history.pushState(null, '', `#${view}`);
  showView(view, { scroll: true });
}));
window.addEventListener('popstate', () => showView(location.hash.slice(1)));

// ---------- 설정 ----------
const settingsDialog = document.querySelector('#settingsDialog');
function openSettings() {
  updatePenUI();
  settingsDialog.showModal();
}
document.querySelector('#openSettings').addEventListener('click', openSettings);

// ---------- AI에게 물어보기(선택 기능, 2026-12-13) ----------
// 검사 결과로 질문을 만들어 복사하고, 사용자가 자기 구독 계정으로 로그인한 ChatGPT·Claude·Gemini를 새 창으로 엽니다.
// 이 앱은 계정·비밀번호·쿠키를 받지 않고, 질문을 어디에도 보내지 않습니다(복사·붙여 넣기는 사용자가 직접).
// 주소에 질문을 실어 보내는 방식(chatgpt.com/?q=)은 공식 기능이 아니고 바로 보내져 사진을 붙일 틈이 없어 쓰지 않습니다.
const ASK_AI_SITES = { chatgpt: 'https://chatgpt.com/', claude: 'https://claude.ai/new', gemini: 'https://gemini.google.com/app' };
const askAiDialog = document.querySelector('#askAiDialog');
const askAiToggle = document.querySelector('#askAiToggle');
askAiToggle.checked = localStorage.getItem('ttoBakAskAi') === 'on';
const syncAskAiBox = () => document.querySelector('#askAiBox').classList.toggle('hidden', !askAiToggle.checked);
syncAskAiBox();
askAiToggle.addEventListener('change', () => {
  localStorage.setItem('ttoBakAskAi', askAiToggle.checked ? 'on' : 'off');
  syncAskAiBox();
  showToast(askAiToggle.checked ? '검사 결과에 ‘AI에게 더 물어보기’가 보여요.' : '‘AI에게 더 물어보기’를 숨겼어요.');
});

function buildAskAiQuestion() {
  const a = lastAnalysis;
  if (!a) return '';
  const tablet = a.mode === '태블릿 연습';
  const target = String((tablet ? a.targetText : a.target) || '').replace(/\s+/g, ' ').trim();
  const read = String((tablet ? a.tabletOcrText || a.text : a.text) || '').replace(/\s+/g, ' ').trim();
  const lines = [
    '초등학생의 한글 손글씨 연습을 돕고 있어요. 아래 검사 결과를 보고 학생에게 줄 피드백을 써 주세요.',
    '',
    `- 따라 쓴 문장: ${target || '(정하지 않음)'}`,
    `- 글씨 읽기(OCR) 결과: ${read || '(읽지 못함)'}`
  ];
  if (Number.isFinite(a.targetMatchPercent)) lines.push(`- 따라 쓸 ${a.practiceCharacter ? '글자' : '문장'}과 일치: ${a.targetMatchPercent}%${a.targetMatchPercent < 50 ? ' (다른 글을 썼거나 OCR이 잘못 읽었을 수 있음)' : ''}`);
  if (Number.isFinite(a.confidence)) lines.push(`- 읽힘 정도: ${a.confidence}% (OCR 참고값이며 공인 점수가 아님)`);
  if (a.weakCharacters?.length) lines.push(`- 다시 써 볼 글자 후보: ${a.weakCharacters.join(', ')}`);
  if (a.spelling) lines.push(`- 맞춤법·띄어쓰기 규칙 점검: ${String(a.spelling).replace(/^\s*규칙 점검\s*[:·]\s*/, '').replace(/\s+/g, ' ').trim()}`);
  if (tablet) {
    if (a.tabletBoundaryPercent != null) lines.push(`- 칸 안쪽에 쓴 획: ${a.tabletBoundaryPercent}%`);
    if (a.tabletShape?.summary) lines.push(`- 칸 속 글자 모양 관찰: ${a.tabletShape.summary}`);
  }
  lines.push(
    '',
    '부탁해요.',
    '1. 잘한 점 한 가지',
    '2. 고치면 좋을 점 두 가지 (어느 글자를 어떻게 쓰면 좋은지)',
    '3. 집에서 해 볼 짧은 연습 방법 한 가지',
    '초등학생이 이해할 쉬운 말로, 다정하게 6줄 안으로 써 주세요.',
    '글씨 사진을 함께 붙여 넣었다면 사진 속 획의 모양·크기·간격도 보고 판단해 주세요. OCR 결과는 틀릴 수 있어요.'
  );
  return lines.join('\n');
}

// 예전 복사 방식(execCommand). 바로(동기로) 끝나서 새 창을 열기 전에 쓸 수 있습니다.
// 모달 대화상자가 열려 있으면 바깥 요소는 선택이 안 되므로 holder(대화상자) 안에 잠깐 넣습니다.
function legacyCopyText(text, holder = document.body) {
  const field = document.createElement('textarea');
  field.value = text;
  field.setAttribute('readonly', '');
  field.style.cssText = 'position:fixed;top:0;left:0;opacity:0;font-size:16px';
  holder.append(field);
  field.select();
  field.setSelectionRange(0, text.length); // iPhone Safari
  let copied = false;
  try { copied = document.execCommand('copy'); } catch { copied = false; }
  field.remove();
  return copied;
}

// 클립보드 API가 없거나 막힌 곳(http 주소, 일부 앱 안 브라우저)에서는 예전 방식으로 복사합니다.
async function copyTextToClipboard(text, holder = document.body) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return legacyCopyText(text, holder);
  }
}

async function imageToPngBlob(dataURL) {
  const image = await imageFromDataURL(dataURL);
  const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
  const output = document.createElement('canvas');
  output.width = Math.max(1, Math.round(image.naturalWidth * scale));
  output.height = Math.max(1, Math.round(image.naturalHeight * scale));
  const ctx = output.getContext('2d');
  ctx.fillStyle = '#fffefa';
  ctx.fillRect(0, 0, output.width, output.height);
  ctx.drawImage(image, 0, 0, output.width, output.height);
  return new Promise((resolve, reject) => output.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('png'))), 'image/png'));
}

document.querySelector('#askAiOpen').addEventListener('click', () => {
  const question = buildAskAiQuestion();
  if (!question) return showToast('먼저 글씨를 검사해 주세요.');
  document.querySelector('#askAiText').value = question;
  document.querySelector('#askAiCopyImage').disabled = !askAiImage;
  askAiDialog.showModal();
});
document.querySelector('#askAiClose').addEventListener('click', () => askAiDialog.close());
document.querySelector('#askAiCopy').addEventListener('click', async () => {
  const copied = await copyTextToClipboard(document.querySelector('#askAiText').value, askAiDialog);
  showToast(copied ? '질문을 복사했어요. AI 창에 붙여 넣으세요.' : '복사하지 못했어요. 질문 글을 길게 눌러 직접 복사해 주세요.');
});
document.querySelector('#askAiCopyImage').addEventListener('click', async () => {
  if (!askAiImage) return;
  const blob = imageToPngBlob(askAiImage);
  try {
    // ClipboardItem은 누른 그 순간에 만들어야 Safari가 막지 않습니다(그림은 Promise로 넘김).
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
    showToast('글씨 사진을 복사했어요. AI 창에 붙여 넣으세요.');
  } catch {
    // 그림 복사를 못 하는 브라우저: 파일로 저장해 AI 창에서 올리게 합니다.
    try {
      const link = document.createElement('a');
      link.href = URL.createObjectURL(await blob);
      link.download = `또박또박-글씨-${new Date().toISOString().slice(0, 10)}.png`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 4000);
      showToast('이 브라우저는 사진 복사가 안 돼서 파일로 저장했어요. AI 창에서 사진 올리기로 넣어 주세요.');
    } catch {
      showToast('사진을 복사하지 못했어요.');
    }
  }
});
document.querySelectorAll('[data-ask-ai]').forEach((button) => button.addEventListener('click', () => {
  const site = ASK_AI_SITES[button.dataset.askAi];
  if (!site) return;
  // 새 창이 열리면 이 화면이 초점을 잃어 비동기 복사가 실패할 수 있고, iPhone은 기다린 뒤 여는 창을 막습니다.
  // 그래서 바로 끝나는 예전 방식으로 먼저 복사하고, 그다음 곧바로 창을 엽니다.
  const text = document.querySelector('#askAiText').value;
  const copying = legacyCopyText(text, askAiDialog) ? Promise.resolve(true) : navigator.clipboard.writeText(text).then(() => true, () => false);
  window.open(site, '_blank', 'noopener');
  const name = button.textContent.replace(' 열기', '');
  copying.then((copied) => showToast(copied ? `질문을 복사했어요. ${name}에 로그인한 뒤 붙여 넣으세요.` : `${name}을(를) 열었어요. 질문은 ‘질문 복사’로 복사해 붙여 넣어 주세요.`));
}));

// ---------- 학생 폰으로 열기: 이 앱 주소를 QR 코드로 보여 줍니다 (2026-12-13) ----------
// 이 컴퓨터에서만 열리는 주소(localhost 등)는 학생 폰에서 열 수 없어, 그때는 배포 주소로 QR을 만듭니다.
const PUBLIC_APP_URL = 'https://ttobak-ttobak.janhan97.workers.dev/';
const qrDialog = document.querySelector('#qrDialog');
function isLocalOnlyAddress() {
  const host = location.hostname;
  return location.protocol === 'file:' || host === 'localhost' || host.endsWith('.localhost') || host === '::1' || host === '[::1]' || host.startsWith('127.') || host === '0.0.0.0';
}
function studentUrl() {
  const base = isLocalOnlyAddress() ? PUBLIC_APP_URL : `${location.origin}/`;
  return base + document.querySelector('#qrTarget').value;
}
function renderQr() {
  const url = studentUrl();
  try {
    document.querySelector('#qrImage').innerHTML = QrCode.svg(url, { label: `${url} 로 가는 QR 코드` });
  } catch (error) {
    document.querySelector('#qrImage').textContent = error.message;
  }
  document.querySelector('#qrUrl').textContent = url.replace(/^https:\/\//, '');
  document.querySelector('#qrNote').textContent = isLocalOnlyAddress()
    ? '지금 주소(이 컴퓨터 전용)는 학생 폰에서 열리지 않아 배포 주소로 QR을 만들었어요. 휴대폰 카메라로 비추면 바로 열려요.'
    : '휴대폰 카메라로 QR을 비추면 바로 열려요. 설치나 로그인은 필요 없어요.';
}
function setQrBig(big) {
  qrDialog.classList.toggle('qr-big', big);
  document.querySelector('#qrBig').textContent = big ? '작게 보기' : '크게 보기';
}
document.querySelector('#openQr').addEventListener('click', () => {
  setQrBig(false);
  renderQr();
  qrDialog.showModal();
});
document.querySelector('#qrTarget').addEventListener('change', renderQr);
document.querySelector('#qrDialogClose').addEventListener('click', () => qrDialog.close());
document.querySelector('#qrBig').addEventListener('click', () => setQrBig(!qrDialog.classList.contains('qr-big')));
document.querySelector('#qrCopy').addEventListener('click', async () => {
  const url = studentUrl();
  const copied = await copyTextToClipboard(url, qrDialog);
  showToast(copied ? '주소를 복사했어요. 메신저나 칠판에 붙여 넣으세요.' : `복사하지 못했어요. 주소: ${url}`);
});
document.querySelector('#penModeBadge').addEventListener('click', openSettings);
document.querySelector('#penModeSelect').addEventListener('change', (event) => {
  penSettings.mode = event.target.value;
  localStorage.setItem('ttoBakPenMode', penSettings.mode);
  penOnly = penSettings.mode === 'on' || (penSettings.mode === 'auto' && localStorage.getItem('ttoBakPenSeen') === '1');
  updatePenUI();
  showToast(penOnly ? '펜 전용 모드를 켰어요. 손가락·손바닥 터치로는 써지지 않아요.' : penSettings.mode === 'auto' ? '펜이 닿으면 펜 전용 모드가 자동으로 켜져요.' : '펜 전용 모드를 껐어요. 손가락으로도 쓸 수 있어요.');
});
document.querySelector('#palmGuardToggle').checked = InkGuard.enabled;
document.querySelector('#palmGuardToggle').addEventListener('change', (event) => {
  InkGuard.setEnabled(event.target.checked);
  showToast(event.target.checked ? '손바닥 거르기를 켰어요. 손을 대고 써도 손가락·펜 글씨만 써져요.' : '손바닥 거르기를 껐어요. 먼저 닿은 터치 하나만 글씨로 써요.');
});
document.querySelector('#penPressureToggle').addEventListener('change', (event) => {
  penSettings.pressure = event.target.checked;
  localStorage.setItem('ttoBakPenPressure', penSettings.pressure ? 'on' : 'off');
});
// 바깥(어두운 배경)을 누르면 설정·카메라 창을 닫습니다.
[settingsDialog, cameraDialog].forEach((dialog) => dialog.addEventListener('click', (event) => {
  if (event.target === dialog) dialog.close();
}));
updatePenUI();

// ---------- 따라 쓸 문장 바꾸기 ----------
const promptSelect = document.querySelector('#promptSelect');
const promptElement = document.querySelector('#practicePrompt');
const promptChoices = [
  ...Object.values(practiceContents).filter((item) => item.author === '연습 문장').map((item) => item.text),
  ...extraPromptSentences
];
// 따라 쓸 문장은 한 줄로 보여 주므로 내 문장의 줄바꿈은 빈칸으로 바꿉니다.
const promptTextOf = (text) => String(text || '').replace(/\s*\n\s*/g, ' ').trim();
const PROMPT_MAX_LENGTH = 80;
function populatePromptSelect() {
  promptSelect.replaceChildren(new Option('문장 바꾸기', ''));
  promptChoices.forEach((text) => promptSelect.append(new Option(text, text)));
  const saved = MySentences.list();
  if (saved.length) {
    const group = document.createElement('optgroup');
    group.label = '내 문장';
    saved.forEach((item) => group.append(new Option(MySentences.label(item.text, 30), `my:${item.id}`)));
    promptSelect.append(group);
  }
  promptSelect.append(new Option('직접 쓰기…', 'custom'));
}
function syncPromptSelect() {
  const current = promptElement.textContent.trim();
  const saved = MySentences.find(current);
  promptSelect.value = practicingCharacter ? '' : promptChoices.includes(current) ? current : saved ? `my:${saved.id}` : '';
  updatePromptSaveButton();
}
// (2026-12-14) 따라 쓸 문장 옆 '내 문장에 저장' 단추. 기본 문장·한 글자 연습일 때는 숨기고, 저장된 문장이면 눌린 모양(다시 누르면 빼기)입니다.
const promptSaveButton = document.querySelector('#savePromptButton');
function updatePromptSaveButton() {
  const current = promptElement.textContent.trim();
  const editing = promptElement.contentEditable === 'true';
  promptSaveButton.hidden = editing || practicingCharacter || !current || MySentences.isBuiltin(current);
  const saved = Boolean(MySentences.find(current));
  promptSaveButton.setAttribute('aria-pressed', String(saved));
  promptSaveButton.setAttribute('aria-label', saved ? '내 문장에서 빼기' : '내 문장에 저장');
  promptSaveButton.title = saved ? '내 문장에 저장되어 있어요 · 누르면 빼요' : '내 문장에 저장';
}
promptSaveButton.addEventListener('click', () => {
  const current = promptElement.textContent.trim();
  const saved = MySentences.find(current);
  if (saved) {
    MySentences.remove(saved.id);
    showToast('내 문장에서 뺐어요.');
    return;
  }
  showToast(MySentences.add(current).message);
});
window.addEventListener('mysentences-change', () => {
  populatePromptSelect();
  syncPromptSelect();
});

// 설정 › 내 문장: 새로 저장하고, 안 쓰는 문장을 지웁니다. 글은 textContent로만 넣습니다(사용자 입력이라 HTML로 넣지 않음).
function renderMySentenceSettings() {
  const list = document.querySelector('#mySentenceList');
  const saved = MySentences.list();
  document.querySelector('#mySentencesCount').textContent = `${saved.length}/${MY_SENTENCES_MAX}`;
  if (!saved.length) {
    const empty = document.createElement('li');
    empty.className = 'empty';
    empty.textContent = '아직 저장한 문장이 없어요.';
    list.replaceChildren(empty);
    return;
  }
  list.replaceChildren(...saved.map((item) => {
    const row = document.createElement('li');
    const text = document.createElement('span');
    text.textContent = item.text;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.className = 'link-button';
    remove.dataset.id = item.id;
    remove.textContent = '지우기';
    remove.setAttribute('aria-label', `${MySentences.label(item.text, 20)} 지우기`);
    row.append(text, remove);
    return row;
  }));
}
document.querySelector('#mySentenceAdd').addEventListener('click', () => {
  const input = document.querySelector('#mySentenceInput');
  const result = MySentences.add(input.value);
  showToast(result.message);
  if (result.ok) input.value = '';
});
document.querySelector('#mySentenceList').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-id]');
  if (!button) return;
  const item = MySentences.get(button.dataset.id);
  if (!item || !window.confirm(`이 문장을 내 문장에서 지울까요?\n\n${MySentences.label(item.text, 60)}`)) return;
  MySentences.remove(item.id);
  showToast('내 문장에서 지웠어요.');
});
window.addEventListener('mysentences-change', renderMySentenceSettings);
renderMySentenceSettings();
function setPracticePrompt(text) {
  promptElement.textContent = text;
  practicingCharacter = false;
  document.querySelector('#practiceGuideOverlay').classList.add('hidden');
  syncPromptSelect();
}
function finishPromptEditing() {
  if (promptElement.contentEditable !== 'true') return;
  promptElement.contentEditable = 'false';
  const typed = promptElement.textContent.replace(/\s+/g, ' ').trim();
  const text = typed.slice(0, PROMPT_MAX_LENGTH);
  setPracticePrompt(text || promptElement.dataset.previous || '봄이 오면 꽃이 핍니다.');
  // (2026-12-14) 예전에는 80자를 넘으면 말없이 잘랐습니다. 이제 알려 주고, 새 문장이면 저장 단추를 알려 줍니다.
  if (typed.length > PROMPT_MAX_LENGTH) showToast(`따라 쓸 문장은 ${PROMPT_MAX_LENGTH}자까지예요. 뒷부분 ${typed.length - PROMPT_MAX_LENGTH}자는 빠졌어요. 긴 글은 연습지로 인쇄해 연습해요.`);
  else if (text && !MySentences.isBuiltin(text) && !MySentences.find(text)) showToast('문장을 바꿨어요. 옆의 책갈피 단추를 누르면 내 문장에 저장돼요.');
}
promptSelect.addEventListener('change', () => {
  if (promptSelect.value === 'custom') {
    promptElement.dataset.previous = promptElement.textContent;
    practicingCharacter = false;
    document.querySelector('#practiceGuideOverlay').classList.add('hidden');
    promptElement.contentEditable = 'true';
    promptCard.classList.add('expanded'); // 고치는 동안에는 문장 전체가 보이게
    updatePromptSaveButton();
    updatePromptMore();
    promptElement.focus();
    const range = document.createRange();
    range.selectNodeContents(promptElement);
    window.getSelection()?.removeAllRanges();
    window.getSelection()?.addRange(range);
    showToast('따라 쓸 문장을 고친 뒤 Enter를 누르세요.');
    promptSelect.value = '';
    return;
  }
  if (promptSelect.value.startsWith('my:')) {
    const item = MySentences.get(promptSelect.value.slice(3));
    if (item) setPracticePrompt(promptTextOf(item.text));
    return;
  }
  if (promptSelect.value) setPracticePrompt(promptSelect.value);
});
promptElement.addEventListener('keydown', (event) => {
  if (promptElement.contentEditable === 'true' && event.key === 'Enter') {
    event.preventDefault();
    promptElement.blur();
  }
});
promptElement.addEventListener('blur', finishPromptEditing);
// 따라 쓸 문장 길이에 맞춰 카드 모양을 바꿉니다(긴 문장은 작게, 3줄 접기).
const promptCard = document.querySelector('.prompt-card');
// (2026-12-14) 3줄을 넘어 접힌 문장은 예전에는 마우스를 올려야 보이는 안내뿐이라 태블릿·폰에서 뒷부분이 빠진 것처럼 보였습니다(2.37).
// 이제 실제로 잘렸을 때만 '전체 보기' 단추를 보여 줍니다.
const promptMoreButton = document.querySelector('#promptMore');
function updatePromptMore() {
  const expanded = promptCard.classList.contains('expanded');
  const clipped = promptCard.classList.contains('long') && promptElement.contentEditable !== 'true'
    && (expanded || promptElement.scrollHeight > promptElement.clientHeight + 2);
  promptMoreButton.hidden = !clipped;
  promptMoreButton.textContent = expanded ? '접기' : '전체 보기';
  promptMoreButton.setAttribute('aria-expanded', String(expanded));
}
function updatePromptLength() {
  const long = promptElement.textContent.trim().length > 24;
  promptCard.classList.toggle('long', long);
  if (!long) promptCard.classList.remove('expanded');
  promptElement.title = long ? '눌러서 문장 전체 보기' : '';
  updatePromptSaveButton();
  requestAnimationFrame(updatePromptMore);
}
new MutationObserver(updatePromptLength).observe(promptElement, { childList: true, characterData: true, subtree: true });
function togglePromptExpanded() {
  if (!promptCard.classList.contains('long') || promptElement.contentEditable === 'true') return;
  promptCard.classList.toggle('expanded');
  updatePromptMore();
}
promptElement.addEventListener('click', togglePromptExpanded);
promptMoreButton.addEventListener('click', togglePromptExpanded);
window.addEventListener('resize', () => requestAnimationFrame(updatePromptMore));
populatePromptSelect();
syncPromptSelect();
updatePromptLength();

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => resizeCanvas(true), 100);
});
worksheetText.value = practiceContents[worksheetPromptSelect.value]?.text || '봄이 오면 꽃이 핍니다.';
worksheetType.value = 'square';
showView(location.hash.slice(1) || 'write');
resizeCanvas(false);
refreshWorksheet();
