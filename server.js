import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleApi } from './api-core.js';

// 로컬 개발·자체 서버용. API 처리는 api-core.js(Cloudflare Worker와 공용)에 있고, 여기서는 정적 파일과 요청 제한만 맡습니다.
const root = fileURLToPath(new URL('.', import.meta.url));
const port = Number(process.env.PORT || 3000);
const mimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.tar': 'application/x-tar'
};
const securityHeaders = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin'
};

function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, { ...securityHeaders, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extraHeaders });
  res.end(JSON.stringify(data));
}

// 유료 API(Upstage·Gemini) 비용 폭주를 막는 IP별 요청 제한입니다. 서버 한 대 기준의 메모리 방식이라
// 여러 대로 늘리면 Redis 같은 공용 저장소로 옮겨야 합니다.
// 학교처럼 여러 학생이 공인 IP 하나를 함께 쓰면 한도를 나눠 쓰게 되므로 API_RATE_LIMIT_PER_MIN으로 조절합니다.
const apiRateLimit = Math.max(1, Number(process.env.API_RATE_LIMIT_PER_MIN) || 60);
const rateBuckets = new Map();
function clientIp(req) {
  const remote = req.socket.remoteAddress || 'unknown';
  const forwarded = String(req.headers['x-forwarded-for'] || '').split(',').map((part) => part.trim()).filter(Boolean);
  // 내부망 프록시 뒤에 있을 때만 프록시가 덧붙인 맨 뒤 주소를 믿습니다. 맨 앞 값은 사용자가 조작할 수 있습니다.
  const behindProxy = /^(::1$|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|::ffff:(127|10|192\.168)\.|f[cd])/i.test(remote);
  return behindProxy && forwarded.length ? forwarded[forwarded.length - 1] : remote;
}
function rateLimited(req, key, limit, windowMs) {
  const ip = clientIp(req);
  const now = Date.now();
  const bucketKey = `${key}:${ip}`;
  const bucket = rateBuckets.get(bucketKey);
  if (!bucket || now - bucket.start >= windowMs) {
    rateBuckets.set(bucketKey, { start: now, count: 1 });
    return 0;
  }
  bucket.count += 1;
  return bucket.count > limit ? Math.ceil((bucket.start + windowMs - now) / 1000) : 0;
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of rateBuckets) if (now - bucket.start > 10 * 60 * 1000) rateBuckets.delete(key);
}, 5 * 60 * 1000).unref();


// Node 요청을 표준 Request로 바꿉니다. 본문은 읽는 도중 15MB를 넘으면 멈춰 메모리 폭주를 막습니다.
const MAX_BODY = 15 * 1024 * 1024;
async function toWebRequest(req) {
  const url = new URL(req.url || '/', 'http://localhost');
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) if (typeof value === 'string') headers.set(name, value);
  if (req.method === 'GET' || req.method === 'HEAD') return new Request(url, { method: req.method, headers });
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) return null;
    chunks.push(chunk);
  }
  return new Request(url, { method: req.method, headers, body: Buffer.concat(chunks) });
}

async function sendResponse(res, response) {
  res.writeHead(response.status, Object.fromEntries(response.headers));
  res.end(Buffer.from(await response.arrayBuffer()));
}

const paddleAssetsDir = join(root, 'node_modules/@paddleocr/paddleocr-js/dist/assets');

async function handleRequest(req, res) {
  // Host 헤더가 비었거나 이상해도 서버가 멈추지 않도록 고정 기준 주소로 경로만 읽습니다.
  let pathname;
  try {
    pathname = new URL(req.url || '/', 'http://localhost').pathname;
  } catch {
    return sendJson(res, 400, { error: '잘못된 주소입니다.' });
  }
  if (pathname.startsWith('/api/')) {
    const request = await toWebRequest(req);
    if (!request) return sendJson(res, 413, { error: '이미지 크기는 10MB 이하로 올려주세요.' });
    const env = process.env;
    return sendResponse(res, await handleApi(request, env, (key) => rateLimited(req, key, apiRateLimit, 60 * 1000)));
  }

  const publicFiles = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/styles.css', 'styles.css'],
    ['/worksheet.css', 'worksheet.css'],
    ['/korean-check.js', 'korean-check.js'],
    ['/ink-guard.js', 'ink-guard.js'],
    ['/pdf-export.js', 'pdf-export.js'],
    ['/qr-code.js', 'qr-code.js'],
    ['/app.js', 'app.js'],
    ['/challenge.js', 'challenge.js'],
    ['/worksheet-scan.js', 'worksheet-scan.js'],
    ['/paddle-runtime.js', 'paddle-runtime.js']
  ]);
  // PaddleOCR worker 파일 이름의 해시는 패키지 버전마다 바뀔 수 있어 패턴으로 받습니다. (패턴이라 경로 이탈 불가)
  const workerMatch = /^\/assets\/(worker-entry-[A-Za-z0-9_-]+\.js)$/.exec(pathname);
  if (workerMatch && req.method === 'GET') {
    try {
      const worker = await readFile(join(paddleAssetsDir, workerMatch[1]));
      res.writeHead(200, { ...securityHeaders, 'Content-Type': 'text/javascript; charset=utf-8' });
      return res.end(worker);
    } catch {
      return sendJson(res, 404, { error: 'OCR worker를 찾을 수 없습니다. npm install을 먼저 실행해 주세요.' });
    }
  }
  const sampleMatch = /^\/ai-images\/((?:test-handwriting|handwriting-multiline)-0[1-5]\.png)$/.exec(pathname);
  // PaddleOCR 모델(scripts/fetch-models.mjs로 받은 두 파일만). 파일 이름을 고정 목록으로 받아 경로 이탈이 없습니다.
  const modelMatch = /^\/models\/(PP-OCRv5_mobile_det_onnx_infer|korean_PP-OCRv5_mobile_rec_onnx_infer)\.tar$/.exec(pathname);
  const publicFile = sampleMatch || modelMatch ? pathname.slice(1) : publicFiles.get(pathname);
  if (!publicFile || req.method !== 'GET') return sendJson(res, 404, { error: '페이지를 찾을 수 없습니다.' });
  const filePath = join(root, publicFile);
  try {
    const body = await readFile(filePath);
    // 앱 파일을 고친 뒤 브라우저가 옛 파일을 계속 쓰지 않도록, 매번 바뀌었는지 확인하게 합니다(바뀌지 않았으면 캐시 사용).
    res.writeHead(200, { ...securityHeaders, 'Content-Type': mimeTypes[extname(filePath)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(body);
  } catch {
    sendJson(res, 404, { error: '페이지를 찾을 수 없습니다.' });
  }
}

createServer((req, res) => {
  handleRequest(req, res).catch((error) => {
    // 예상하지 못한 오류도 프로세스를 죽이지 않고 500으로 응답합니다. 스택은 서버 로그에만 남깁니다.
    console.error('request failed:', error);
    if (!res.headersSent) sendJson(res, 500, { error: '서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.' });
    else res.end();
  });
}).listen(port, '0.0.0.0', () => {
  console.log(`글씨별 server listening on ${port}`);
});
