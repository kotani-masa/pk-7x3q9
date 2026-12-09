'use strict';
/* 外部エージェント接続口。標準入出力のJSON行（1行1メッセージ）でエンジンを動かす。
   使い方：node sim/run.js serve   （Pythonなど外部プログラムが子プロセスとして起動して話しかける）
   クライアント→エンジン：{"cmd":"play","decks":["zoroark","dragapult"],"seed":42,"maxTurn":90}
        decks は sim/decks のデッキ名、またはカード配列（[{id,name,n,t},...]、60枚）
   エンジン→クライアント：{"m":"create","id":0,"seat":0,"opts":{..}}   → {"r":null} を返す
                          {"m":"decide","id":0,"args":[view]}          → {"r":行動} を返す
                          {"m":"setup"|"bench"|"pk"|"ask"|"attach"|"menu"|"order", ...}  → {"r":答え}
                          {"m":"result","id":0,"args":[行動,成否,エラー],"notify":true}   （返事は不要）
                          {"ev":"done","result":{..}}                                     試合終了
   行動：{"t":"play","u":手札のカードu,"k":"bench"|場所}／{"t":"ab","k":場所}／{"t":"hab","u":..}／{"t":"retreat"}／{"t":"attack","n":ワザ名}／{"t":"end"}
   不正な答え・null は、エンジン側で既定の選択に置き換わる（止まらない）。
   features/value/candidates/commit/explain/hasValue は往復せず null（外部エージェントでは使わない）。 */
const fs = require('fs'), path = require('path');
const { Sim } = require('../lib/headless.js');
const D = require('../lib/decks.js');
console.log = console.error;               // エンジンの console.log が通信路（stdout）に混ざらないようにする
const out = (o) => { const b = Buffer.from(JSON.stringify(o) + '\n'); let off = 0; while (off < b.length) { try { off += fs.writeSync(1, b, off); } catch (e) { if (e.code !== 'EAGAIN') throw e; } } };
let buf = '';
const readLine = () => {
  for (;;) {
    const i = buf.indexOf('\n'); if (i >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); if (l.trim()) return l; continue; }
    const b = Buffer.alloc(65536); let n;
    try { n = fs.readSync(0, b, 0, b.length, null); } catch (e) { if (e.code === 'EAGAIN') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2); continue; } if (e.code === 'EOF') return null; throw e; }
    if (!n) return null; buf += b.toString('utf8', 0, n);
  }
};
const LOCAL = new Set(['features', 'value', 'candidates', 'commit', 'explain', 'hasValue']);
const host = (m, id, j) => {
  const a = j ? JSON.parse(j) : null;
  if (m === 'detect') return JSON.stringify('remote');
  if (m === 'ref') return 'null';
  if (m === 'create') { const nid = host.n = (host.n || 0) + 1; out({ m: 'create', id: nid - 1, seat: a.opts && a.opts.me, name: a.name, opts: a.opts }); const r = readLine(); if (r === null) process.exit(0); return JSON.stringify(nid - 1); }
  if (LOCAL.has(m)) return 'null';
  if (m === 'result') { out({ m, id, args: a, notify: true }); return 'null'; }
  out({ m, id, args: a }); const l = readLine(); if (l === null) process.exit(0);
  const r = JSON.parse(l); return JSON.stringify(r && r.r !== undefined ? r.r : null);
};
(async () => {
  const sim = new Sim({ aiFiles: [] });
  out({ ev: 'ready', decks: Object.keys(D) });
  for (let l; (l = readLine()) !== null;) {
    let c; try { c = JSON.parse(l); } catch (e) { out({ ev: 'error', error: 'bad json' }); continue; }
    if (c.cmd !== 'play') { out({ ev: 'error', error: 'unknown cmd' }); continue; }
    try {
      const decks = c.decks.map(d => typeof d === 'string' ? D[d] : d);
      if (decks.some(d => !d || d.reduce((s, x) => s + x.n, 0) !== 60)) throw new Error('デッキが不正（名前不明、または60枚でない）');
      host.n = 0;
      const r = await sim.play({ decks: decks.map(d => JSON.parse(JSON.stringify(d))), opt: c.opt || [{}, {}], seed: c.seed || 1, maxTurn: c.maxTurn, host });
      out({ ev: 'done', result: { win: r.win, turn: r.turn, fp: r.fp, side: r.side, over: r.over, why: r.why } });
    } catch (e) { out({ ev: 'error', error: String(e && e.message || e) }); }
  }
})();
