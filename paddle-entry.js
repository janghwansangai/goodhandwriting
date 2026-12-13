import { PaddleOCR } from '@paddleocr/paddleocr-js';

const MODEL_BASE = 'https://paddle-model-ecology.bj.bcebos.com/paddlex/official_inference_model/paddle3.0.0';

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
