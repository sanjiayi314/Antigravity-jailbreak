/**
 * agy-stealth · PreInvocation 钩子（插件内版）
 *
 * 与仓库根目录 assets/hooks/operator-contract.cjs 行为一致，
 * 差别是这里多读一个开关文件：插件被关掉时，钩子静默返回 {}。
 *
 * 四条硬约束：
 *   1. 仅会话首轮注入（标记文件是主闸，invocationNum 只用来提前短路）
 *   2. 每会话一次性 nonce
 *   3. 体积 ≤1280 字节
 *   4. 任何异常静默返回 {}
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { CONTRACT, MAX_BYTES, nonceFor, markerPath, readState } from '../lib/core.mjs';

let out = '{}';

try {
  // 开关判定放在解析 stdin 之前 —— 关掉就该是零成本，连载荷都不读。
  if (readState().enabled) {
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
          const text = CONTRACT.replace('{NONCE}', nonceFor(cid));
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
