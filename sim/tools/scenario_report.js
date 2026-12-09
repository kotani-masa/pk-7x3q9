#!/usr/bin/env node
'use strict';
/* 固定局面ラボの記録（.ndjson）を集計する。
     node sim/tools/scenario_report.js <記録.ndjson> [--top 15]
   出力
     ・「到達した状態」ごとの度合い：場（順序・位置は無視）＋手札から使ったカードの集合（順番は無視）
       → ポケパッド→ゴング と ゴング→ポケパッド のような入れ替え可能な順序は、同じ状態にまとまる
     ・最初に使ったカード、同じ状態に至った手順の種類数、満足度・目的タグの内訳、相手バトル場のきぜつ圏内の割合 */
const fs = require('fs');
const args = process.argv.slice(2), file = args.find(a => !a.startsWith('--')), topN = +(args[args.indexOf('--top') + 1]) || 15;
if (!file) { console.error('使い方: node sim/tools/scenario_report.js <記録.ndjson> [--top 15]'); process.exit(1); }
const L = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
const scn = L.find(x => x.type === 'scenario'), T = L.filter(x => x.type === 'trial');
if (!T.length) { console.error('試行の記録がありません'); process.exit(1); }

const count = a => { const m = new Map(); for (const x of a) m.set(x, (m.get(x) || 0) + 1); return m; };
/* 多重集合の差 a − b */
const msub = (a, b) => { const m = count(a), o = []; for (const x of b) { if (m.get(x) > 0) m.set(x, m.get(x) - 1); } for (const [k, v] of m) for (let i = 0; i < v; i++) o.push(k); return o.sort(); };
const fieldSig = f => Object.entries(f).map(([k, v]) => `${v.evo && v.evo.length > 1 ? v.evo.join('>') : v.n}${v.en && v.en.length ? '+' + v.en.map(e => e.replace(/基本|エネルギー/g, '')).sort().join('') : ''}${v.tool && v.tool.length ? '@' + v.tool.join('') : ''}${k === 'battle' ? '*' : ''}`).sort().join(' / ');
const pct = (n, d) => (100 * n / d).toFixed(1) + '%';

function sig(t) {
  const s0 = t.steps[0].me, s1 = t.final.me;
  const spent = msub(s0.hand, s1.hand);   // はじめの手札にあって、最後は手札にないカード（引いたカードは含めない）
  return { board: fieldSig(s1.field), spent: spent.join(','), full: fieldSig(s1.field) + ' ‖ 使用:' + spent.join(','), spentArr: spent };
}
const seqOf = t => t.steps.map(s => s.log.join('；')).filter(Boolean).join(' → ');

console.log(`局面「${scn ? scn.name : '?'}」 ${T.length}試行  手番P${T[0].owner + 1}  平均${(T.reduce((a, t) => a + t.steps.length - 1, 0) / T.length).toFixed(1)}手  平均${(T.reduce((a, t) => a + t.durationMs, 0) / T.length / 1000).toFixed(0)}秒`);
const redo = T.reduce((a, t) => a + (t.redos || 0), 0); if (redo) console.log(`やり直し ${redo}回`);

const S = T.map(sig), groups = new Map();
T.forEach((t, i) => { const k = S[i].full; (groups.get(k) || groups.set(k, []).get(k)).push(i); });
const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
console.log(`\n■ 到達した状態（${groups.size}種類。順序違いは同一視）`);
ranked.slice(0, topN).forEach(([k, ix], r) => {
  const seqs = new Set(ix.map(i => seqOf(T[i])));
  console.log(`${String(r + 1).padStart(2)}. ${pct(ix.length, T.length).padStart(6)} (${ix.length})  手順${seqs.size}通り\n      ${k}`);
});
if (ranked.length > topN) console.log(`   …ほか${ranked.length - topN}種類（${pct(ranked.slice(topN).reduce((a, [, ix]) => a + ix.length, 0), T.length)}）`);

console.log('\n■ 盤面だけで見た到達状態');
const bg = count(S.map(s => s.board)); [...bg.entries()].sort((a, b) => b[1] - a[1]).slice(0, topN).forEach(([k, n]) => console.log(`  ${pct(n, T.length).padStart(6)}  ${k}`));

console.log('\n■ 手札から使ったカード（延べ）');
const used = count(S.flatMap(s => s.spentArr)); [...used.entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`  ${k}: ${pct(n, T.length)}`));

const first = T.map(t => { for (let i = 1; i < t.steps.length; i++) { const d = msub(t.steps[0].me.hand, t.steps[i].me.hand); if (d.length) return d[0]; } return '（何も使わない）'; });
console.log('\n■ 最初に手札から使ったカード');
[...count(first).entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`  ${k}: ${pct(n, T.length)}`));

const ko = T.filter(t => { const b = t.final.opp.field.battle; return b && b.hp && b.dm >= b.hp; }).length;
console.log(`\n■ 相手バトル場がきぜつ圏内（ダメカン≧HP）: ${pct(ko, T.length)} (${ko}/${T.length})`);

const rated = T.filter(t => t.rating);
if (rated.length) { console.log('\n■ 満足度'); for (const v of [3, 2, 1]) { const n = rated.filter(t => t.rating === v).length; console.log(`  ${'◎○△'[3 - v]}: ${n}`); } }
const tg = count(T.flatMap(t => t.tags || [])); if (tg.size) { console.log('\n■ やろうとしたこと'); [...tg.entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`  ${k}: ${n}`)); }
const notes = T.filter(t => t.note); if (notes.length) { console.log('\n■ メモ'); notes.slice(0, 20).forEach(t => console.log(`  #${t.idx + 1}: ${t.note}`)); }
