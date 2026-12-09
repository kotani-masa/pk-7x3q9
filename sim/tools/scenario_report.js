#!/usr/bin/env node
'use strict';
/* 「開発」メニューで記録した固定局面の記録（.ndjson）を集計する。
     node sim/tools/scenario_report.js <記録.ndjson> [<記録2.ndjson> ...] [--top 15] [--detail]
   ・ファイルが1つ：その局面の詳しい集計（到達した状態・最初に使ったカード・満足度など）
   ・ファイルが複数（またはフォルダ）：局面ごとの一覧と、局面をまたいだ集計。--detail を付けると各局面の詳細も出す
   同じ局面（scenario の id）の記録が複数のファイルにあれば、1つの局面にまとめる。
   「目標レベルの到達状態」は、バトル場・ベンチのポケモン名、使った技、きぜつの有無、使用したサポート。
   「細かい到達状態」は、場（位置は無視）＋手札から使ったカードの集合（順番は無視）。
   ポケパッド→ゴング と ゴング→ポケパッド のような入れ替え可能な順序は、同じ状態にまとまる。 */
const fs = require('fs'), path = require('path');
const argv = process.argv.slice(2), flags = new Set(argv.filter(a => a.startsWith('--') && isNaN(+a)));
const ti = argv.indexOf('--top'), topN = ti >= 0 ? +argv[ti + 1] || 15 : 15;
const inputs = argv.filter((a, i) => !a.startsWith('--') && !(ti >= 0 && i === ti + 1));
if (!inputs.length) { console.error('使い方: node sim/tools/scenario_report.js <記録.ndjson|フォルダ> ... [--top 15] [--detail]'); process.exit(1); }

const count = a => { const m = new Map(); for (const x of a) m.set(x, (m.get(x) || 0) + 1); return m; };
const msub = (a, b) => { const m = count(a), o = []; for (const x of b) if (m.get(x) > 0) m.set(x, m.get(x) - 1); for (const [k, v] of m) for (let i = 0; i < v; i++) o.push(k); return o.sort(); };   // 多重集合の差 a − b
const fieldSig = f => Object.entries(f).map(([k, v]) => `${v.evo && v.evo.length > 1 ? v.evo.join('>') : v.n}${v.en && v.en.length ? '+' + v.en.map(e => e.replace(/基本|エネルギー/g, '')).sort().join('') : ''}${v.tool && v.tool.length ? '@' + v.tool.join('') : ''}${k === 'battle' ? '*' : ''}`).sort().join(' / ');
const pct = (n, d) => d ? (100 * n / d).toFixed(1) + '%' : '-';
const pad = (s, n) => { s = String(s); let w = 0, o = ''; for (const c of s) { const cw = c.charCodeAt(0) > 0x2e80 ? 2 : 1; if (w + cw > n) break; w += cw; o += c; } return o + ' '.repeat(Math.max(0, n - w)); };

/* ── 読み込み：同じ局面は1つにまとめる ── */
function files(p) { const st = fs.statSync(p); return st.isDirectory() ? fs.readdirSync(p).filter(f => f.endsWith('.ndjson')).map(f => path.join(p, f)) : [p]; }
const S = new Map();
for (const f of inputs.flatMap(files)) {
  const L = fs.readFileSync(f, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l));
  const sc = L.find(x => x.type === 'scenario'); if (!sc) { console.error('局面のないファイルを無視:', f); continue; }
  const e = S.get(sc.id) || S.set(sc.id, { scn: sc, T: [], files: [] }).get(sc.id);
  e.T.push(...L.filter(x => x.type === 'trial')); e.files.push(path.basename(f));
}
for (const e of S.values()) { const seen = new Set(); e.T = e.T.filter(t => { const k = t.run + ':' + t.idx; if (seen.has(k)) return false; seen.add(k); return true; }); }

/* ── 1試行ごとの特徴 ── */
function feats(t) {
  const s0 = t.steps[0].me, s1 = t.final.me, spent = msub(s0.hand, s1.hand), board = fieldSig(s1.field);
  let first = '（何も使わない）';
  for (let i = 1; i < t.steps.length; i++) { const d = msub(s0.hand, t.steps[i].me.hand); if (d.length) { first = d[0]; break; } }
  const b = t.final.opp.field.battle, logs = t.steps.flatMap(x => x.log);
  const koPrize = s0.sideN > s1.sideN;                                     // サイドを取った＝相手のポケモンをきぜつさせた
  const atk = (logs.map(l => /^(.+?)の(.+?)！/.exec(l)).filter(Boolean)[0] || [])[2] || '';   // 「ソルロックのコスモビーム！ …」
  const sup = logs.map(l => /^(.+)を使用$/.exec(l)).filter(Boolean).map(m => m[1]);        // 「リーリエの決心を使用」（サポート・特性など）
  const fld = s1.field, act = fld.battle ? fld.battle.n : '（なし）', bench = Object.entries(fld).filter(([k]) => k !== 'battle').map(([, v]) => v.n).sort().join('・') || '（なし）';
  const goal = `バトル場:${act} ／ ベンチ:${bench} ／ ${atk ? '技:' + atk : '技なし'}${koPrize ? '・きぜつ' : ''}${sup.length ? ' ／ 使用:' + [...new Set(sup)].sort().join('・') : ''}`;
  return { t, spent, board, goal, atk, koPrize, full: board + ' ‖ 使用:' + spent.join(','), first, hand0: s0.hand, ko: koPrize || !!(b && b.hp && b.dm >= b.hp), seq: t.steps.map(s => s.log.join('；')).filter(Boolean).join(' → ') };
}
const topShare = a => { const m = count(a); return Math.max(...m.values()) / a.length; };
const mean = a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : NaN;

function summarize(e) {
  const F = e.T.map(feats), T = e.T, rated = T.filter(t => t.rating);
  return {
    e, F, n: T.length, states: new Set(F.map(f => f.full)).size, stateTop: topShare(F.map(f => f.full)), boardTop: topShare(F.map(f => f.board)),
    goals: new Set(F.map(f => f.goal)).size, goalTop: topShare(F.map(f => f.goal)), firstTop: topShare(F.map(f => f.first)), ko: F.filter(f => f.ko).length, rating: rated.length ? mean(rated.map(t => t.rating)) : NaN, ratedN: rated.length,
    sec: mean(T.map(t => t.durationMs)) / 1000, moves: mean(T.map(t => t.steps.length - 1)),
  };
}

/* ── 1局面の詳細 ── */
function detail(m) {
  const { e, F } = m, T = e.T;
  console.log(`\n══ 局面「${e.scn.name}」 ${T.length}試行  手番P${T[0].owner + 1}  平均${m.moves.toFixed(1)}手  平均${m.sec.toFixed(0)}秒`);
  const hm = T[0].handMode; if (hm && hm.mode !== 'fixed') console.log(`手札：${hm.mode === 'all' ? '毎回全部配り直し' : hm.k + '枚入れ替え'}`);
  const redo = T.reduce((a, t) => a + (t.redos || 0), 0); if (redo) console.log(`やり直し ${redo}回`);
  console.log(`\n■ 目標レベルの到達状態（${m.goals}種類。場の役者・技・きぜつ・使用したサポート。手札の細部や位置は無視）`);
  [...count(F.map(f => f.goal)).entries()].sort((a, b) => b[1] - a[1]).slice(0, topN).forEach(([k, n], r) => console.log(`${String(r + 1).padStart(2)}. ${pct(n, T.length).padStart(6)} (${n})  ${k}`));
  const groups = new Map(); F.forEach((f, i) => (groups.get(f.full) || groups.set(f.full, []).get(f.full)).push(i));
  const ranked = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  console.log(`\n■ 細かい到達状態（${groups.size}種類。場＋手札から使ったカードの集合。順序違いは同一視）`);
  ranked.slice(0, topN).forEach(([k, ix], r) => console.log(`${String(r + 1).padStart(2)}. ${pct(ix.length, T.length).padStart(6)} (${ix.length})  手順${new Set(ix.map(i => F[i].seq)).size}通り\n      ${k}`));
  if (ranked.length > topN) console.log(`   …ほか${ranked.length - topN}種類（${pct(ranked.slice(topN).reduce((a, [, ix]) => a + ix.length, 0), T.length)}）`);
  console.log('\n■ 盤面だけで見た到達状態');
  [...count(F.map(f => f.board)).entries()].sort((a, b) => b[1] - a[1]).slice(0, topN).forEach(([k, n]) => console.log(`  ${pct(n, T.length).padStart(6)}  ${k}`));
  console.log('\n■ 手札から使ったカード');
  [...count(F.flatMap(f => f.spent)).entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`  ${k}: ${pct(n, T.length)}`));
  console.log('\n■ 最初に手札から使ったカード');
  [...count(F.map(f => f.first)).entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`  ${k}: ${pct(n, T.length)}`));
  console.log(`\n■ 相手のポケモンをきぜつさせた（サイドを取った）: ${pct(m.ko, T.length)} (${m.ko}/${T.length})`);
  const tg = count(T.flatMap(t => t.tags || [])); if (tg.size) { console.log('\n■ やろうとしたこと'); [...tg.entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log(`  ${k}: ${n}`)); }
  const notes = T.filter(t => t.note); if (notes.length) { console.log('\n■ メモ'); notes.slice(0, 20).forEach(t => console.log(`  #${t.idx + 1}: ${t.note}`)); }
}

const M = [...S.values()].filter(e => e.T.length).map(summarize);
if (!M.length) { console.error('試行の記録がありません'); process.exit(1); }
if (M.length === 1 && !flags.has('--multi')) { detail(M[0]); process.exit(0); }

/* ── 複数局面：一覧と、局面をまたいだ集計 ── */
const total = M.reduce((a, m) => a + m.n, 0);
console.log(`${M.length}局面 / ${total}試行\n`);
console.log('■ 局面一覧（「最頻の目標状態」の割合が低いほど、プレイが割れた局面）');
console.log(pad('局面', 36) + pad('試行', 6) + pad('目標状態の種類', 15) + pad('最頻の目標状態', 15) + pad('最初の一手', 11) + pad('きぜつ', 8) + pad('満足度', 9) + '平均秒');
for (const m of M.sort((a, b) => a.goalTop - b.goalTop)) {
  console.log(pad(m.e.scn.name, 36) + pad(m.n, 6) + pad(m.goals, 15) + pad(pct(m.goalTop * m.n, m.n), 15) + pad(pct(m.firstTop * m.n, m.n), 11) + pad(pct(m.ko, m.n), 8) + pad(isNaN(m.rating) ? '-' : m.rating.toFixed(2) + `(${m.ratedN})`, 9) + m.sec.toFixed(0));
}
console.log('\n  目標状態：場の役者（バトル場・ベンチ）・使った技・きぜつの有無・使用したサポートで見た到達状態。最頻の目標状態：もっとも多かったものの割合。最初の一手：最初に使ったカードがもっとも多かった割合。満足度：◎=3 ○=2 △=1 の平均（括弧は入力件数）');

console.log('\n■ 手札にあったカード別の使用率（全局面。手札にあった試行のうち、そのターンに手札から使った割合）');
const hand = new Map();
for (const m of M) for (const f of m.F) { const sp = count(f.spent); for (const c of new Set(f.hand0)) { const r = hand.get(c) || hand.set(c, { n: 0, used: 0 }).get(c); r.n++; if (sp.has(c)) r.used++; } }
[...hand.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, topN * 2).forEach(([c, r]) => console.log('  ' + pad(c, 28) + pad(pct(r.used, r.n), 8) + `(${r.used}/${r.n})`));
console.log('\n■ 最初に使ったカード（全局面）');
[...count(M.flatMap(m => m.F.map(f => f.first))).entries()].sort((a, b) => b[1] - a[1]).slice(0, topN).forEach(([k, n]) => console.log('  ' + pad(k, 28) + pct(n, total)));
const tg = count(M.flatMap(m => m.F.flatMap(f => f.t.tags || []))); if (tg.size) { console.log('\n■ やろうとしたこと（全局面）'); [...tg.entries()].sort((a, b) => b[1] - a[1]).forEach(([k, n]) => console.log('  ' + pad(k, 28) + n)); }
if (flags.has('--detail')) M.sort((a, b) => a.goalTop - b.goalTop).forEach(detail);
