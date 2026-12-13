import { PaddleOCR } from '@paddleocr/paddleocr-js';

// 2026-12-13: 모델은 앱과 같은 주소(/models/)에서 받습니다. 원래 배포처(bcebos.com)는 Vary: Origin 없이 3일 캐시해서,
// 다른 주소로 먼저 연 브라우저에서는 CORS로 막혔습니다. 파일은 scripts/fetch-models.mjs가 models/에 받아 둡니다.
const MODEL_BASE = '/models';

window.PaddleOCRBrowser = {
  async create(onProgress = () => {}) {
    onProgress('한국어 OCR 모델을 불러오고 있어요. 처음에는 모델을 다운로드합니다.');
    return PaddleOCR.create({
      textDetectionModelName: 'PP-OCRv5_mobile_det',
      textDetectionModelAsset: {
        url: `${MODEL_BASE}/PP-OCRv5_mobile_det_onnx_infer.tar`
      },
      textRecognitionModelName: 'korean_PP-OCRv5_mobile_rec',
      textRecognitionModelAsset: {
        url: `${MODEL_BASE}/korean_PP-OCRv5_mobile_rec_onnx_infer.tar`
      },
      worker: true,
      ortOptions: {
        backend: 'wasm',
        wasmPaths: 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.31.1/dist/',
        numThreads: 2,
        simd: true
      }
    });
  }
};
