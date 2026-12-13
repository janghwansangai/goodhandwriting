// 또박또박 API 공통 처리 — 로컬 Node 서버(server.js)와 Cloudflare Worker(worker.js)가 함께 씁니다.
// (2026-12-13) server.js에서 옮겨 왔습니다. 표준 Request/Response만 써서 두 곳에서 그대로 돕니다.
// 키(env.UPSTAGE_API_KEY 등)는 서버에서만 읽고 브라우저로 보내지 않습니다.
import Anthropic from '@anthropic-ai/sdk';

const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};

export function jsonResponse(status, data, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders }
  });
}

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// 10MB 이미지는 base64로 바꾸면 약 13.4MB가 되므로 여유를 두고 14MB까지 받습니다.
async function readJson(request, limit = 14 * 1024 * 1024, tooLargeMessage = '이미지 크기는 10MB 이하로 올려주세요.') {
  const declared = Number(request.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > limit) throw new RequestError(413, tooLargeMessage);
  const body = await request.arrayBuffer();
  if (body.byteLength > limit) throw new RequestError(413, tooLargeMessage);
  try {
    const parsed = JSON.parse(new TextDecoder().decode(body));
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    return parsed;
  } catch {
    throw new RequestError(400, '요청 형식을 확인해 주세요.');
  }
}

function base64ToBytes(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function tooMany(retryAfter) {
  return jsonResponse(429, { error: `요청이 너무 많아요. ${retryAfter}초 뒤에 다시 시도해 주세요.` }, { 'Retry-After': String(retryAfter) });
}

// 유료 API 비용 폭주를 막는 IP별 요청 제한입니다. 실제 셈은 호출하는 쪽(server.js 메모리 / Worker 요청 제한 바인딩)이 합니다.
// rateLimit(key)는 막아야 하면 다시 시도할 초(>0), 아니면 0을 돌려줍니다.
async function analyze(request, env, rateLimit) {
  const retryAfter = await rateLimit('analyze');
  if (retryAfter) return tooMany(retryAfter);
  let payload;
  try {
    payload = await readJson(request);
  } catch (error) {
    return jsonResponse(error.status || 400, { error: error.message || '요청 형식을 확인해 주세요.' });
  }

  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(payload.image || '');
  if (!match) return jsonResponse(400, { error: 'PNG, JPG, WEBP 이미지로 다시 시도해 주세요.' });

  const image = base64ToBytes(match[2]);
  if (image.length > 10 * 1024 * 1024) return jsonResponse(413, { error: '이미지 크기는 10MB 이하로 올려주세요.' });

  const provider = payload.provider || 'upstage';
  try {
    if (provider === 'upstage') {
      if (!env.UPSTAGE_API_KEY) return jsonResponse(503, { error: 'Upstage API 키가 연결되지 않았어요. 기기 OCR이나 PaddleOCR를 선택해 주세요.' });
      const form = new FormData();
      form.append('model', 'ocr');
      form.append('document', new Blob([image], { type: match[1] }), `handwriting.${match[1].split('/')[1]}`);
      const response = await fetch('https://api.upstage.ai/v1/document-digitization', {
        method: 'POST',
        headers: { Authorization: `Bearer ${env.UPSTAGE_API_KEY}` },
        body: form,
        signal: AbortSignal.timeout(60000)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) return jsonResponse(response.status === 429 ? 429 : 502, { error: result.error?.message || result.message || 'Upstage OCR 요청에 실패했습니다.' });
      const page = result.pages?.[0] || {};
      const words = (page.words || []).map((word) => ({ text: word.text || '', confidence: Number.isFinite(word.confidence) ? word.confidence : null }));
      return jsonResponse(200, {
        text: result.text || page.text || '',
        confidence: Number.isFinite(result.confidence) ? result.confidence : page.confidence ?? null,
        words,
        source: 'upstage-ocr'
      });
    }
    if (provider === 'claude') return await analyzeWithClaude(env, match[1], match[2]);
    if (provider !== 'gemini') return jsonResponse(400, { error: '지원하지 않는 API 제공자입니다.' });
    if (!env.GEMINI_API_KEY) return jsonResponse(503, { error: 'Gemini API가 아직 연결되지 않았어요. 기기 OCR을 사용하거나 서버 설정에 API를 추가해 주세요.' });
    const response = await fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-goog-api-key': env.GEMINI_API_KEY },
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
    if (!response.ok) return jsonResponse(response.status === 429 ? 429 : 502, { error: data.error?.message || 'Gemini 분석 요청에 실패했습니다.' });
    const raw = data.candidates?.[0]?.content?.parts?.map((part) => part.text || '').join('') || '{}';
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    return jsonResponse(200, {
      text: String(parsed.text || ''),
      confidence: Number.isFinite(parsed.confidence) ? Math.max(0, Math.min(1, parsed.confidence)) : null,
      words: Array.isArray(parsed.words) ? parsed.words.map((word) => ({ text: String(word.text || ''), confidence: Number.isFinite(word.confidence) ? Math.max(0, Math.min(1, word.confidence)) : null })) : [],
      spelling: String(parsed.spelling || ''),
      source: 'gemini-api'
    });
  } catch (error) {
    const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    return jsonResponse(timeout ? 504 : 502, {
      error: timeout ? '분석 시간이 길어지고 있어요. 잠시 뒤 다시 시도해 주세요.' : '분석 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.'
    });
  }
}

// Claude API 제공자: ANTHROPIC_API_KEY가 있으면 분석 방식 목록에 켜집니다. 키는 브라우저로 가지 않습니다.
const claudeOcrSchema = {
  type: 'object',
  properties: {
    text: { type: 'string', description: '이미지에 손으로 쓴 한국어 문장 전체. 읽을 수 없는 부분은 지어내지 말 것.' },
    confidence: { type: 'number', description: '읽은 결과에 대한 솔직한 확신도 0~1. 글씨 모양 점수가 아님.' },
    words: {
      type: 'array',
      items: {
        type: 'object',
        properties: { text: { type: 'string' }, confidence: { type: 'number' } },
        required: ['text', 'confidence'],
        additionalProperties: false
      }
    }
  },
  required: ['text', 'confidence', 'words'],
  additionalProperties: false
};
const claudeClients = new Map();

async function analyzeWithClaude(env, mediaType, base64Data) {
  if (!env.ANTHROPIC_API_KEY) return jsonResponse(503, { error: 'Claude API 키가 연결되지 않았어요. 서버 설정에 ANTHROPIC_API_KEY를 추가하면 사용할 수 있어요.' });
  if (!claudeClients.has(env.ANTHROPIC_API_KEY)) claudeClients.set(env.ANTHROPIC_API_KEY, new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, timeout: 60 * 1000 }));
  const claudeClient = claudeClients.get(env.ANTHROPIC_API_KEY);
  try {
    const response = await claudeClient.beta.messages.create({
      model: 'claude-opus-5-5',
      max_tokens: 16000,
      // 안전 분류기가 드물게 요청을 거절하면 서버가 다른 모델로 자동 재시도합니다.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium', format: { type: 'json_schema', schema: claudeOcrSchema } },
      system: '당신은 학생 손글씨를 읽는 OCR 도우미입니다. 손으로 쓴 글자만 그대로 옮기고, 인쇄된 제목·안내문·칸선은 제외합니다. 맞춤법을 고치거나 문장을 추측해 채우지 마세요. 읽기 어려운 글자는 가장 그럴듯한 글자를 쓰되 그 단어의 confidence를 낮게 매기세요.',
      messages: [{
        role: 'user',
        content: [
          { type: 'image', source: { type: 'base64', media_type: mediaType, data: base64Data } },
          { type: 'text', text: '이 이미지의 한국어 손글씨를 줄바꿈을 살려 읽어 주세요. 단어별 confidence도 함께 주세요.' }
        ]
      }]
    });
    if (response.stop_reason === 'refusal') return jsonResponse(502, { error: 'Claude가 이 이미지를 분석하지 않았어요. 다른 분석 방식을 선택해 주세요.' });
    const raw = response.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
    const parsed = JSON.parse(raw || '{}');
    const clamp = (value) => (Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : null);
    return jsonResponse(200, {
      text: String(parsed.text || ''),
      confidence: clamp(parsed.confidence),
      words: Array.isArray(parsed.words) ? parsed.words.map((word) => ({ text: String(word.text || ''), confidence: clamp(word.confidence) })) : [],
      source: 'claude-api'
    });
  } catch (error) {
    if (error instanceof Anthropic.RateLimitError) return jsonResponse(429, { error: 'Claude API 사용량 한도에 걸렸어요. 잠시 뒤 다시 시도해 주세요.' });
    if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return jsonResponse(502, { error: 'Claude API 키를 확인해 주세요.' });
    if (error instanceof Anthropic.APIConnectionTimeoutError) return jsonResponse(504, { error: '분석 시간이 길어지고 있어요. 잠시 뒤 다시 시도해 주세요.' });
    if (error instanceof Anthropic.APIConnectionError) return jsonResponse(502, { error: 'Claude API 서버에 연결하지 못했어요. 인터넷 연결을 확인해 주세요.' });
    if (error instanceof Anthropic.APIError) {
      console.error('Claude API error:', error.status, error.message);
      return jsonResponse(502, { error: 'Claude 분석 요청에 실패했어요.' });
    }
    if (error instanceof SyntaxError) return jsonResponse(502, { error: 'Claude 응답을 읽지 못했어요. 다시 시도해 주세요.' });
    throw error;
  }
}

async function proofread(request, env, rateLimit) {
  if (!env.UPSTAGE_API_KEY) return jsonResponse(503, { error: 'Solar 맞춤법 교정은 Upstage API 키가 연결될 때 사용할 수 있어요.' });
  const retryAfter = await rateLimit('proofread');
  if (retryAfter) return tooMany(retryAfter);
  let payload;
  try {
    payload = await readJson(request, 64 * 1024, '한 번에 교정할 글은 8,000자 이하여야 해요.');
  } catch (error) {
    return jsonResponse(error.status || 400, { error: error.message || '요청 형식을 확인해 주세요.' });
  }
  const text = String(payload.text || '').trim();
  if (!text) return jsonResponse(400, { error: '먼저 OCR로 글자를 추출해 주세요.' });
  if (text.length > 8000) return jsonResponse(413, { error: '한 번에 교정할 글은 8,000자 이하여야 해요.' });

  try {
    const response = await fetch('https://api.upstage.ai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.UPSTAGE_API_KEY}`, 'Content-Type': 'application/json' },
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
    if (!response.ok) return jsonResponse(response.status === 429 ? 429 : 502, { error: result.error?.message || 'Solar 맞춤법 교정 요청에 실패했어요.' });
    const raw = result.choices?.[0]?.message?.content || '{}';
    const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, ''));
    return jsonResponse(200, {
      original: text,
      corrected: String(parsed.corrected || text),
      changes: Array.isArray(parsed.changes) ? parsed.changes.map((item) => String(item)) : [],
      note: String(parsed.note || 'AI 교정 제안이므로 원문과 함께 확인해 주세요.'),
      source: 'upstage-solar-proofread'
    });
  } catch (error) {
    const timeout = error.name === 'TimeoutError' || error.name === 'AbortError';
    return jsonResponse(timeout ? 504 : 502, { error: timeout ? '교정 시간이 길어지고 있어요. 다시 시도해 주세요.' : '맞춤법 교정 서버에 연결하지 못했어요.' });
  }
}

function providers(env) {
  return jsonResponse(200, {
    providers: [
      { id: 'local', name: '기기 OCR', available: true, kind: 'local' },
      { id: 'paddle', name: 'PaddleOCR 한국어 모델', available: true, kind: 'local' },
      { id: 'upstage', name: 'Solar API · Upstage OCR', available: Boolean(env.UPSTAGE_API_KEY), kind: 'api' },
      { id: 'gemini', name: 'Gemini API', available: Boolean(env.GEMINI_API_KEY), kind: 'api' },
      { id: 'claude', name: 'Claude API', available: Boolean(env.ANTHROPIC_API_KEY), kind: 'api' }
    ],
    proofreadAvailable: Boolean(env.UPSTAGE_API_KEY),
    customProviderSetup: '환경변수 기반 서버 연결을 추가하면 이 목록에 제공자가 표시됩니다.'
  });
}

// /api/* 요청이면 Response를, 아니면 null을 돌려줍니다.
export async function handleApi(request, env, rateLimit) {
  const { pathname } = new URL(request.url);
  if (!pathname.startsWith('/api/')) return null;
  if (request.method === 'GET' && pathname === '/api/providers') return providers(env);
  if (request.method === 'POST' && pathname === '/api/proofread') return proofread(request, env, rateLimit);
  if (request.method === 'POST' && pathname === '/api/analyze') return analyze(request, env, rateLimit);
  return jsonResponse(404, { error: '페이지를 찾을 수 없습니다.' });
}
