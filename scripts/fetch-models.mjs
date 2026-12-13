// PaddleOCR 모델 2개를 공식 배포처에서 models/로 받아 둡니다(없을 때만). 앱은 /models/에서 이 파일을 읽습니다.
// 파일이 크고 다시 받을 수 있어 git에는 넣지 않습니다(.gitignore). (2026-12-13)
import { mkdir, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SOURCE = 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0';
export const MODEL_FILES = {
  'PP-OCRv5_mobile_det_onnx_infer.tar': 4843520,
  'korean_PP-OCRv5_mobile_rec_onnx_infer.tar': 13537280
};
const dir = join(fileURLToPath(new URL('..', import.meta.url)), 'models');
await mkdir(dir, { recursive: true });
for (const [name, size] of Object.entries(MODEL_FILES)) {
  const target = join(dir, name);
  const existing = await stat(target).catch(() => null);
  if (existing?.size === size) continue;
  const response = await fetch(`${SOURCE}/${name}`);
  if (!response.ok) throw new Error(`${name} 다운로드 실패: ${response.status}`);
  const body = Buffer.from(await response.arrayBuffer());
  if (body.length !== size) throw new Error(`${name} 크기가 예상(${size})과 달라요: ${body.length}`);
  await writeFile(target, body);
  console.log(`받음: models/${name} (${(size / 1048576).toFixed(1)}MB)`);
}
