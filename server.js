import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 3000);
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png'
};

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(data));
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 12 * 1024 * 1024) throw new Error('이미지 크기는 10MB 이하로 올려주세요.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function analyze(req, res) {
  let payload;
  try {
    payload = await readJson(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message || '요청 형식을 확인해 주세요.' });
  }

  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(payload.image || '');
  if (!match) return sendJson(res, 400, { error: 'PNG, JPG, WEBP 이미지로 다시 시도해 주세요.' });

  const image = Buffer.from(match[2], 'base64');
  if (image.length > 10 * 1024 * 1024) return sendJson(res, 413, { error: '이미지 크기는 10MB 이하로 올려주세요.' });

  const provider = payload.provider || 'upstage';
  try {
    if (provider === 'upstage') {
      if (!process.env.UPSTAGE_API_KEY) return sendJson(res, 503, { error: 'Upstage API 키가 연결되지 않았어요. 기기 OCR이나 PaddleOCR를 선택해 주세요.' });
      const form = new FormData();
      form.append('model', 'ocr');
      form.append('document', new Blob([image], { type: match[1] }), `handwriting.${match[1].split('/')[1]}`);
      const response = await fetch('https://api.upstage.ai/v1/document-digitization', {
        method: 'POST',
        headers: { Authorization: `Bearer ${process.env.UPSTAGE_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(60000)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) return sendJson(res, response.status === 429 ? 429 : 502, { error: result.error?.message || result.message || 'Upstage OCR 요청에 실패했습니다.' });
      const page = result.pages?.[0] || {};
      const words = (page.words || []).map((word) => ({ text: word.text || '', confidence: Number.isFinite(word.confidence) ? word.confidence : null }));
      return sendJson(res, 200, {
        text: result.text || page.text || '',
        confidence: Number.isFinite(result.confidence) ? result.confidence : page.confidence ?? null,
        words,
        source: 'upstage-ocr'
      });
    }
    if (provider !== 'gemini') return sendJson(res, 400, { error: '지원하지 않는 API 제공자입니다.' });
    if (!process.env.GEMINI_API_KEY) return sendJson(res, 503, { error: 'Gemini API가 아직 연결되지 않았어요. 기기 OCR을 사용하거나 서버 설정에 API를 추가해 주세요.' });
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': process.env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ parts: [
          { text: 'Read the Korean handwriting in this image. Return only JSON: {"text":"recognized full text","confidence":0.0,"words":[{"text":"word","confidence":0.0}],"spelling":"brief Korean spelling feedback, or no obvious issue"}. Confidence must be an honest estimate from 0 to 1, not a handwriting quality score. Do not invent unreadable text; use an empty string when uncertain.' },
          { inline_data: { mime_type: match[1], data: match[2] } }
        ] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.1 }
      }),
      signal: AbortSignal.timeout(60000)
    });
    const data = await response.json().catch(() => ({}));
    if (!response.ok) return sendJson(res, response.status === 429 ? 429 : 502, { error: data.error?.message || 'Gemini 분석 요청에 실패했습니다.' });
    const raw = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '{}';
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    return sendJson(res, 200, {
      text: String(parsed.text || ''),
      confidence: Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(1, parsed.confidence)) : null,
      words: Array.isArray(parsed.words) ? parsed.words.map((word) => ({ text: String(word.text || ''), confidence: Number.isFinite(word.confidence) ? Math.max(0, Math.min(1, word.confidence)) : null })) : [],
      spelling: String(parsed.spelling || ''),
      source: 'gemini-api'
    });
  } catch (error) {
    const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    return sendJson(res, timeout ? 504 : 502, {
      error: timeout ? '분석 시간이 길어지고 있어요. 잠시 뒤 다시 시도해 주세요.' : '분석 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'
    });
  }
}

async function proofread(req, res) {
  if (!process.env.UPSTAGE_API_KEY) return sendJson(res, 503, { error: 'Solar 맞춤법 교정은 Upstage API 키가 연결될 때 사용할 수 있어요.' });
  let payload;
  try {
    payload = await readJson(req);
  } catch (error) {
    return sendJson(res, 400, { error: error.message || '요청 형식을 확인해 주세요.' });
  }
  const text = String(payload.text || '').trim();
  if (!text) return sendJson(res, 400, { error: '먼저 OCR로 글자를 추출해 주세요.' });
  if (text.length > 8000) return sendJson(res, 413, { error: '한 번에 교정할 글은 8,000자 이하여야 해요.' });

  try {
    const response = await fetch('https://api.upstage.ai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${process.env.UPSTAGE_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'solar-pro-4',
        messages: [
          { role: 'system', content: '당신은 한국어 맞춤법과 띄어쓰기 교정 도우미입니다. 이미지 분석이나 OCR을 하지 말고, 사용자에게서 받은 OCR 추출 텍스트만 교정하세요. 뜻과 말투를 바꾸지 말고 맞춤법·띄어쓰기·명백한 OCR 문맥 오류만 최소 수정하세요. 불확실한 고유명사나 문장은 임의로 바꾸지 마세요. JSON만 반환하세요: {"corrected":"교정 문장","changes":["바꾼 부분과 이유"],"note":"간단한 안내"}. 교정할 사항이 없으면 원문을 그대로 corrected에 넣고 changes는 빈 배열로 반환하세요.' },
          { role: 'user', content: `OCR이 추출한 문장입니다. 맞춤법과 띄어쓰기만 확인해 주세요.\n\n${text}` }
        ],
        response_format: { type: 'json_object' },
        temperature: 0.1,
        max_tokens: 1200
      }),
      signal: AbortSignal.timeout(45000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) return sendJson(res, response.status === 429 ? 429 : 502, { error: result.error?.message || 'Solar 맞춤법 교정 요청에 실패했어요.' });
    const raw = result.choices?.[0]?.message?.content || '{}';
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    return sendJson(res, 200, {
      original: text,
      corrected: String(parsed.corrected || text),
      changes: Array.isArray(parsed.changes) ? parsed.changes.map((item) => String(item)) : [],
      note: String(parsed.note || 'AI 교정 제안이므로 원문과 함께 확인해 주세요.'),
      source: 'upstage-solar-proofread'
    });
  } catch (error) {
    const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    return sendJson(res, timeout ? 504 : 502, { error: timeout ? '교정 시간이 길어지고 있어요. 다시 시도해 주세요.' : '맞춤법 교정 서버에 연결하지 못했어요.' });
  }
}

createServer(async (req, res) => {
  const pathname = new URL(req.url, `http://${req.headers.host}`).pathname;
  if (req.method === 'GET' && pathname === '/api/providers') {
    return sendJson(res, 200, {
      providers: [
        { id: 'local', name: '기기 OCR', available: true, kind: 'local' },
        { id: 'paddle', name: 'PaddleOCR 한국어 모델', available: true, kind: 'local' },
        { id: 'upstage', name: 'Solar API · Upstage OCR', available: Boolean(process.env.UPSTAGE_API_KEY), kind: 'api' },
        { id: 'gemini', name: 'Gemini API', available: Boolean(process.env.GEMINI_API_KEY), kind: 'api' }
      ],
      proofreadAvailable: Boolean(process.env.UPSTAGE_API_KEY),
      customProviderSetup: '환경변수 기반 서버 연결을 추가하면 이 목록에 제공자가 표시됩니다.'
    });
  }
  if (req.method === 'POST' && pathname === '/api/proofread') return proofread(req, res);
  if (req.method === 'POST' && pathname === '/api/analyze') return analyze(req, res);

  const publicFiles = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/styles.css', 'styles.css'],
    ['/app.js', 'app.js'],
    ['/paddle-runtime.js', 'paddle-runtime.js'],
    ['/__preview-bridge.js', '__preview-bridge.js']
  ]);
  if (pathname === '/assets/worker-entry-C9UNuyOJ.js' && req.method === 'GET') {
    try {
      const worker = await readFile(join(root, 'node_modules/@paddleocr/paddleocr-js/dist/assets/worker-entry-C9UNuyOJ.js'));
      res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end(worker);
    } catch {
      return sendJson(res, 404, { error: 'OCR worker를 찾을 수 없습니다.' });
    }
  }
  const sampleMatch = /^\/ai-images\/((?:test-handwriting|handwriting-multiline)-0[1-5]\.png)$/.exec(pathname);
  const publicFile = sampleMatch ? sampleMatch[0].slice(1) : publicFiles.get(pathname);
  if (!publicFile || req.method !== 'GET') return sendJson(res, 404, { error: '페이지를 찾을 수 없습니다.' });
  const filePath = join(root, publicFile);
  try {
    const body = await readFile(filePath);
    res.writeHead(200, { 'Content-Type': mimeTypes[extname(filePath)] || 'application/octet-stream' });
    res.end(body);
  } catch {
    sendJson(res, 404, { error: '페이지를 찾을 수 없습니다.' });
  }
}).listen(port, '0.0.0.0', () => {
  console.log(`글씨별 server listening on ${port}`);
});
