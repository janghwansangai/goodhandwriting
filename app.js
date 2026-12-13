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

let isDrawing = false;
let hasInk = false;
let strokes = [];
let redoStack = [];
let activeStroke = [];
let uploadedImage = null;
let cameraStream = null;
let currentRequestImage = null;
let toastTimer;
let tesseractWorkerPromise = null;
let paddleOcrPromise = null;
let paddleOcrInstance = null;
let lastAnalysis = null;
let solarProofreadAvailable = false;
let practicingCharacter = false;
let tabletPageIndex = 0;
let tabletLines = [];
let tabletPages = [];
let tabletStrokesByPage = [];
let tabletActiveStroke = null;
let tabletLayout = null;
let tabletResizeObserver = null;
let tabletAutoInspectTimer = null;
let tabletInspectBusy = false;
let tabletBoundaryFrame = 0;
let tabletSessionId = '';
let analysisHistory = JSON.parse(localStorage.getItem('ttoBakReports') || '[]');
const hangulInitials = [...'ㄱㄲㄴㄷㄸㄹㅁㅂㅃㅅㅆㅇㅈㅉㅊㅋㅌㅍㅎ'];
const hangulVowels = [...'ㅏㅐㅑㅒㅓㅔㅕㅖㅗㅘㅙㅚㅛㅜㅝㅞㅟㅠㅡㅢㅣ'];
const diagnosticsText = hangulInitials.map((initial) => initial).join('');

function resizeCanvas(preserve = true) {
  const rect = wrap.getBoundingClientRect();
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
}

function position(event) {
  const rect = canvas.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

function drawStroke(points) {
  if (!points.length) return;
  const rect = canvas.getBoundingClientRect();
  context.beginPath();
  context.moveTo(points[0].x * rect.width, points[0].y * rect.height);
  for (let index = 1; index < points.length; index += 1) context.lineTo(points[index].x * rect.width, points[index].y * rect.height);
  if (points.length === 1) context.lineTo(points[0].x * rect.width + 0.1, points[0].y * rect.height + 0.1);
  context.stroke();
}

canvas.addEventListener('pointerdown', (event) => {
  if (uploadedImage) removeUploadedImage();
  event.preventDefault();
  canvas.setPointerCapture(event.pointerId);
  isDrawing = true;
  activeStroke = [position(event)];
  hasInk = true;
  updatePlaceholder();
});
canvas.addEventListener('pointermove', (event) => {
  if (!isDrawing) return;
  event.preventDefault();
  const point = position(event);
  activeStroke.push(point);
  context.beginPath();
  const previous = activeStroke[activeStroke.length - 2];
  const rect = canvas.getBoundingClientRect();
  context.moveTo(previous.x * rect.width, previous.y * rect.height);
  context.lineTo(point.x * rect.width, point.y * rect.height);
  context.stroke();
});
function finishStroke() {
  if (!isDrawing) return;
  isDrawing = false;
  strokes.push(activeStroke);
  redoStack = [];
  activeStroke = [];
  updatePlaceholder();
}
canvas.addEventListener('pointerup', finishStroke);
canvas.addEventListener('pointercancel', finishStroke);
canvas.addEventListener('lostpointercapture', finishStroke);

function redrawStrokes() {
  const canvasRect = canvas.getBoundingClientRect();
  context.clearRect(0, 0, canvasRect.width, canvasRect.height);
  strokes.forEach(drawStroke);
  hasInk = strokes.length > 0;
  updatePlaceholder();
}

document.querySelector('#clearButton').addEventListener('click', () => {
  strokes = [];
  redoStack = [];
  uploadedImage = null;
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
      uploadedImage = output.toDataURL('image/jpeg', 0.88);
      uploadedPhoto.src = uploadedImage;
      photoPreview.classList.remove('hidden');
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
  uploadedImage = null;
  photoPreview.classList.add('hidden');
  updatePlaceholder();
}
document.querySelector('#removePhoto').addEventListener('click', removeUploadedImage);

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
  return output.toDataURL('image/png');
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
  const startAt = Math.floor(height * 0.12);
  const endAt = Math.floor(height * 0.92);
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

async function prepareOcrImage(source) {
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
    const bounds = findHandwritingCrop(originalContext.getImageData(0, 0, original.width, original.height), original.width, original.height);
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
  for (let index = 0; index < frame.data.length; index += 4) {
    const gray = Math.round(frame.data[index] * 0.299 + frame.data[index + 1] * 0.587 + frame.data[index + 2] * 0.114);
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
  const low = Math.max(35, percentile(0.06));
  const high = Math.min(250, percentile(0.96));
  const range = Math.max(80, high - low);
  for (let index = 0; index < frame.data.length; index += 4) {
    const gray = frame.data[index] * 0.299 + frame.data[index + 1] * 0.587 + frame.data[index + 2] * 0.114;
    const adjusted = Math.round(Math.max(0, Math.min(255, ((gray - low) / range) * 255)));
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
  analyzeButton.querySelector('.analyze-text').textContent = loading ? '글씨 읽는 중…' : '글씨 분석하기';
}
function confidencePercent(value) {
  if (!Number.isFinite(value)) return null;
  return Math.round(Math.max(0, Math.min(1, value)) * 100);
}
function setResult(data) {
  resultEmpty.classList.add('hidden');
  resultError.classList.add('hidden');
  resultContent.classList.remove('hidden');
  const percent = confidencePercent(data.confidence);
  document.querySelector('#confidenceLabel').textContent = percent === null ? '측정 불가' : `${percent}%`;
  document.querySelector('#confidenceBar').style.width = `${percent ?? 0}%`;
  document.querySelector('#confidenceCopy').textContent = percent === null
    ? '이번 결과에서 인식률을 받을 수 없었어요. 읽힌 문장을 확인해 주세요.'
    : percent >= 85 ? '잘 읽혔어요! 혹시 다른 글자로 읽히진 않았는지 확인해 주세요.'
      : percent >= 60 ? '대부분 읽혔어요. 표시된 단어를 한 번 더 살펴봐요.'
        : '읽기 어려운 부분이 있어요. 천천히 다시 써보면 좋아요.';
  const text = data.text?.trim() || '글씨를 읽지 못했어요. 사진을 밝게 찍어 다시 시도해 주세요.';
  document.querySelector('#resultModeTag').classList.add('hidden');
  document.querySelector('#recognizedText').textContent = text;
  document.querySelector('#recognizedEditor').value = text;

  const wordList = document.querySelector('#wordList');
  wordList.replaceChildren();
  (data.words || []).forEach((word) => {
    if (!word.text) return;
    const chip = document.createElement('span');
    const wordPercent = confidencePercent(word.confidence);
    chip.className = `word-chip${wordPercent !== null && wordPercent < 70 ? ' low' : ''}`;
    chip.textContent = wordPercent === null ? word.text : `${word.text} · ${wordPercent}%`;
    wordList.append(chip);
  });

  const target = document.querySelector('#practicePrompt').textContent.trim();
  const recognized = text.replace(/\s/g, '');
  const expected = target.replace(/\s/g, '');
  const mismatches = findUnrecognizedExpectedCharacters(expected, recognized);
  const mismatch = mismatches[0];
  const candidate = mismatch || [...text.replace(/\s/g, '')].find((character) => /[가-힣]/.test(character)) || '봄';
  document.querySelector('#practiceTarget').textContent = candidate;
  document.querySelector('#practiceButton').dataset.character = candidate;
  const spellingText = 'OCR은 글자 추출만 해요. OCR 결과 문장을 Solar AI가 별도로 맞춤법과 띄어쓰기 교정 제안해요.';
  document.querySelector('#spellingFeedback').textContent = spellingText;
  document.querySelector('#proofreadComparison').classList.add('hidden');
  document.querySelector('#proofreadButton').disabled = !solarProofreadAvailable;
  document.querySelector('#proofreadButton').textContent = solarProofreadAvailable ? 'OCR 문장 교정하기' : 'Solar API 연결 필요';
  const weakCharacters = new Set();
  (data.words || []).filter((word) => Number.isFinite(word.confidence) && word.confidence < 0.7)
    .flatMap((word) => [...word.text]).filter((character) => /[가-힣]/.test(character)).forEach((character) => weakCharacters.add(character));
  mismatches.forEach((character) => weakCharacters.add(character));
  const weakList = [...weakCharacters];
  document.querySelector('#weakPracticeLetters').textContent = weakList.length
    ? weakList.join(' · ')
    : '뚜렷하게 어려운 글자를 찾지 못했어요.';
  document.querySelector('#printWeakWorksheet').disabled = weakList.length === 0;
  lastAnalysis = {
    text,
    confidence: percent,
    words: data.words || [],
    spelling: spellingText,
    spellingSource: 'Solar AI 별도 교정',
    correctedText: '',
    provider: data.source || 'local-browser-ocr',
    target,
    weakCharacters: weakList,
    createdAt: new Date().toISOString()
  };
  analysisHistory = [lastAnalysis, ...analysisHistory].slice(0, 30);
  localStorage.setItem('ttoBakReports', JSON.stringify(analysisHistory));
  document.querySelector('.api-status').innerHTML = '<span></span> 분석 완료';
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

async function analyzeInBrowser(image) {
  const worker = await getTesseractWorker();
  const prepared = await prepareOcrImage(image);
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

async function analyzeWithPaddle(image, onProgress = () => {}) {
  onProgress('PaddleOCR 한국어 모델 준비 중…');
  const ocr = await getPaddleOcr(onProgress);
  onProgress('한국어 손글씨를 읽는 중…');
  const prepared = await prepareOcrImage(image);
  const [result] = await ocr.predict(prepared);
  const items = (result?.items || []).map((item) => ({
    text: keepKoreanOcrText(item.text),
    confidence: Number.isFinite(item.score) ? Math.max(0, Math.min(1, item.score)) : null
  })).filter((item) => item.text);
  const scores = items.map((item) => item.confidence).filter(Number.isFinite);
  return {
    text: items.map((item) => item.text).join('\n'),
    confidence: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null,
    words: items,
    source: 'paddleocr-js-korean-pp-ocrv5'
  };
}

async function recognizeImageWithProvider(image, provider = document.querySelector('#analysisProvider').value, onProgress = () => {}) {
  if (provider === 'local') return analyzeInBrowser(image);
  if (provider === 'paddle') return analyzeWithPaddle(image, onProgress);
  const prepared = await prepareOcrImage(image);
  const response = await fetch('/api/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ image: prepared.toDataURL('image/png'), provider })
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '분석에 실패했어요.');
  return data;
}

async function runAnalysis(image = getCanvasImage()) {
  if (!image) return showToast('먼저 글씨를 쓰거나 사진을 올려주세요.');
  currentRequestImage = image;
  setLoading(true);
  resultEmpty.classList.add('hidden');
  resultContent.classList.add('hidden');
  resultError.classList.add('hidden');
  try {
    const provider = document.querySelector('#analysisProvider').value;
    const data = await recognizeImageWithProvider(image, provider, (message) => {
      analyzeButton.querySelector('.analyze-text').textContent = message.length > 20 ? `${message.slice(0, 18)}…` : message;
    });
    setResult(data);
    if (solarProofreadAvailable && data.text?.trim()) runProofread(data.text).catch(() => {});
  } catch (error) {
    document.querySelector('#errorMessage').textContent = error.message || '잠시 후 다시 시도해 주세요.';
    resultError.classList.remove('hidden');
    document.querySelector('.api-status').innerHTML = '<span style="background:#e4a17e"></span> 확인 필요';
  } finally {
    setLoading(false);
  }
}
analyzeButton.addEventListener('click', () => runAnalysis());
document.querySelector('#retryButton').addEventListener('click', () => runAnalysis(currentRequestImage));

async function loadProviders() {
  const select = document.querySelector('#analysisProvider');
  try {
    const response = await fetch('/api/providers');
    const data = await response.json();
    solarProofreadAvailable = Boolean(data.proofreadAvailable);
    document.querySelector('#proofreadButton').disabled = !solarProofreadAvailable;
    document.querySelector('#proofreadButton').textContent = solarProofreadAvailable ? 'OCR 문장 교정하기' : 'Solar API 연결 필요';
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

async function runProofread(text = document.querySelector('#recognizedText').textContent) {
  const input = String(text || '').trim();
  if (!input || input.startsWith('글씨를 읽지 못했어요')) return showToast('먼저 OCR로 글자를 추출해 주세요.');
  if (!solarProofreadAvailable) return showToast('맞춤법 교정은 Solar API가 연결되어야 사용할 수 있어요.');
  const button = document.querySelector('#proofreadButton');
  const feedback = document.querySelector('#spellingFeedback');
  button.disabled = true;
  button.textContent = '교정 중…';
  feedback.textContent = 'OCR 결과의 문장만 Solar AI가 따로 살펴보고 있어요. 이미지는 보내지 않아요.';
  try {
    const response = await fetch('/api/proofread', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: input })
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || '맞춤법 교정에 실패했어요.');
    document.querySelector('#proofreadOriginal').textContent = result.original;
    document.querySelector('#proofreadCorrected').textContent = result.corrected;
    const changes = result.changes?.length ? `수정 제안: ${result.changes.join(' · ')}` : '맞춤법·띄어쓰기에서 뚜렷한 수정 제안이 없어요.';
    const note = `${changes} ${result.note || ''}`.trim();
    document.querySelector('#proofreadNote').textContent = note;
    document.querySelector('#proofreadComparison').classList.remove('hidden');
    feedback.textContent = 'OCR 원문과 교정 제안을 비교하고, 필요한 경우에만 결과에 적용하세요.';
    if (lastAnalysis) {
      lastAnalysis.correctedText = result.corrected;
      lastAnalysis.spelling = note;
      lastAnalysis.spellingSource = 'Solar AI 별도 교정';
      analysisHistory = [lastAnalysis, ...analysisHistory.filter((item) => item.createdAt !== lastAnalysis.createdAt)].slice(0, 30);
      localStorage.setItem('ttoBakReports', JSON.stringify(analysisHistory));
    }
  } catch (error) {
    feedback.textContent = `${error.message} OCR로 추출한 원문은 유지되어 있어요.`;
  } finally {
    button.disabled = !solarProofreadAvailable;
    button.textContent = '다시 교정하기';
  }
}

document.querySelector('#proofreadButton').addEventListener('click', () => runProofread());
document.querySelector('#applyCorrection').addEventListener('click', () => {
  const corrected = document.querySelector('#proofreadCorrected').textContent.trim();
  if (!corrected) return;
  document.querySelector('#recognizedText').textContent = corrected;
  document.querySelector('#recognizedEditor').value = corrected;
  if (lastAnalysis) {
    lastAnalysis.text = corrected;
    lastAnalysis.correctedText = corrected;
    analysisHistory = [lastAnalysis, ...analysisHistory.filter((item) => item.createdAt !== lastAnalysis.createdAt)].slice(0, 30);
    localStorage.setItem('ttoBakReports', JSON.stringify(analysisHistory));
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
    text.textContent = editor.value.trim() || '읽힌 글씨가 없어요.';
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
  uploadedImage = null;
  photoPreview.classList.add('hidden');
  context.clearRect(0, 0, canvas.width, canvas.height);
  hasInk = false;
  updatePlaceholder();
  resultContent.classList.add('hidden');
  resultEmpty.classList.remove('hidden');
  window.scrollTo({ top: 0, behavior: 'smooth' });
  showToast(`‘${character}’ 글자 연습을 시작해요.`);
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

function makeTabletLines(text, columns) {
  const sourceLines = String(text || '').split(/\n/);
  const result = [];
  sourceLines.forEach((sourceLine) => {
    const characters = Array.from(sourceLine);
    if (!characters.length) {
      result.push('');
      return;
    }
    for (let index = 0; index < characters.length; index += columns) result.push(characters.slice(index, index + columns).join(''));
  });
  return result.length ? result : [''];
}

function getTabletLayout() {
  const rect = tabletInkCanvas.getBoundingClientRect();
  const width = Math.max(280, rect.width);
  const height = Math.max(180, rect.height);
  const columns = Math.max(6, Math.min(22, Math.floor((width - 40) / 50)));
  const cellSize = Math.max(30, Math.min(56, Math.floor((width - 32) / columns)));
  const rowGap = 6;
  const pairHeight = cellSize * 2 + rowGap;
  const rowsPerPage = Math.max(1, Math.floor((height - 34) / pairHeight));
  const startX = Math.max(12, (width - columns * cellSize) / 2);
  const startY = Math.max(14, (height - rowsPerPage * pairHeight) / 2);
  return { width, height, cellSize, columns, rowGap, pairHeight, rowsPerPage, startX, startY };
}

function makeTabletPages(text, columns, rowsPerPage) {
  const sourceLines = makeTabletLines(text, columns);
  const lines = [...sourceLines];
  const pages = [];
  for (let index = 0; index < lines.length; index += rowsPerPage) {
    const page = lines.slice(index, index + rowsPerPage);
    while (page.length < rowsPerPage) page.push(sourceLines[page.length % sourceLines.length]);
    pages.push(page);
  }
  return pages.length ? pages : [['']];
}

function tabletPoint(event) {
  const rect = tabletInkCanvas.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / rect.width, y: (event.clientY - rect.top) / rect.height };
}

function drawTabletStroke(ctx, stroke, width, height, lineWidth = 3.5) {
  if (!stroke?.length) return;
  ctx.beginPath();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = '#283d30';
  ctx.lineWidth = lineWidth;
  ctx.moveTo(stroke[0].x * width, stroke[0].y * height);
  for (let index = 1; index < stroke.length; index += 1) ctx.lineTo(stroke[index].x * width, stroke[index].y * height);
  if (stroke.length === 1) ctx.lineTo(stroke[0].x * width + 0.2, stroke[0].y * height + 0.2);
  ctx.stroke();
}

function drawPracticeGrid(ctx, layout, lines, guideContext = null) {
  const { width, height, cellSize, columns, rowGap, pairHeight } = layout;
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
    const pairY = startY + lineIndex * pairHeight;
    const guideY = pairY;
    const answerY = pairY + cellSize + rowGap;
    const characters = Array.from(line);
    for (let column = 0; column < columns; column += 1) {
      const x = startX + column * cellSize;
      [guideY, answerY].forEach((y) => {
        ctx.lineWidth = Math.max(1, cellSize * 0.018);
        ctx.strokeStyle = innerLine;
        ctx.beginPath();
        ctx.moveTo(x + cellSize / 2, y);
        ctx.lineTo(x + cellSize / 2, y + cellSize);
        ctx.moveTo(x, y + cellSize / 2);
        ctx.lineTo(x + cellSize, y + cellSize / 2);
        ctx.stroke();
        ctx.lineWidth = Math.max(1.2, cellSize * 0.035);
        ctx.strokeStyle = outerLine;
        ctx.strokeRect(x, y, cellSize, cellSize);
      });
      if (characters[column]) {
        const cell = { left: x, right: x + cellSize, top: answerY, bottom: answerY + cellSize, column, lineIndex, character: characters[column] };
        tabletLayout.answerBands.push(cell);
        if (!/\s/.test(characters[column])) tabletLayout.expectedCells.push(cell);
        if (guideContext) {
          guideContext.save();
          guideContext.globalAlpha = 0.84;
          guideContext.fillStyle = '#b5c9b5';
          guideContext.font = `500 ${Math.max(20, Math.round(cellSize * 0.62))}px "Noto Sans KR", sans-serif`;
          guideContext.textAlign = 'center';
          guideContext.textBaseline = 'middle';
          guideContext.fillText(characters[column], x + cellSize / 2, guideY + cellSize / 2 + 1);
          guideContext.restore();
        }
      } else {
        tabletLayout.answerBands.push({ left: x, right: x + cellSize, top: answerY, bottom: answerY + cellSize, column, lineIndex, character: '' });
      }
    }
  });
  if (guideContext) {
    guideContext.save();
    guideContext.fillStyle = '#9baa9b';
    guideContext.font = '10px "Noto Sans KR", sans-serif';
    guideContext.textAlign = 'right';
    guideContext.textBaseline = 'alphabetic';
    guideContext.fillText('2×2 작은 칸 한 묶음에 한 글자 · 옅은 칸은 보고 쓰기, 아래 칸은 혼자 쓰기', width - 16, height - 10);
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
    tabletBoundaryFeedback.textContent = '글씨를 쓰면 칸 경계를 바로 확인해요.';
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
    const answerTop = lineTop + tabletLayout.cellSize + tabletLayout.rowGap;
    if (y < answerTop + margin || y > answerTop + tabletLayout.cellSize - margin) continue;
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
  tabletInkContext.lineWidth = 3.5;
  tabletInkContext.moveTo(previous.x * tabletLayout.width, previous.y * tabletLayout.height);
  tabletInkContext.lineTo(point.x * tabletLayout.width, point.y * tabletLayout.height);
  tabletInkContext.stroke();
}

function tabletInkImage() {
  if (!tabletLayout || !tabletPageHasInk()) return null;
  const scale = 2;
  const output = document.createElement('canvas');
  output.width = Math.round(tabletLayout.width * scale);
  output.height = Math.round(tabletLayout.height * scale);
  const ctx = output.getContext('2d');
  ctx.fillStyle = '#fffefa';
  ctx.fillRect(0, 0, output.width, output.height);
  (tabletStrokesByPage[tabletPageIndex] || []).forEach((stroke) => drawTabletStroke(ctx, stroke, output.width, output.height, 7));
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

async function inspectTabletWriting({ automatic = false } = {}) {
  if (tabletInspectBusy) return;
  const provider = document.querySelector('#analysisProvider').value;
  if (automatic && provider !== 'local' && provider !== 'paddle') {
    tabletOcrFeedback.textContent = '외부 API 비용을 막기 위해 자동 호출은 꺼져 있어요. 원하실 때 ‘지금 검사’를 눌러주세요.';
    return;
  }
  const image = tabletInkImage();
  if (!image) return showToast('먼저 사각 칸에 글씨를 써주세요.');
  const measure = tabletWritingMeasure();
  if (measure.sampleCount < 4 || measure.distance < Math.max(8, tabletLayout.cellSize * 0.22)) {
    tabletOcrFeedback.textContent = '아직 OCR할 만한 글씨가 없어요. 사각 칸 안에 한 글자를 써주세요.';
    tabletConfidence.textContent = '읽힘 확인 대기';
    return;
  }
  tabletInspectBusy = true;
  document.querySelector('#tabletInspectNow').disabled = true;
  tabletOcrFeedback.textContent = provider === 'paddle' ? 'PaddleOCR가 읽고 있어요…' : '기기 OCR이 읽고 있어요…';
  try {
    const result = await recognizeImageWithProvider(image, provider);
    const recognized = String(result.text || '').trim();
    const candidateTargets = (tabletPages[tabletPageIndex] || []).filter((line) => line.trim()).map((line) => line.replace(/\s/g, ''));
    const difference = candidateTargets.length && recognized
      ? Math.min(...candidateTargets.map((targetLine) => characterErrorRate(targetLine, recognized)).filter(Number.isFinite))
      : null;
    const readable = difference === null ? null : Math.max(0, Math.round((1 - difference) * 100));
    tabletOcrFeedback.textContent = recognized
      ? `읽힌 글자: ${recognized.replace(/\n+/g, ' · ')}`
      : '글자를 아직 읽지 못했어요. 획을 조금 크게 써보세요.';
    tabletConfidence.textContent = `OCR ${confidencePercent(result.confidence) ?? '—'}% · 목표 일치 ${readable ?? '—'}%`;
    tabletConfidence.title = 'OCR confidence와 목표 문장 일치율은 글씨 모양의 정답 점수가 아닌 참고값입니다.';
    const targetText = (tabletPages[tabletPageIndex] || []).join('\n');
    const record = saveTabletReportRecord({ result, recognized, readable, targetText });
    showTabletResultInCoach(record, result);
    document.querySelector('#showTabletCoachResult').classList.remove('hidden');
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

function saveTabletReportRecord({ result, recognized, readable, targetText }) {
  const recordId = `${tabletSessionId || 'tablet-session'}:${tabletPageIndex}`;
  const existing = analysisHistory.find((item) => item.id === recordId);
  const expectedCharacters = String(targetText || '').replace(/\s/g, '');
  const missing = findUnrecognizedExpectedCharacters(expectedCharacters, recognized.replace(/\s/g, ''));
  const lowConfidenceCharacters = (result.words || [])
    .filter((word) => Number.isFinite(word.confidence) && word.confidence < 0.7)
    .flatMap((word) => [...word.text])
    .filter((character) => /[가-힣]/.test(character));
  const weakCharacters = [...new Set([...missing, ...lowConfidenceCharacters])];
  const record = {
    ...(existing || {}),
    id: recordId,
    mode: '태블릿 연습',
    text: recognized,
    tabletOcrText: recognized,
    confidence: confidencePercent(result.confidence),
    targetText: String(targetText || '').trim(),
    targetMatchPercent: readable,
    tabletBoundaryPercent: Number.isFinite(Number(tabletBoundaryFeedback.dataset.score)) ? Number(tabletBoundaryFeedback.dataset.score) : null,
    tabletExpectedCellsFilled: tabletBoundaryFeedback.dataset.occupancy || null,
    weakCharacters,
    tabletPage: tabletPageIndex + 1,
    spelling: '',
    weakCharacters: [],
    writingImage: tabletReportThumbnail(),
    provider: result.source || document.querySelector('#analysisProvider').value,
    createdAt: new Date().toISOString()
  };
  analysisHistory = [record, ...analysisHistory.filter((item) => item.id !== recordId)].slice(0, 30);
  lastAnalysis = record;
  try {
    localStorage.setItem('ttoBakReports', JSON.stringify(analysisHistory));
  } catch {
    analysisHistory = analysisHistory.map((item, index) => index > 4 && item.mode === '태블릿 연습' ? { ...item, writingImage: '' } : item);
    try {
      localStorage.setItem('ttoBakReports', JSON.stringify(analysisHistory));
      showToast('태블릿 결과를 저장했어요. 오래된 미리보기 이미지는 용량을 위해 제외했어요.');
    } catch {
      showToast('기기 저장 공간이 부족해 보고서 기록을 저장하지 못했어요.');
    }
  }
  return record;
}

function showTabletResultInCoach(record, ocrResult) {
  const text = record.tabletOcrText || record.text || '글자를 읽지 못했어요. 획을 조금 크게 써보세요.';
  resultEmpty.classList.add('hidden');
  resultError.classList.add('hidden');
  resultContent.classList.remove('hidden');
  document.querySelector('#resultModeTag').classList.remove('hidden');
  document.querySelector('#confidenceLabel').textContent = record.confidence == null ? '측정 불가' : `${record.confidence}%`;
  document.querySelector('#confidenceBar').style.width = `${record.confidence ?? 0}%`;
  document.querySelector('#confidenceCopy').textContent = `태블릿 연습 · 칸 안쪽 획 ${record.tabletBoundaryPercent ?? '—'}% · 목표 칸 채움 ${record.tabletExpectedCellsFilled ? `${record.tabletExpectedCellsFilled}%` : '—'} · 목표 글자 일치 ${record.targetMatchPercent ?? '—'}%. 모두 참고용 지표예요.`;
  document.querySelector('#recognizedText').textContent = text;
  document.querySelector('#recognizedEditor').value = text;
  document.querySelector('#proofreadComparison').classList.add('hidden');
  document.querySelector('#spellingFeedback').textContent = `태블릿 OCR이 읽은 문장입니다. 따라 쓴 내용: ${record.targetText || '직접 입력'}. 맞춤법은 OCR과 별도로 교정할 수 있어요.`;
  document.querySelector('#proofreadButton').disabled = !solarProofreadAvailable;
  document.querySelector('#proofreadButton').textContent = solarProofreadAvailable ? 'OCR 문장 교정하기' : 'Solar API 연결 필요';
  const words = document.querySelector('#wordList');
  words.replaceChildren();
  (ocrResult.words || []).forEach((word) => {
    if (!word.text) return;
    const chip = document.createElement('span');
    const percent = confidencePercent(word.confidence);
    chip.className = `word-chip${percent !== null && percent < 70 ? ' low' : ''}`;
    chip.textContent = percent === null ? word.text : `${word.text} · ${percent}%`;
    words.append(chip);
  });
  document.querySelector('#weakPracticeLetters').textContent = record.weakCharacters?.length
    ? record.weakCharacters.join(' · ')
    : '이번 검사에서 뚜렷하게 어려운 글자를 찾지 못했어요.';
  document.querySelector('#printWeakWorksheet').disabled = !record.weakCharacters?.length;
  document.querySelector('.api-status').innerHTML = '<span></span> 태블릿 연습 결과';
}

document.querySelector('#showTabletCoachResult').addEventListener('click', () => {
  tabletDialog.close();
  requestAnimationFrame(() => {
    document.querySelector('#resultCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
});

function scheduleTabletAutoInspect() {
  clearTimeout(tabletAutoInspectTimer);
  tabletAutoInspectTimer = setTimeout(() => inspectTabletWriting({ automatic: true }), 1250);
}

function openTabletPractice() {
  const initialText = document.querySelector('#practicePrompt').textContent.trim();
  tabletTextInput.value = initialText;
  const matchingContent = Object.entries(tabletPracticeContents).find(([, item]) => item.text === initialText);
  tabletContentSelect.value = matchingContent?.[0] || 'custom';
  tabletPageIndex = 0;
  tabletStrokesByPage = [];
  tabletSessionId = `tablet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  tabletOcrFeedback.textContent = '글씨를 쓰면 OCR 결과와 목표 글자를 비교해요.';
  tabletConfidence.textContent = '읽힘 —';
  tabletDialog.showModal();
  requestAnimationFrame(() => {
    renderTabletPractice();
    tabletResizeObserver?.disconnect();
    tabletResizeObserver = new ResizeObserver(() => renderTabletPractice());
    tabletResizeObserver.observe(tabletCanvas);
  });
}

document.querySelector('#tabletPracticeOpen').addEventListener('click', openTabletPractice);
document.querySelector('#tabletPracticeClose').addEventListener('click', () => tabletDialog.close());
tabletDialog.addEventListener('close', () => {
  tabletResizeObserver?.disconnect();
  clearTimeout(tabletAutoInspectTimer);
});
tabletTextInput.addEventListener('input', () => {
  if (tabletContentSelect.value !== 'custom' && tabletTextInput.value !== tabletPracticeContents[tabletContentSelect.value]?.text) tabletContentSelect.value = 'custom';
  tabletPageIndex = 0;
  tabletStrokesByPage = [];
  tabletSessionId = `tablet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  tabletOcrFeedback.textContent = '연습할 글이 바뀌었어요. 첫 페이지부터 다시 써주세요.';
  tabletConfidence.textContent = '읽힘 —';
  renderTabletPractice();
});
tabletInkCanvas.addEventListener('pointerdown', (event) => {
  event.preventDefault();
  tabletInkCanvas.setPointerCapture(event.pointerId);
  const point = tabletPoint(event);
  tabletActiveStroke = [point];
  if (!tabletStrokesByPage[tabletPageIndex]) tabletStrokesByPage[tabletPageIndex] = [];
  tabletStrokesByPage[tabletPageIndex].push(tabletActiveStroke);
  tabletInkContext.save();
  drawTabletStroke(tabletInkContext, tabletActiveStroke, tabletLayout.width, tabletLayout.height);
  tabletInkContext.restore();
  updateTabletBoundaryFeedback();
});
tabletInkCanvas.addEventListener('pointermove', (event) => {
  if (!tabletActiveStroke) return;
  event.preventDefault();
  const point = tabletPoint(event);
  const previous = tabletActiveStroke[tabletActiveStroke.length - 1];
  tabletActiveStroke.push(point);
  drawTabletSegment(previous, point);
  scheduleTabletBoundaryFeedback();
});
function finishTabletStroke() {
  if (!tabletActiveStroke) return;
  tabletActiveStroke = null;
  updateTabletBoundaryFeedback();
  scheduleTabletAutoInspect();
}
tabletInkCanvas.addEventListener('pointerup', finishTabletStroke);
tabletInkCanvas.addEventListener('pointercancel', finishTabletStroke);
tabletInkCanvas.addEventListener('lostpointercapture', finishTabletStroke);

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
    const blob = await (await fetch(imageData)).blob();
    if (!blob) return showToast('이미지를 만들지 못했어요. 다시 시도해 주세요.');
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `또박또박-연습-${tabletPageIndex + 1}-${new Date().toISOString().slice(0, 10)}.png`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1200);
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
function stopCamera() {
  cameraStream?.getTracks().forEach((track) => track.stop());
  cameraStream = null;
  cameraVideo.srcObject = null;
}
document.querySelector('#cameraButton').addEventListener('click', async () => {
  if (!navigator.mediaDevices?.getUserMedia) return showToast('카메라 사용을 지원하지 않는 브라우저예요. 사진을 올려주세요.');
  document.querySelector('#captureButton').disabled = false;
  cameraDialog.showModal();
  await startCamera();
});
cameraSelect.addEventListener('change', () => startCamera(cameraSelect.value));
document.querySelector('#closeCamera').addEventListener('click', () => cameraDialog.close());
cameraDialog.addEventListener('close', stopCamera);
document.querySelector('#captureButton').addEventListener('click', () => {
  if (!cameraVideo.videoWidth) return showToast('카메라 화면이 준비될 때까지 잠시 기다려 주세요.');
  const photoCanvas = document.querySelector('#captureCanvas');
  photoCanvas.width = cameraVideo.videoWidth;
  photoCanvas.height = cameraVideo.videoHeight;
  photoCanvas.getContext('2d').drawImage(cameraVideo, 0, 0);
  uploadedImage = photoCanvas.toDataURL('image/jpeg', 0.9);
  uploadedPhoto.src = uploadedImage;
  photoPreview.classList.remove('hidden');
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

const worksheetDialog = document.querySelector('#worksheetDialog');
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
  tabletOcrFeedback.textContent = '연습할 글이 바뀌었어요. 새 페이지에서 써보세요.';
  tabletConfidence.textContent = '읽힘 —';
  renderTabletPractice();
}

tabletContentSelect.addEventListener('change', () => {
  if (tabletContentSelect.value === 'custom') {
    tabletTextInput.value = '';
    tabletPageIndex = 0;
    tabletStrokesByPage = [];
    tabletSessionId = `tablet-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    renderTabletPractice();
    tabletTextInput.focus();
  } else setTabletContent(tabletContentSelect.value);
});

function worksheetContent(type, value) {
  if (type === 'trace') return '';
  if (type === 'square') return `<div class="worksheet-content"><p>${value ? `연습할 내용: ${escapeHTML(value)}` : '한 묶음(2×2 작은 칸)에 글자 하나씩 써보세요.'}</p></div>`;
  return `<div class="worksheet-content"><p>${value ? `연습할 내용: ${escapeHTML(value)}` : '내가 쓰고 싶은 글을 자유롭게 써보세요.'}</p></div>`;
}

function buildWorksheetHTML({ forPrint = false } = {}) {
  const type = worksheetType.value;
  const selectedContent = practiceContents[worksheetPromptSelect.value];
  const value = type === 'diagnostic' ? diagnosticsText : type === 'weak' ? weakLetters.value : worksheetText.value.trim();
  if (type === 'diagnostic') {
    const syllable = (initialIndex, vowelIndex, finalIndex = 0) => String.fromCharCode(0xac00 + (initialIndex * 21 + vowelIndex) * 28 + finalIndex);
    const initialGroups = hangulInitials.map((initial, initialIndex) => ({
      label: initial,
      cells: hangulVowels.map((_, vowelIndex) => syllable(initialIndex, vowelIndex)).join('　')
    }));
    const finalCells = Array.from({ length: 28 }, (_, finalIndex) => syllable(0, 0, finalIndex)).join('　');
    const pageGroups = [initialGroups.slice(0, 5), initialGroups.slice(5, 10), initialGroups.slice(10, 15), initialGroups.slice(15)];
    const totalDiagnosticPages = 5;
    const practiceCells = (count = 10) => `<div class="diagnostic-writing-grid">${Array.from({ length: count }, () => '<span class="diagnostic-writing-cell"><i></i><i></i><i></i><i></i></span>').join('')}</div>`;
    const pageHTML = (groups, pageNumber, includeFinals = false) => {
      const className = forPrint ? 'print-page diagnostic-print-page' : 'diagnostic-preview-page';
      return `<div class="${className}"><h3>바른 글씨 기본 진단 연습지 <small>${pageNumber} / ${totalDiagnosticPages}</small></h3><div class="worksheet-meta"><span>이름: __________________</span><span>날짜: ______년 ___월 ___일</span></div><p class="worksheet-instruction">연한 글자 조합을 살펴보고, 아래 큰 칸에 골라서 직접 써보세요.</p>${groups.map((group) => `<div class="diagnostic-unit"><div class="diagnostic-syllables"><span>${group.label}</span>${group.cells}</div><span class="diagnostic-practice-label">직접 써보기</span>${practiceCells(10)}</div>`).join('')}${includeFinals ? `<p class="diagnostic-final-title">받침이 있는 글자도 크게 써봐요</p><div class="diagnostic-syllables diagnostic-finals">${finalCells}</div><span class="diagnostic-practice-label">받침 글자 연습</span>${practiceCells(15)}<p class="diagnostic-sentence">바른 글씨는 읽는 사람을 기분 좋게 합니다.</p>${practiceCells(10)}` : ''}<p class="worksheet-preview-foot">한글 기본 초성 19자 × 중성 21자 · 받침 27가지 모양</p></div>`;
    };
    const pages = [
      ...pageGroups.map((groups, index) => pageHTML(groups, index + 1)),
      pageHTML([], 5, true)
    ];
    if (forPrint) return pages.join('');
    return `<div class="diagnostic-preview-note">기본 자모와 큰 직접 쓰기 칸이 있는 총 5장 진단지예요. 인쇄 미리보기에서 모든 장을 확인할 수 있어요.</div>${pages[0]}`;
  }
  if (type === 'weak') {
    const characters = [...new Set(weakLetters.value.match(/[가-힣]/g) || [])];
    if (!characters.length) {
      return `<div class="${forPrint ? 'print-page' : ''}"><h3>나의 어려운 글자 연습지</h3><div class="worksheet-meta"><span>이름: __________________</span><span>날짜: ______년 ___월 ___일</span></div><p class="worksheet-instruction">분석 결과에서 연습할 글자를 찾지 못했어요. 글씨를 먼저 분석해 주세요.</p></div>`;
    }
    const groups = [];
    for (let index = 0; index < characters.length; index += 7) groups.push(characters.slice(index, index + 7));
    const pages = groups.map((pageCharacters, pageIndex) => {
      const pageClass = forPrint ? 'print-page weak-print-page' : 'weak-preview-page';
      return `<div class="${pageClass}"><h3>나의 어려운 글자 연습지 <small>${pageIndex + 1} / ${groups.length}</small></h3><div class="worksheet-meta"><span>이름: __________________</span><span>날짜: ______년 ___월 ___일</span></div><p class="worksheet-instruction">분석 결과에서 다시 연습하면 좋은 글자예요. 옅은 글씨를 따라 쓴 뒤 빈 사각 칸에 써봐요.</p><div class="weak-letter-groups">${pageCharacters.map((character) => `<section class="weak-letter-section"><div class="weak-letter-heading"><span>연습 글자</span><b>${escapeHTML(character)}</b></div><div class="weak-letter-cells guide-cells"><span class="practice-char-cell guide-square"><i></i><i></i><i></i><i></i><b>${escapeHTML(character)}</b></span></div><div class="weak-letter-cells answer-cells">${Array.from({ length: 4 }, () => '<span class="practice-char-cell"><i></i><i></i><i></i><i></i><b></b></span>').join('')}</div></section>`).join('')}</div><p class="worksheet-preview-foot">내가 연습할 글자: ${pageCharacters.map(escapeHTML).join('　')}</p></div>`;
    });
    if (forPrint) return pages.join('');
    return `${groups.length > 1 ? `<div class="diagnostic-preview-note">연습할 글자가 ${characters.length}개라서 A4 ${groups.length}장으로 나눠 만들어요.</div>` : ''}${pages[0]}`;
  }
  const rows = type === 'trace' || type === 'square' ? 0 : 14;
  const traceLines = type === 'trace' ? (worksheetText.value.trim() || '따라 써 볼 문장을 입력해 주세요.').split(/\n+/).filter(Boolean) : [];
  const traceChunks = traceLines.flatMap((line) => {
    const characters = Array.from(line);
    const chunks = [];
    for (let index = 0; index < characters.length; index += 16) chunks.push(characters.slice(index, index + 16).join(''));
    return chunks;
  });
  const title = type === 'diagnostic' ? '바른 글씨 진단 연습지' : type === 'weak' ? '나의 어려운 글자 연습지' : type === 'trace' ? '따라 쓰기 연습지' : type === 'square' ? '사각 칸 바른 글씨 공책' : '나만의 글씨 연습지';
  const attribution = type === 'trace' && selectedContent && selectedContent.author !== '연습 문장'
    ? `<p class="worksheet-source">${escapeHTML(selectedContent.author)} · 「${escapeHTML(selectedContent.label)}」 · <a href="${selectedContent.source}" target="_blank" rel="noreferrer">위키문헌 원문 ↗</a> · 저작권 보호기간 만료 작품</p>` : '';
  const createSquareRow = (line, faint = false) => {
    const characters = Array.from(line || '').slice(0, 16);
    while (characters.length < 16) characters.push('');
    const cells = characters.map((character) => {
      const visible = Boolean(character && !/\s/.test(character));
      return `<span class="practice-char-cell${faint && visible ? ' guide-square' : ''}${visible ? '' : ' practice-empty-cell'}"><i></i><i></i><i></i><i></i><b>${faint && visible ? escapeHTML(character) : ''}</b></span>`;
    }).join('');
    return `<div class="practice-square-row">${cells}</div>`;
  };
  if (type === 'trace') {
    const rowsPerPage = 8;
    const chunks = traceChunks.length ? traceChunks : ['따라 쓸 문장을 입력해 주세요.'];
    const pageCount = Math.max(1, Math.ceil(chunks.length / rowsPerPage));
    const pages = Array.from({ length: pageCount }, (_, pageIndex) => {
      const entries = chunks.slice(pageIndex * rowsPerPage, (pageIndex + 1) * rowsPerPage);
      while (entries.length < rowsPerPage) entries.push('');
      const pageClass = forPrint ? 'print-page trace-print-page' : 'trace-print-page';
      const pageTitle = pageCount > 1 ? `${title} <small>${pageIndex + 1} / ${pageCount}쪽</small>` : title;
      const markup = entries.map((line) => `<div class="trace-entry">${createSquareRow(line, true)}${createSquareRow('')}</div>`).join('');
      const sourceSlot = attribution || '<p class="worksheet-source worksheet-source-placeholder" aria-hidden="true"></p>';
      return `<div class="${pageClass}"><h3>${pageTitle}</h3><div class="worksheet-meta"><span>이름: __________________</span><span>날짜: ______년 ___월 ___일</span></div><p class="worksheet-instruction">옅은 글씨를 보고, 한 글자씩 사각 칸에 따라 쓴 뒤 아래 칸에 혼자 써봐요.</p>${sourceSlot}<div class="trace-practice-content">${markup}</div><p class="worksheet-preview-foot">한 묶음은 한 글자예요 · 옅은 글씨를 따라 쓰고 아래 칸에 다시 써봐요.</p></div>`;
    });
    if (forPrint) return pages.join('');
    return `${pageCount > 1 ? `<div class="diagnostic-preview-note">큰 글씨 칸으로 A4 ${pageCount}장을 만들어요. 현재 미리보기는 첫 장입니다.</div>` : ''}<div class="worksheet-preview trace-preview-page">${pages[0]}</div>`;
  }
  const squareRatio = squareSizeRatios.includes(Number(squareSizeSelect.value)) ? Number(squareSizeSelect.value) : 1;
  const baseCellMm = 13;
  const squareCellPx = Math.round(baseCellMm * (390 / 210) * squareRatio);
  const squareCellMm = (baseCellMm * squareRatio).toFixed(2);
  const squareColumns = Math.max(4, Math.floor(186 / (baseCellMm * squareRatio)));
  const squareRows = Math.max(4, Math.floor(190 / (baseCellMm * squareRatio)));
  const squareStyle = `--square-cell-px:${squareCellPx}px;--square-cell-mm:${squareCellMm}mm;--square-rows:${squareRows}`;
  const squareMarkup = type === 'square' ? Array.from({ length: squareRows }, () => `<div class="practice-square-row">${Array.from({ length: squareColumns }, () => '<span class="practice-char-cell"><i></i><i></i><i></i><i></i><b></b></span>').join('')}</div>`).join('') : '';
  const instruction = type === 'weak' ? '분석 결과에서 다시 연습하면 좋은 글자예요. 옅은 글씨를 따라 쓴 뒤 빈 사각 칸에 써봐요.' : type === 'trace' ? '옅은 글씨를 2×2 사각 묶음마다 따라 쓴 뒤, 아래 칸에 혼자 써봐요.' : type === 'square' ? '2×2 작은 칸 한 묶음에 글자 하나씩, 가운데에 맞춰 써봐요.' : '칸 안에 글씨를 알맞은 크기로 써봐요.';
  return `<div class="${forPrint ? 'print-page' : ''} ${type === 'square' ? 'square-print-page' : ''}" ${type === 'square' ? `style="${squareStyle}" data-square-ratio="${squareRatio}"` : ''}><h3>${title}</h3><div class="worksheet-meta"><span>이름: __________________</span><span>날짜: ______년 ___월 ___일</span></div><p class="worksheet-instruction">${instruction}</p>${attribution}${worksheetContent(type, value)}${type === 'square' ? `<p class="square-size-note">${squareRatio === 2 ? '가장 큰 4단계' : `${squareSizeRatios.indexOf(squareRatio) + 1}단계`} · 한 글자 칸 ${squareRatio}배</p><div class="square-worksheet-grid">${squareMarkup}</div>` : Array.from({ length: rows }, () => '<div class="worksheet-row"></div>').join('')}<p class="worksheet-preview-foot">또박또박 · 한 글자씩 천천히, 읽기 쉽게 써요.</p></div>`;
}

function refreshWorksheet() {
  const type = worksheetType.value;
  weakLetterField.classList.toggle('hidden', type !== 'weak');
  squareSizeField.classList.toggle('hidden', type !== 'square');
  if (type === 'weak' && !weakLetters.value && lastAnalysis?.weakCharacters?.length) weakLetters.value = lastAnalysis.weakCharacters.join('、 ');
  worksheetText.disabled = type === 'diagnostic' || type === 'weak' || worksheetPromptSelect.value !== 'custom';
  worksheetPreview.innerHTML = buildWorksheetHTML();
}

document.querySelector('#openWorksheet').addEventListener('click', () => {
  if (lastAnalysis?.weakCharacters?.length) weakLetters.value = lastAnalysis.weakCharacters.join('、 ');
  refreshWorksheet();
  worksheetDialog.showModal();
});
document.querySelector('#printWeakWorksheet').addEventListener('click', () => {
  if (!lastAnalysis?.weakCharacters?.length) return showToast('먼저 글씨를 분석해 어려운 글자를 찾아주세요.');
  worksheetType.value = 'weak';
  weakLetters.value = lastAnalysis.weakCharacters.join('、 ');
  refreshWorksheet();
  worksheetDialog.showModal();
});
worksheetType.addEventListener('change', refreshWorksheet);
squareSizeSelect.addEventListener('change', refreshWorksheet);
weakLetters.addEventListener('input', refreshWorksheet);
worksheetPromptSelect.addEventListener('change', () => {
  worksheetText.value = worksheetPromptSelect.value === 'custom' ? '' : (practiceContents[worksheetPromptSelect.value]?.text || '');
  refreshWorksheet();
});
worksheetText.addEventListener('input', () => {
  const selectedText = practiceContents[worksheetPromptSelect.value]?.text;
  if (worksheetText.value !== selectedText) worksheetPromptSelect.value = 'custom';
  refreshWorksheet();
});
document.querySelector('#printWorksheet').addEventListener('click', () => {
  document.querySelector('#printStage').innerHTML = buildWorksheetHTML({ forPrint: true });
  window.print();
});

function buildReportHTML() {
  const entry = analysisHistory[0] || lastAnalysis;
  const average = analysisHistory.length
    ? Math.round(analysisHistory.reduce((sum, item) => sum + (Number.isFinite(item.confidence) ? item.confidence : 0), 0) / analysisHistory.length)
    : null;
  const weak = [...new Set(analysisHistory.flatMap((item) => item.weakCharacters || []))].slice(0, 10);
  const tabletEntries = analysisHistory.filter((item) => item.mode === '태블릿 연습').slice(0, 5);
  const timestamp = entry ? new Date(entry.createdAt).toLocaleString('ko-KR', { dateStyle: 'long', timeStyle: 'short' }) : new Date().toLocaleDateString('ko-KR');
  const tabletMarkup = tabletEntries.length
    ? tabletEntries.map((item) => `<article class="report-tablet-entry"><div class="report-tablet-entry-head"><b>${new Date(item.createdAt).toLocaleString('ko-KR', { dateStyle: 'short', timeStyle: 'short' })} · 태블릿 ${item.tabletPage || 1}쪽</b><span>OCR ${item.confidence ?? '—'}${item.confidence == null ? '' : '%'}</span></div><p><b>따라 쓴 글</b> ${escapeHTML(item.targetText || '연습 글 정보 없음')}</p><p><b>읽힌 글</b> ${escapeHTML(item.tabletOcrText || item.text || '글자를 읽지 못했어요.')}</p><div class="report-tablet-metrics"><span>칸 안쪽 획 ${item.tabletBoundaryPercent ?? '—'}%</span><span>목표 칸 채움 ${item.tabletExpectedCellsFilled ? `${item.tabletExpectedCellsFilled}%` : '—'}</span><span>목표 글 일치 ${item.targetMatchPercent ?? '—'}%</span></div>${item.writingImage ? `<img class="report-tablet-image" src="${item.writingImage}" alt="태블릿 연습 필기 이미지" />` : ''}</article>`).join('')
    : '<p>태블릿 연습을 마치고 OCR 검사를 하면 쓴 글씨와 검사 결과가 여기에 기록됩니다.</p>';
  return `<div class="${document.querySelector('#printStage').innerHTML ? 'print-report' : ''}"><div class="report-cover"><span class="report-overline">TTOBAK TTOBAK · WRITING REPORT</span><h3>나의 글씨 연습 결과</h3><p>작성일 ${timestamp} · 연습 기록 ${analysisHistory.length}회</p></div><div class="report-stats"><div class="report-stat"><span>최근 읽힘 인식률</span><b>${entry?.confidence ?? '—'}${entry?.confidence == null ? '' : '%'}</b></div><div class="report-stat"><span>누적 분석 횟수</span><b>${analysisHistory.length}회</b></div><div class="report-stat"><span>연습이 필요한 글자</span><b>${weak.length}개</b></div></div><section class="report-section"><h4>최근 글씨 읽기 결과${entry?.mode === '태블릿 연습' ? ' · 태블릿' : ''}</h4><p>${escapeHTML(entry?.text || '아직 분석한 글씨가 없어요. 글씨를 분석하면 결과가 여기에 기록됩니다.')}</p></section><section class="report-section"><h4>맞춤법·문장 피드백</h4><p>${escapeHTML(entry?.spelling || '아직 맞춤법 피드백이 없습니다.')}</p></section><section class="report-section"><h4>태블릿 연습 결과 및 필기 이미지</h4>${tabletMarkup}</section><section class="report-section"><h4>다시 연습해 볼 글자</h4><p>${weak.length ? weak.map(escapeHTML).join('　') : '분석 결과가 쌓이면 연습할 글자를 모아 보여드려요.'}</p></section><section class="report-section"><h4>연습 기록</h4><ul>${analysisHistory.slice(0, 8).map((item) => `<li>${new Date(item.createdAt).toLocaleDateString('ko-KR')} · ${item.mode === '태블릿 연습' ? '태블릿 연습' : 'OCR 분석'} · ${escapeHTML(item.text || '인식된 글자 없음')} · 인식률 ${item.confidence ?? '측정 불가'}${item.confidence == null ? '' : '%'}</li>`).join('') || '<li>아직 기록이 없습니다.</li>'}</ul></section><p class="report-note">인식률은 OCR이 글씨를 읽은 정도이며, 글씨 모양이나 맞춤법 전체를 평가하는 공인 점수가 아닙니다. 태블릿 칸 안쪽 비율과 목표 글자 일치율도 참고값입니다.</p></div>`;
}

function refreshReport() {
  document.querySelector('#reportPreview').innerHTML = buildReportHTML();
}
document.querySelector('#openReport').addEventListener('click', () => {
  refreshReport();
  document.querySelector('#reportDialog').showModal();
});
document.querySelector('#printReport').addEventListener('click', () => {
  document.querySelector('#printStage').innerHTML = `<div class="print-page print-report">${buildReportHTML()}</div>`;
  window.print();
});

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
      loadImage(new File([blob], sampleFiles[id], { type: 'image/png' }));
      document.querySelector('#practicePrompt').textContent = sampleSentences[id];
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
      const prepared = await prepareOcrImage(source);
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

let resizeTimer;
window.addEventListener('resize', () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => resizeCanvas(true), 100);
});
resizeCanvas(false);
worksheetText.value = practiceContents[worksheetPromptSelect.value]?.text || '봄이 오면 꽃이 핍니다.';
refreshWorksheet();
