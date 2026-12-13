// Cloudflare Worker 진입점 (2026-12-13). 정적 파일은 Workers 정적 자산(dist/)이 바로 내보내고,
// /api/* 요청만 여기로 옵니다(wrangler.jsonc의 run_worker_first). API 처리는 api-core.js를 그대로 씁니다.
// 키는 `wrangler secret put UPSTAGE_API_KEY`처럼 Cloudflare 비밀값으로 넣습니다. 코드·문서에 값을 쓰지 마세요.
import { handleApi, jsonResponse } from './api-core.js';

// 요청 제한: Cloudflare 요청 제한 바인딩(API_LIMITER, IP당 분당 60회)을 씁니다.
// 바인딩이 없으면(로컬 시험 등) 이 인스턴스 안에서만 세는 간단한 방식으로 대신합니다.
const fallbackBuckets = new Map();
function fallbackLimit(key, limit = 60, windowMs = 60 * 1000) {
  const now = Date.now();
  const bucket = fallbackBuckets.get(key);
  if (!bucket || now - bucket.start >= windowMs) {
    fallbackBuckets.set(key, { start: now, count: 1 });
    return 0;
  }
  bucket.count += 1;
  return bucket.count > limit ? Math.ceil((bucket.start + windowMs - now) / 1000) : 0;
}

export default {
  async fetch(request, env) {
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const rateLimit = async (key) => {
      if (env.API_LIMITER) {
        const { success } = await env.API_LIMITER.limit({ key: `${key}:${ip}` });
        return success ? 0 : 60;
      }
      return fallbackLimit(`${key}:${ip}`);
    };
    try {
      const response = await handleApi(request, env, rateLimit);
      if (response) return response;
      return env.ASSETS.fetch(request);
    } catch (error) {
      // 스택은 Cloudflare 로그에만 남기고 사용자에게는 짧은 안내만 보냅니다.
      console.error('request failed:', error);
      return jsonResponse(500, { error: '서버에서 문제가 생겼어요. 잠시 뒤 다시 시도해 주세요.' });
    }
  }
};
