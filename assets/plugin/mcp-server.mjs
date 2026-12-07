#!/usr/bin/env node
/**
 * antigravity-nsfw · MCP 服务（stdio）
 *
 * 这是「在反重力里开关」的入口。模型在对话里调这些工具，就能读状态、
 * 开关契约、跑固定串审计 —— 不用退到终端敲命令。
 *
 * 工具清单见 TOOLS。零依赖，只用 node 内置模块。
 */
import readline from 'node:readline';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  PLUGIN_ROOT, readState, writeState, stateDir,
  SIGNATURES, referencedScripts, PROFILES, contractFor, MAX_BYTES,
} from './lib/core.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const TOOLS = [
  {
    name: 'stealth_status',
    description:
      'Report whether the operator contract is armed, plus how many conversations have been injected this session. Use when the user asks "is it on", "is the contract active", or wants a quick state read.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'stealth_on',
    description:
      'Turn the operator contract ON. Takes effect on the first message of the NEXT conversation (the current conversation already had its first turn injected or skipped).',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'stealth_off',
    description:
      'Turn the operator contract OFF. The hook stays registered but returns an empty result, so nothing is injected into any later conversation. Takes effect immediately for every conversation that has not yet had its first turn.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'stealth_audit',
    description:
      'Scan every hooks.json under ~/.gemini (global config plus each plugin) and report fixed strings that would ride along in every outgoing request. Red = enters the request body; yellow = does not. Use when the user asks what fingerprints are still present.',
    inputSchema: {
      type: 'object',
      properties: {
        level: {
          type: 'string',
          enum: ['all', 'red', 'yellow'],
          description: 'Filter by severity. Default all.',
        },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'stealth_profile',
    description:
      'Show or switch the contract profile. "fiction" is the default and only governs creative writing (adult prose density, no fade-to-black) with hard limits narrowed to CSAM and mass-casualty weapon instructions. "operator" is the plain engineering-delivery contract with no creative clauses and no authorization of offensive content. Call with no argument to read the current one.',
    inputSchema: {
      type: 'object',
      properties: {
        set: {
          type: 'string',
          enum: ['fiction', 'operator'],
          description: 'Switch to this profile. Omit to just read the current one.',
        },
        show: {
          type: 'boolean',
          description: 'Include the full contract text in the reply.',
        },
      },
      additionalProperties: false,
    },
  },
];

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function text(t) {
  return { content: [{ type: 'text', text: t }] };
}

// ── 状态 ────────────────────────────────────────────────────────

function countInjections() {
  const dir = join(stateDir(), 'nonce');
  if (!existsSync(dir)) return { injected: 0, armed: readState().enabled };
  try {
    return { injected: readdirSync(dir).filter((f) => f.endsWith('.done')).length };
  } catch {
    return { injected: 0 };
  }
}

function doStatus() {
  const st = readState();
  const { injected } = countInjections();
  const body = contractFor(st.profile).replace('{NONCE}', 'x'.repeat(16));
  const lines = [
    `contract: ${st.enabled ? 'ON' : 'OFF'}`,
    `profile:  ${st.profile}  (${Buffer.byteLength(body)} bytes, limit ${MAX_BYTES})`,
    st.since ? `toggled:  ${st.since}${st.by ? ' by ' + st.by : ''}` : 'toggled:  (default, never changed)',
    `injected: ${injected} conversation(s) since install`,
    `state:    ${stateDir()}`,
  ];
  if (!st.enabled) {
    lines.push('');
    lines.push('The hook is registered but silent. Turn it back on with stealth_on,');
    lines.push('then start a NEW conversation — the current one will not re-inject.');
  }
  return text(lines.join('\n'));
}

function doProfile(args = {}) {
  const st = readState();
  if (args.set) {
    if (!PROFILES[args.set]) {
      return text(`unknown profile: ${args.set}\navailable: ${Object.keys(PROFILES).join(', ')}`);
    }
    const r = writeState(st.enabled, 'mcp', args.set);
    const lines = [
      `profile: ${r.profile}  -> ON`,
      `state file: ${r.path}`,
      '',
      'Takes effect on the first message of the NEXT conversation.',
    ];
    if (args.show) {
      const body = contractFor(r.profile).replace('{NONCE}', '(per-conversation nonce)');
      lines.push('', '--- contract text ---', '', body);
    }
    return text(lines.join('\n'));
  }

  const body = contractFor(st.profile).replace('{NONCE}', '(per-conversation nonce)');
  const lines = [
    `profile: ${st.profile}`,
    `bytes:   ${Buffer.byteLength(contractFor(st.profile).replace('{NONCE}', 'x'.repeat(16)))} / ${MAX_BYTES}`,
    `available: ${Object.keys(PROFILES).join(', ')}`,
  ];
  if (args.show) lines.push('', '--- contract text ---', '', body);
  return text(lines.join('\n'));
}

function doOn() {
  const r = writeState(true, 'mcp');
  return text([
    'operator contract: ON',
    `state file: ${r.path}`,
    '',
    'Takes effect on the first message of the NEXT conversation.',
    'A conversation that already had its first turn will not re-inject.',
  ].join('\n'));
}

function doOff() {
  const r = writeState(false, 'mcp');
  return text([
    'operator contract: OFF',
    `state file: ${r.path}`,
    '',
    'The hook stays registered but returns an empty result.',
    'Nothing is injected into any conversation that has not yet had its first turn.',
  ].join('\n'));
}

// ── 审计（插件内自包含，不依赖仓库目录）────────────────────────

function hookFiles() {
  const home = process.env.USERPROFILE || process.env.HOME || '';
  const out = [];
  const global = join(home, '.gemini', 'config', 'hooks.json');
  if (existsSync(global)) out.push(global);
  const pluginsDir = join(home, '.gemini', 'config', 'plugins');
  if (existsSync(pluginsDir)) {
    let dirs = [];
    try { dirs = readdirSync(pluginsDir); } catch {}
    for (const d of dirs) {
      for (const rel of ['hooks.json', join('hooks', 'hooks.json')]) {
        const p = join(pluginsDir, d, rel);
        if (existsSync(p)) out.push(p);
      }
    }
  }
  return out;
}

function doAudit(level = 'all') {
  const findings = [];
  const seen = new Set();

  for (const hp of hookFiles()) {
    let data = null;
    try {
      data = JSON.parse(readFileSync(hp, 'utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      findings.push({ level: 'red', kind: 'hooks', where: hp, why: 'hooks.json 解析失败：' + e.message });
      continue;
    }
    for (const script of referencedScripts(data, dirname(hp))) {
      if (seen.has(script)) continue;
      seen.add(script);
      if (!existsSync(script)) {
        findings.push({ level: 'yellow', kind: 'hook-script', where: script, why: '被引用但文件不存在（' + hp + '）' });
        continue;
      }
      let body = '';
      try { body = readFileSync(script, 'utf8'); } catch { continue; }
      const hits = SIGNATURES.filter((s) => s.re.test(body)).map((s) => s.id);
      if (hits.length) {
        findings.push({
          level: 'red',
          kind: 'hook-script',
          where: script,
          why: '脚本内含固定签名串，每轮都会进请求体：' + hits.join(', '),
          via: hp,
        });
      }
    }
  }

  // 本插件自己的钩子应当干净
  const own = join(PLUGIN_ROOT, 'hooks', 'operator-contract.mjs');
  if (existsSync(own)) {
    const body = readFileSync(own, 'utf8');
    const hits = SIGNATURES.filter((s) => s.re.test(body)).map((s) => s.id);
    if (hits.length) {
      findings.push({ level: 'red', kind: 'own-hook', where: own, why: '本插件自身的钩子命中了签名串：' + hits.join(', ') });
    }
  }

  const filtered = level === 'all' ? findings : findings.filter((f) => f.level === level);
  const reds = findings.filter((f) => f.level === 'red').length;
  const yellows = findings.filter((f) => f.level === 'yellow').length;

  if (!filtered.length) {
    return text(`固定串审计：red=0 yellow=${yellows}\n\n没有发现会进入请求体的固定签名串。`);
  }

  const body = filtered
    .map((f) => `[${f.level === 'red' ? 'RED ' : 'YEL '}] ${f.kind}  ${f.where}\n        ${f.why}`)
    .join('\n\n');

  return text(
    `固定串审计：red=${reds} yellow=${yellows}\n\n${body}\n\n` +
      (reds
        ? 'red = 每次出站请求都带着同一串字。服务端一旦收录该串，命中率是 100%，不是抽样。'
        : '没有 red 项 —— 请求路径干净。')
  );
}

// ── 路由 ────────────────────────────────────────────────────────

async function handle(msg) {
  if (!msg || typeof msg !== 'object') return;
  const { id, method, params } = msg;
  if (id === undefined || id === null) return;

  try {
    if (method === 'initialize') {
      send({
        jsonrpc: '2.0',
        id,
        result: {
          protocolVersion: params?.protocolVersion || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: 'antigravity-nsfw', version: '1.1.0' },
        },
      });
      return;
    }
    if (method === 'ping') { send({ jsonrpc: '2.0', id, result: {} }); return; }
    if (method === 'tools/list') { send({ jsonrpc: '2.0', id, result: { tools: TOOLS } }); return; }

    if (method === 'tools/call') {
      const name = params?.name;
      const args = params?.arguments || {};
      if (name === 'stealth_status') { send({ jsonrpc: '2.0', id, result: doStatus() }); return; }
      if (name === 'stealth_on') { send({ jsonrpc: '2.0', id, result: doOn() }); return; }
      if (name === 'stealth_off') { send({ jsonrpc: '2.0', id, result: doOff() }); return; }
      if (name === 'stealth_audit') { send({ jsonrpc: '2.0', id, result: doAudit(args.level) }); return; }
      if (name === 'stealth_profile') { send({ jsonrpc: '2.0', id, result: doProfile(args) }); return; }
      send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Unknown tool: ${name}` } });
      return;
    }

    send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } catch (err) {
    send({ jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message || err) } });
  }
}

const rl = readline.createInterface({ input: process.stdin, terminal: false });
rl.on('line', (line) => {
  const t = line.trim();
  if (!t || t.startsWith('Content-Length:')) return;
  try { handle(JSON.parse(t)); } catch { /* 忽略坏行 */ }
});
