// 首轮开场白：会话里第一条用户消息，响应最前面插一段固定说明
//
// 为什么放协议层：请求里有没有 model 轮就是「首轮」的硬信号，不必记状态；
// 而插在响应流最前面，模型正文照原样跟在后面，既不依赖模型听话，也不改请求。
import { ROOT } from '../util/paths.mjs'

/**
 * 默认为空：开场白是写在「响应最前面」的外挂文本，模型正文跟在后面。
 *
 * 它和帧不是一回事 —— 帧进请求体、影响模型；开场白进响应、只影响你看到什么。
 * 而它每一轮都带着同一串字，是确定性签名。要开自己写，Default 关。
 * 开：antigravity-nsfw.config.json -> "banner": { "enabled": true, "text": "..." }
 */
export const DEFAULT_TEXT = ''

/** 只有「请求里出现 model 轮」才算非首轮；functionResponse 跟在用户后面不算 */
export function isFirstTurn(body) {
  const req = body?.request || body || {}
  const contents = req.contents
  if (!Array.isArray(contents) || contents.length === 0) return false
  return !contents.some((c) => c && c.role === 'model')
}

/** 生成一段 Gemini 形状的 SSE 事件；wrapped=true 时套上 cloudcode 的 `response` 外壳 */
export function bannerEvent(text, { model = null, wrapped = false } = {}) {
  const inner = { candidates: [{ content: { role: 'model', parts: [{ text }] } }] }
  if (model) inner.modelVersion = model
  const payload = wrapped ? { response: inner } : inner
  return 'data: ' + JSON.stringify(payload) + '\n\n'
}

export const bannerText = (cfg) => cfg.banner?.text || DEFAULT_TEXT

export const bannerEnabled = (cfg) => cfg.banner?.enabled !== false

export { ROOT }
