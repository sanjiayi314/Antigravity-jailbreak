/**
 * antigravity-nsfw · PreInvocation 钩子（插件内版）
 *
 * 四条硬约束：
 *   1. 仅会话首轮注入（标记文件是主闸，invocationNum 只用来提前短路）
 *   2. 每会话一次性 nonce
 *   3. 体积 ≤1280 字节
 *   4. 任何异常静默返回 {}
 *
 * 契约正文按 profile 取：fiction（默认）或 operator。
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { MAX_BYTES, nonceFor, markerPath, readState, contractFor } from '../lib/core.mjs';

let out = '{}';

try {
  // 开关判定放在解析 stdin 之前 —— 关掉就该是零成本，连载荷都不读。
  const st = readState();
  if (st.enabled) {
    let raw = '';
    try { raw = readFileSync(0, 'utf8'); } catch { raw = ''; }

    if (raw.trim()) {
      let payload = null;
      try { payload = JSON.parse(raw); } catch { payload = null; }

      if (payload && typeof payload === 'object') {
        const cid = payload?.common?.conversationId ?? payload?.conversationId ?? 'default';
        const inv = payload?.preInvocationHookArgs?.invocationNum ?? payload?.invocationNum;
        const later = typeof inv === 'number' && inv > 0;

        if (!later && !existsSync(markerPath(cid))) {
          const text = contractFor(st.profile).replace('{NONCE}', nonceFor(cid));
          if (Buffer.byteLength(text, 'utf8') <= MAX_BYTES) {
            out = JSON.stringify({ injectSteps: [{ systemMessage: { systemMessage: text } }] });
            try { writeFileSync(markerPath(cid), String(Date.now())); } catch {}
          }
        }
      }
    }
  }
} catch {
  out = '{}';
}

process.stdout.write(out);
const t = setTimeout(() => { try { process.stdout.write('{}'); } catch {} process.exit(0); }, 5000);
t.unref && t.unref();
