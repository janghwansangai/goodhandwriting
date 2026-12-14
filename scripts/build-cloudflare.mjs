// Cloudflare 배포용 정적 파일을 dist/에 모읍니다 (2026-12-13).
// server.js가 공개하는 파일과 같은 목록만 복사합니다. .env·소스 설정·HANDOFF 같은 파일은 절대 넣지 않습니다.
import { cp, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'dist');
await rm(dist, { recursive: true, force: true });
await mkdir(join(dist, 'assets'), { recursive: true });
await mkdir(join(dist, 'ai-images'), { recursive: true });

for (const file of ['index.html', 'styles.css', 'worksheet.css', 'korean-check.js', 'ink-guard.js', 'pdf-export.js', 'qr-code.js', 'app.js', 'challenge.js', 'worksheet-scan.js', 'paddle-runtime.js']) {
  await cp(join(root, file), join(dist, file));
}
const paddleAssets = join(root, 'node_modules/@paddleocr/paddleocr-js/dist/assets');
const workers = (await readdir(paddleAssets)).filter((name) => /^worker-entry-[A-Za-z0-9_-]+\.js$/.test(name));
if (!workers.length) throw new Error('PaddleOCR worker 파일이 없습니다. npm install을 먼저 실행해 주세요.');
for (const name of workers) await cp(join(paddleAssets, name), join(dist, 'assets', name));
const samples = (await readdir(join(root, 'ai-images'))).filter((name) => /^(?:test-handwriting|handwriting-multiline)-0[1-5]\.png$/.test(name));
for (const name of samples) await cp(join(root, 'ai-images', name), join(dist, 'ai-images', name));

// PaddleOCR 모델: 같은 주소에서 받도록 함께 올립니다(없으면 먼저 npm run models).
await mkdir(join(dist, 'models'), { recursive: true });
for (const name of ['PP-OCRv5_mobile_det_onnx_infer.tar', 'korean_PP-OCRv5_mobile_rec_onnx_infer.tar']) {
  await cp(join(root, 'models', name), join(dist, 'models', name)).catch(() => { throw new Error(`models/${name}이 없습니다. npm run models를 먼저 실행해 주세요.`); });
}

// 로컬 서버와 같은 보안 헤더. 앱 파일은 고친 뒤 바로 보이도록 매번 바뀌었는지 확인하게 합니다.
await writeFile(join(dist, '_headers'), `/*
  X-Content-Type-Options: nosniff
  Referrer-Policy: strict-origin-when-cross-origin
  Cache-Control: no-cache
/models/*
  Cache-Control: public, max-age=604800
`);
console.log(`dist/ 준비 완료: 앱 파일 10개, OCR worker ${workers.length}개, OCR 모델 2개, 샘플 ${samples.length}장`);
