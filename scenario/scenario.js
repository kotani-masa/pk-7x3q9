/* 開発（メニュー「開発」）— 固定局面を何度もプレイして自動記録する道具（Scenario Lab）
   「ある局面を固定し、見えていない情報（自分の山札順・サイド）だけを毎回変えて、同じ局面を何度もプレイして自動記録する」ための道具。

   使い方（ブラウザ）
     1. 1人回し（またはCPU戦）で、記録したい局面まで盤面を作る（編集モードで手札・盤面を並べてもよい）。
     2. メニュー →「開発」→「いまの局面を固定する」。
     3. 一覧で試行回数（既定200）を決めて「開始」。毎回、固定した局面が復元され、山札とサイドだけが並べ替えられる。
     4. プレイして「ターン終了」（または技）を押すと、その試行が自動で保存され、「次へ」で次の試行へ進む。
     5. 「記録を書き出す」で NDJSON を保存。解析は sim/tools/scenario_report.js で行う。

   設計メモ
     ・状態の入れ替えはオンライン対戦の同期（t:'snap'）と同じく P / G / cur の差し替えで行う。ルール処理は一切複製しない。
     ・復元後に再シャッフルするのは resample で指定したゾーンのみ（既定：手番プレイヤーの山札とサイド）。
       手札・盤面・相手の情報は固定のまま。見えていない情報の事後分布（未公開カードを一様にシャッフル）になる。
     ・試行の終わりは「ターン終了」を押した時点（ポケモンチェックの前）。きぜつ判定は記録した盤面（HPとダメカン）から後で求める。
     ・保存先はブラウザの IndexedDB。使えない環境ではメモリのみ（書き出しを忘れると消える）。 */
(function (root) {
  'use strict';
  const FORMAT = 'pokeca-scenario-log', VERSION = 1;
  const clone = x => JSON.parse(JSON.stringify(x));
  const cloneLite = x => JSON.parse(JSON.stringify(x, (k, v) => (k === 'img' || k === 'full' ? undefined : v)));
  function mulberry32(a) { return function () { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
  function fnv(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619); return (h >>> 0).toString(16).padStart(8, '0'); }
  const mixSeed = (base, i) => { let h = (base ^ Math.imul(i + 1, 0x9E3779B1)) >>> 0; h = Math.imul(h ^ h >>> 16, 0x85EBCA6B) >>> 0; h = Math.imul(h ^ h >>> 13, 0xC2B2AE35) >>> 0; return (h ^ h >>> 16) >>> 0; };
  const FIELD = ['battle', 'b0', 'b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'];
  const STATUS = ['psn', 'brn', 'slp', 'par', 'cnf'];

  /* ───────── 盤面の要約（記録用・小さく保つ） ───────── */
  const names = cs => cs.map(c => c.name).sort();
  function pileSum(pl) {
    const top = pl[pl.length - 1]; if (!top) return null;
    let hp = null; try { hp = hpOf(pl); } catch (_) { }
    const o = {
      n: top.name, evo: pl.filter(c => c.t === 'pke').map(c => c.name), en: pl.filter(c => c.t === 'ene').map(c => c.name),
      tool: pl.filter(c => c.t === 'tool').map(c => c.name), dm: top.dm || 0, hp,
    };
    const st = STATUS.filter(k => top[k]); if (st.length) o.st = st;
    return o;
  }
  function sideSum(q, withHand) {
    const f = {}; for (const k of FIELD) { const s = q.piles[k] && q.piles[k].length ? pileSum(q.piles[k]) : null; if (s) f[k] = s; }
    const o = {
      handN: q.hand.length, deckN: q.deck.length, sideN: q.side.length, field: f,
      trash: names(q.trash), lost: names(q.lost || []), stadium: q.piles.stadium.length ? q.piles.stadium[q.piles.stadium.length - 1].name : null,
    };
    if (withHand) o.hand = names(q.hand);
    return o;
  }
  const gSum = () => ({ turn: G.turn, act: G.act, atk: G.atk, stp: G.stp, sup: G.sup, over: G.over || 0, su: G.su ? clone(G.su) : undefined });
  function summary(owner, full) {
    return { me: sideSum(P[owner], true), opp: sideSum(P[1 - owner], !!full), G: gSum() };
  }

  /* ───────── 保存（IndexedDB。無ければメモリ） ───────── */
  const DBN = 'pk-scenario-lab', MEM = { scenarios: new Map(), trials: [] };
  let dbp = null;
  function db() {
    if (dbp) return dbp;
    dbp = new Promise(res => {
      try {
        if (typeof indexedDB === 'undefined') return res(null);
        const rq = indexedDB.open(DBN, 1);
        rq.onupgradeneeded = () => {
          const d = rq.result; d.createObjectStore('scenarios', { keyPath: 'id' });
          const t = d.createObjectStore('trials', { keyPath: 'key', autoIncrement: true }); t.createIndex('scn', 'scenario');
        };
        rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); rq.onblocked = () => res(null);
      } catch (_) { res(null); }
    });
    return dbp;
  }
  const rqp = r => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  const Store = {
    async putScenario(s) { const d = await db(); if (!d) { MEM.scenarios.set(s.id, clone(s)); return; } await rqp(d.transaction('scenarios', 'readwrite').objectStore('scenarios').put(s)); },
    async getScenario(id) { const d = await db(); if (!d) return MEM.scenarios.get(id) || null; return (await rqp(d.transaction('scenarios').objectStore('scenarios').get(id))) || null; },
    async listScenarios() { const d = await db(); if (!d) return [...MEM.scenarios.values()]; return rqp(d.transaction('scenarios').objectStore('scenarios').getAll()); },
    async delScenario(id) {
      const d = await db(); if (!d) { MEM.scenarios.delete(id); MEM.trials = MEM.trials.filter(t => t.scenario !== id); return; }
      await rqp(d.transaction('scenarios', 'readwrite').objectStore('scenarios').delete(id));
      const tx = d.transaction('trials', 'readwrite'), ix = tx.objectStore('trials').index('scn');
      await new Promise((ok, ng) => { const c = ix.openKeyCursor(IDBKeyRange.only(id)); c.onsuccess = () => { const cu = c.result; if (cu) { tx.objectStore('trials').delete(cu.primaryKey); cu.continue(); } else ok(); }; c.onerror = () => ng(c.error); });
    },
    async addTrial(t) { const d = await db(); if (!d) { MEM.trials.push(clone(t)); return; } await rqp(d.transaction('trials', 'readwrite').objectStore('trials').add(t)); },
    async trials(id) { const d = await db(); if (!d) return MEM.trials.filter(t => t.scenario === id); return rqp(d.transaction('trials').objectStore('trials').index('scn').getAll(IDBKeyRange.only(id))); },
    async count(id) { const d = await db(); if (!d) return MEM.trials.filter(t => t.scenario === id).length; return rqp(d.transaction('trials').objectStore('trials').index('scn').count(IDBKeyRange.only(id))); },
    async persistent() { return !!(await db()); },
  };

  /* ───────── 局面の固定・復元 ───────── */
  function capturable() {
    if (typeof NET !== 'undefined' && NET.on) return 'オンライン対戦中は使えません';
    if (G.over) return '対戦が終わっています';
    if (G.act === undefined) return '対戦準備中です。バトルスタート後に固定してください';
    if (P[cur].phase !== 'play') return '手番プレイヤーが準備中です';
    if (G.act !== cur) return '視点が手番プレイヤーではありません';
    if (typeof TE !== 'undefined' && TE) return 'ターンの切り替え中です';
    return null;
  }
  function capture(name, opts) {
    const why = capturable(); if (why) throw new Error(why);
    opts = opts || {};
    const owner = cur, now = new Date();
    const snap = { P: clone(P), G: clone(G), cur };
    snap.G.mode = 'play';
    const id = 'scn-' + now.getTime().toString(36) + '-' + fnv(JSON.stringify(snap.P.map(p => p.hand.map(c => c.u))));
    let label = ''; try { label = turnLabel(); } catch (_) { }
    return {
      format: 'pokeca-scenario', version: VERSION, id, name: name || ('局面 ' + now.toLocaleString('ja-JP')), createdAt: now.toISOString(),
      owner, label, tags: opts.tags || [],
      resample: opts.resample || [{ p: owner, zones: ['deck', 'side'] }],
      info: { handN: P[owner].hand.length, deckN: P[owner].deck.length, sideN: P[owner].side.length, codes: P.map(p => p.code || ''), rule: G.rg || '' },
      hash: fnv(JSON.stringify(snap)), snapshot: snap,
    };
  }
  /* 山札とサイドなど（見えていないゾーン）を seed に従って並べ替える。同じ seed なら同じ並びになる */
  /* handMode: {mode:'fixed'}（手札はそのまま）／{mode:'swap',k}（手札をk枚だけ、見えていないカードと入れ替える）／{mode:'all'}（手札も含めて配り直す。盤面は固定のまま）
     見えていないカード＝手札を入れ替える場合は手札・山札・サイドの合計。どの場合も合計の枚数とカードの集合は変わらない */
  function resample(spec, seed, handMode) {
    const rng = mulberry32(seed), out = {}, hm = handMode || { mode: 'fixed' };
    const shuffle = a => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };
    for (const { p, zones } of spec) {
      const q = P[p], sizes = zones.map(z => q[z].length), pool = [];
      let handInfo = null;
      if (hm.mode !== 'fixed' && zones.includes('deck') && zones.includes('side')) {
        const n = q.hand.length, k = hm.mode === 'all' ? n : Math.max(0, Math.min(n, hm.k | 0));
        const idx = shuffle([...Array(n).keys()]).slice(0, k).sort((a, b) => a - b), outCards = idx.map(i => q.hand[i]);
        zones.forEach(z => pool.push(...q[z])); pool.push(...outCards);
        shuffle(pool);
        const inCards = pool.splice(0, k); idx.forEach((hi, j) => { q.hand[hi] = inCards[j]; });
        handInfo = { out: outCards.map(c => c.name), in: inCards.map(c => c.name) };
        q.deck = pool.slice(0, sizes[zones.indexOf('deck')]); q.side = pool.slice(sizes[zones.indexOf('deck')]);
      } else {
        zones.forEach(z => pool.push(...q[z])); shuffle(pool);
        let o = 0; zones.forEach((z, k) => { q[z] = pool.slice(o, o + sizes[k]); o += sizes[k]; });
      }
      if (zones.includes('deck')) { try { if (LS.dko) LS.dko[p] = q.deck.map(c => c.u); } catch (_) { } }   // 山札の並びの記録（シャッフル演出の判定用）。q.dko は「山札切れ」フラグなので触らない
      out[p] = { side: q.side.map(c => c.u), deckTop: q.deck.slice(0, 8).map(c => c.u) };
      if (handInfo) out[p].hand = handInfo;
    }
    return out;
  }
  function restore(scn) {
    if (typeof NET !== 'undefined' && NET.on) throw new Error('オンライン対戦中は使えません');
    try { CPU.on = 0; clearInterval(CPU.iv); } catch (_) { }
    try { closeAll(); closeMenu(); } catch (_) { }
    P = clone(scn.snapshot.P); G = clone(scn.snapshot.G); G.mode = 'play'; G.ver = (G.ver || 0) + 1; cur = scn.snapshot.cur;
    LGS.length = 0; if (Array.isArray(HS)) HS.length = 0;
    try { TE = 0; } catch (_) { }
    try { STG.c = null; STG.commit = 0; STG.done = 0; } catch (_) { }
    try { SHUFSK = new Set([0, 1]); } catch (_) { }
  }

  /* ───────── 試行の進行 ───────── */
  const S = { scn: null, run: null, N: 200, idx: 0, trial: null, saved: 0, unexported: 0 };
  const hasUI = () => typeof document !== 'undefined' && typeof document.getElementById === 'function' && !!document.getElementById('mnsolo');

  function logSince(n) { const o = []; for (let i = n; i < LGS.length; i++) o.push(LGS[i].t); return o; }
  function onMut(label) {
    const T = S.trial; if (!T || T.done) return;
    const sm = summary(T.owner, false), key = JSON.stringify(sm), lg = logSince(T.logN); T.logN = LGS.length;
    if (key === T.lastKey && !lg.length) return;
    T.lastKey = key;
    if (G.over && !T.overQ) { T.overQ = true; setTimeout(() => finishTrial('game-over'), 0); }   // 決着がついたら、ターン終了を待たずに終える
    T.steps.push({ ms: Date.now() - T.t0, label, log: lg, hs: Array.isArray(HS) ? HS.length : 0, ...sm });
    hud();
  }
  function beginTrial(idx, seed) {
    const scn = S.scn;
    restore(scn);
    const hidden = resample(scn.resample, seed, S.run.handMode);
    const T = S.trial = {
      idx, seed, owner: scn.snapshot.cur, t0: Date.now(), startedAt: new Date().toISOString(), steps: [], logN: 0, lastKey: '', hidden,
      redos: S.redos || 0, done: false,
    };
    S.redos = 0;
    T.steps.push({ ms: 0, label: 'start', log: [], hs: 0, ...summary(T.owner, false) }); T.lastKey = JSON.stringify(summary(T.owner, false));
    if (hasUI()) { try { render(); } catch (_) { } hud(); }
    return T;
  }
  function seedOf(idx) { return mixSeed(S.run.baseSeed, idx); }
  async function startRun(scn, N, handMode) {
    if (S.trial && !S.trial.done) throw new Error('試行の途中です');
    S.scn = scn; S.N = N > 0 ? N : 200;
    const prev = await Store.count(scn.id);
    S.run = { id: 'run-' + Date.now().toString(36), baseSeed: (Date.now() ^ Math.floor(Math.random() * 0xffffffff)) >>> 0, startedAt: new Date().toISOString(), handMode: handMode || { mode: 'fixed' } };
    S.idx = prev; S.target = prev + S.N; S.saved = 0; S.redos = 0;
    return beginTrial(S.idx, seedOf(S.idx));
  }
  function finishFields(T, reason) {
    const sm = summary(T.owner, true);
    return {
      type: 'trial', scenario: S.scn.id, scenarioHash: S.scn.hash, run: S.run.id, idx: T.idx, seed: T.seed, owner: T.owner,
      handMode: S.run.handMode, startedAt: T.startedAt, durationMs: Date.now() - T.t0, endReason: reason, redos: T.redos,
      hidden: T.hidden, steps: T.steps, tags: [], rating: null, note: '',
      final: { ...sm, full: { P: cloneLite(P).map(p => { delete p.cards; return p; }), G: cloneLite(G) } },
    };
  }
  async function finishTrial(reason) {
    const T = S.trial; if (!T || T.done) return null;
    onMut('end'); T.done = true;
    const rec = finishFields(T, reason || 'end-turn');
    S.last = rec;
    if (hasUI()) showDone(rec); else await commit(rec);
    return rec;
  }
  async function commit(rec) {
    await Store.addTrial(rec); S.saved++; S.unexported++; S.idx = rec.idx + 1;
    return S.idx >= S.target;
  }
  function nextTrial() { return S.idx >= S.target ? null : beginTrial(S.idx, seedOf(S.idx)); }
  function redo() { if (!S.trial) return; S.redos = (S.trial.redos || 0) + 1; closeDone(); beginTrial(S.trial.idx, S.trial.seed); }
  function skip() { if (!S.trial) return; closeDone(); S.idx = S.trial.idx + 1; beginTrial(S.idx, seedOf(S.idx)); }
  function stopRun() { closeDone(); S.trial = null; hud(); try { render(); } catch (_) { } }

  /* ターン終了（技を含む）を横取りして、試行の終わりにする */
  function install() {
    if (root.__scnInstalled) return; root.__scnInstalled = 1;
    const origTS = root.turnSwitch;
    root.turnSwitch = async function () {
      const T = S.trial;
      // 手番プレイヤー（G.act）で判定する。技できぜつさせると視点(cur)が相手側に切り替わるため、cur では取りこぼす
      const a0 = G.act === undefined ? cur : G.act;
      if (T && !T.done && a0 === T.owner) return finishTrial(G.over ? 'game-over' : 'end-turn');
      return origTS.apply(this, arguments);
    };
    const origCP = root.matchCheckpoint;
    root.matchCheckpoint = function () { const r = origCP.apply(this, arguments); try { onMut(arguments[0] || 'mutation'); } catch (e) { console.error(e); } return r; };
  }

  /* ───────── 書き出し ───────── */
  async function exportNdjson(scnId) {
    const scn = await Store.getScenario(scnId), tr = (await Store.trials(scnId)).sort((a, b) => a.idx - b.idx);
    const head = { type: 'header', format: FORMAT, version: VERSION, exportedAt: new Date().toISOString(), build: root.PokecaBuild || null, scenarioId: scnId, trials: tr.length };
    const lines = [head, { type: 'scenario', ...scn }, ...tr.map(t => { const { key, ...r } = t; return r; })];
    return lines.map(x => JSON.stringify(x)).join('\n') + '\n';
  }
  const fileSafe = s => String(s).replace(/[^\p{L}\p{N} ._-]/gu, '').trim().slice(0, 40) || 'scenario';
  async function download(scnId) {
    const scn = await Store.getScenario(scnId), text = await exportNdjson(scnId);
    const d = new Date(), pad = n => String(n).padStart(2, '0');
    save(text, `${fileSafe(scn.name)}-${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.ndjson`, 'application/x-ndjson');
    S.unexported = 0;
  }
  async function save(text, name, type) {
    try {   // スマホ等：共有シートから「ファイルに保存」やメール・クラウドへ送れる（ユーザー操作の直後のみ有効）
      if (typeof matchMedia === 'function' && matchMedia('(pointer:coarse)').matches && navigator.canShare) {
        const f = new File([text], name, { type: 'text/plain' });
        if (navigator.canShare({ files: [f] })) { await navigator.share({ files: [f], title: name }); return; }
      }
    } catch (e) { if (e && e.name === 'AbortError') return; }
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type })); a.download = name;
    document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  }
  async function importScenarioText(text) {
    const first = text.split('\n').find(l => l.trim()); let o = JSON.parse(first);
    if (o.type === 'header') { const l2 = text.split('\n').filter(l => l.trim())[1]; o = JSON.parse(l2); }
    if (o.format !== 'pokeca-scenario' && o.type !== 'scenario') throw new Error('固定局面のファイルではありません');
    delete o.type; await Store.putScenario(o); return o;
  }

  /* ───────── 画面 ───────── */
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
  function css() {
    const st = document.createElement('style');
    st.textContent = `
#scnHud{position:fixed;top:6px;left:50%;transform:translateX(-50%);z-index:99990;display:none;gap:6px;align-items:center;padding:4px 8px;border-radius:999px;background:rgba(20,24,32,.88);color:#fff;font:600 11px/1.2 system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.35);max-width:96vw;white-space:nowrap}
#scnHud b{font-weight:700}#scnHud button{all:unset;cursor:pointer;padding:3px 8px;border-radius:999px;background:rgba(255,255,255,.16);font-size:11px}#scnHud button:active{background:rgba(255,255,255,.3)}
#scnPanel,#scnDone{position:fixed;inset:0;z-index:99995;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.5);font:14px/1.5 system-ui,sans-serif}
#scnPanel.on,#scnDone.on{display:flex}
.scnBox{background:#fff;color:#1b1f27;border-radius:14px;padding:16px;width:min(560px,94vw);max-height:90vh;overflow:auto;box-shadow:0 10px 40px rgba(0,0,0,.4)}
.scnBox h3{margin:0 0 8px;font-size:16px}.scnBox h4{margin:14px 0 6px;font-size:13px;color:#555}.scnBox small{color:#666}
.scnBox select{border:1px solid #bbb;border-radius:8px;padding:6px 8px;font-size:14px;min-height:32px}
.scnBox input[type=text],.scnBox input[type=number]{border:1px solid #bbb;border-radius:8px;padding:6px 8px;font-size:14px;box-sizing:border-box}
.scnBox button{border:0;border-radius:8px;padding:7px 12px;font-size:13px;font-weight:600;cursor:pointer;background:#e8ebf0;color:#1b1f27}
.scnBox button.pri{background:#2563eb;color:#fff}.scnBox button.dng{background:#fee2e2;color:#991b1b}.scnBox button:disabled{opacity:.45;cursor:default}
.scnRow{display:flex;gap:6px;align-items:center;flex-wrap:wrap;margin:4px 0}.scnItem{border:1px solid #d6dae1;border-radius:10px;padding:8px 10px;margin:8px 0}
.scnChip{border:1px solid #bbb;border-radius:999px;padding:3px 10px;font-size:12px;cursor:pointer;background:#fff}.scnChip.on{background:#2563eb;color:#fff;border-color:#2563eb}
.scnErr{color:#b91c1c;font-size:12px;min-height:1em}
@media (pointer:coarse){.scnKb,#scnHud .scnNm{display:none}#scnHud{top:calc(env(safe-area-inset-top,0px) + 4px);gap:6px;padding:5px 8px;font-size:13px}#scnHud button{padding:9px 12px;font-size:13px}
.scnBox button,.scnChip{min-height:44px;padding:8px 14px;font-size:15px}.scnChip{display:inline-flex;align-items:center}.scnBox input[type=text],.scnBox input[type=number]{font-size:16px;min-height:44px}}`;
    document.head.append(st);
  }
  const $s = id => document.getElementById(id);
  function hud() {
    const h = $s('scnHud'); if (!h) return; const T = S.trial;
    if (!T) { h.style.display = 'none'; return; }
    h.style.display = 'flex';
    h.innerHTML = `<b>開発</b><span class="scnNm">${esc(S.scn.name.slice(0, 14))}</span><span>${T.idx + 1 - (S.target - S.N)} / ${S.N}</span><span>${T.steps.length - 1}手</span><button id="scnRedo">やり直し</button><button id="scnSkip">スキップ</button><button id="scnFin">完了</button><button id="scnStop">中止</button>`;
    $s('scnRedo').onclick = redo; $s('scnSkip').onclick = skip; $s('scnFin').onclick = () => finishTrial('manual'); $s('scnStop').onclick = () => { if (confirm('記録を中止しますか？（この試行は保存されません）')) stopRun(); };
  }
  function showDone(rec) {
    const tags = S.scn.tags || [], el = $s('scnDone'), n = rec.idx + 1 - (S.target - S.N);
    el.innerHTML = `<div class="scnBox"><h3>試行 ${n} / ${S.N} を記録します</h3>
<div><small>${rec.steps.length - 1}手 ・ ${(rec.durationMs / 1000).toFixed(0)}秒${rec.redos ? ' ・やり直し' + rec.redos + '回' : ''}</small></div>
<h4>満足度（任意<span class="scnKb">：キー 1 / 2 / 3</span>）</h4><div class="scnRow" id="scnRate">${[['◎', 3], ['○', 2], ['△', 1]].map(([l, v], i) => `<span class="scnChip" data-v="${v}">${i + 1} ${l}</span>`).join('')}</div>
${tags.length ? `<h4>やろうとしたこと（任意）</h4><div class="scnRow" id="scnTags">${tags.map((t, i) => `<span class="scnChip" data-t="${esc(t)}">${esc(t)}</span>`).join('')}</div>` : ''}
<h4>メモ（任意）</h4><input type="text" id="scnNote" style="width:100%" placeholder="例：サイドに◯◯が落ちたので△△に切り替えた">
<div class="scnRow" style="margin-top:12px"><button class="pri" id="scnNext">${S.idx + 1 >= S.target ? '終了して書き出し' : '次の試行へ<span class="scnKb">（Enter）</span>'}</button><button id="scnRedo2">破棄してやり直す</button><button id="scnStop2" class="dng">ここで終わる</button></div></div>`;
    el.className = 'on';
    const rate = el.querySelectorAll('#scnRate .scnChip'), setRate = v => { rec.rating = rec.rating === v ? null : v; rate.forEach(c => c.classList.toggle('on', +c.dataset.v === rec.rating)); };
    rate.forEach(c => c.onclick = () => setRate(+c.dataset.v));
    el.querySelectorAll('#scnTags .scnChip').forEach(c => c.onclick = () => { const t = c.dataset.t, i = rec.tags.indexOf(t); if (i < 0) rec.tags.push(t); else rec.tags.splice(i, 1); c.classList.toggle('on', i < 0); });
    const note = $s('scnNote');
    const next = async () => {
      rec.note = note.value; removeEventListener('keydown', key, true); el.className = '';
      const fin = await commit(rec);
      if (fin) { stopRun(); try { await download(S.scn.id); } catch (e) { console.error(e); } openPanel('目標の試行回数に達しました。記録を書き出しました。'); }
      else beginTrial(S.idx, seedOf(S.idx));
    };
    const key = ev => {
      if (ev.target === note && ev.key !== 'Enter') return;
      if (ev.key === 'Enter') { ev.preventDefault(); ev.stopPropagation(); next(); }
      else if (['1', '2', '3'].includes(ev.key)) { ev.preventDefault(); setRate(4 - +ev.key); }
    };
    addEventListener('keydown', key, true);
    $s('scnNext').onclick = next;
    $s('scnRedo2').onclick = () => { removeEventListener('keydown', key, true); S.last = null; redo(); };
    $s('scnStop2').onclick = async () => { rec.note = note.value; removeEventListener('keydown', key, true); await commit(rec); stopRun(); openPanel('この試行までを保存しました。'); };
  }
  function closeDone() { const el = $s('scnDone'); if (el) { el.className = ''; el.innerHTML = ''; } }

  async function openPanel(msg) {
    const el = $s('scnPanel'), why = (() => { try { return capturable(); } catch (e) { return String(e.message || e); } })();
    const list = (await Store.listScenarios()).sort((a, b) => (b.createdAt > a.createdAt ? 1 : -1));
    const counts = {}; for (const s of list) counts[s.id] = await Store.count(s.id);
    const pers = await Store.persistent();
    el.innerHTML = `<div class="scnBox"><div class="scnRow" style="justify-content:space-between"><h3 style="margin:0">開発：固定局面の記録</h3><button id="scnClose">閉じる</button></div>
${msg ? `<div style="color:#166534;font-size:13px;margin:6px 0">${esc(msg)}</div>` : ''}
${pers ? '' : '<div class="scnErr">このブラウザでは保存領域が使えません。記録は書き出すまでメモリ上にのみあります。</div>'}
<h4>いまの局面を固定する</h4>
<div class="scnRow"><input type="text" id="scnName" placeholder="名前（例：後攻T1 ルカリオ手札A）" style="flex:1;min-width:180px"><button class="pri" id="scnCap" ${why ? 'disabled' : ''}>固定する</button></div>
<div class="scnRow"><input type="text" id="scnTagsIn" placeholder="「やろうとしたこと」の候補（任意・読点または , 区切り）" style="flex:1"></div>
<div class="scnErr" id="scnCapErr">${esc(why || '')}</div>
<small>固定されるのは、盤面と相手側のすべて。手札は「固定」「一部入れ替え」「全部配り直し」から選べます。試行のたびに、山札の順番とサイドの中身は入れ替わります。</small>
<h4>保存した局面</h4>
${list.length ? list.map(s => `<div class="scnItem" data-id="${esc(s.id)}"><b>${esc(s.name)}</b><br><small>${esc(s.label || '')} ・ 手札${s.info ? s.info.handN : '?'}枚 ・ 記録済み ${counts[s.id]}回</small>
<div class="scnRow"><input type="number" class="scnN" value="200" min="1" max="2000" style="width:80px">回 <select class="scnHM" title="手札の扱い"><option value="fixed">手札は固定</option><option value="swap1">手札を1枚入れ替え</option><option value="swap2">手札を2枚入れ替え</option><option value="swap3">手札を3枚入れ替え</option><option value="all">手札も全部配り直す</option></select></div>
<div class="scnRow"><button class="pri scnGo">開始</button><button class="scnDl">記録を書き出す</button><button class="scnEx">局面ファイル</button><button class="dng scnDel">削除</button></div></div>`).join('') : '<small>まだありません。</small>'}
<h4>局面ファイルを読み込む</h4><input type="file" id="scnImp" accept=".json,.ndjson">
<div class="scnErr" id="scnErr"></div></div>`;
    el.className = 'on';
    const err = m => { $s('scnErr').textContent = m || ''; };
    $s('scnClose').onclick = () => { el.className = ''; };
    $s('scnCap').onclick = async () => {
      try {
        const tg = $s('scnTagsIn').value.split(/[、,]/).map(x => x.trim()).filter(Boolean);
        const scn = capture($s('scnName').value.trim(), { tags: tg }); await Store.putScenario(scn); openPanel('固定しました：' + scn.name);
      } catch (e) { $s('scnCapErr').textContent = e.message; }
    };
    el.querySelectorAll('.scnItem').forEach(it => {
      const id = it.dataset.id;
      it.querySelector('.scnGo').onclick = async () => {
        try {
          const scn = await Store.getScenario(id), n = +it.querySelector('.scnN').value || 200, v = it.querySelector('.scnHM').value;
          const hm = v === 'fixed' ? { mode: 'fixed' } : v === 'all' ? { mode: 'all' } : { mode: 'swap', k: +v.slice(4) };
          el.className = ''; await startRun(scn, n, hm);
        } catch (e) { err(e.message); el.className = 'on'; }
      };
      it.querySelector('.scnDl').onclick = async () => { try { await download(id); } catch (e) { err(e.message); } };
      it.querySelector('.scnEx').onclick = async () => { const s = await Store.getScenario(id); save(JSON.stringify(s), fileSafe(s.name) + '.scenario.json', 'application/json'); };
      it.querySelector('.scnDel').onclick = async () => { if (confirm('この局面と、その記録をすべて削除します。よろしいですか？')) { await Store.delScenario(id); openPanel('削除しました'); } };
    });
    $s('scnImp').onchange = async ev => { try { const f = ev.target.files[0]; if (!f) return; const o = await importScenarioText(await f.text()); openPanel('読み込みました：' + o.name); } catch (e) { err(e.message); } };
  }
  function mountUI() {
    css();
    for (const [id, cls] of [['scnHud', ''], ['scnPanel', ''], ['scnDone', '']]) { const d = document.createElement('div'); d.id = id; document.body.append(d); }
    const solo = $s('mnsolo'), b = document.createElement('button'); b.id = 'mnscn';
    b.innerHTML = '<span class="menu-icon"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="2"/><path d="M8 12h8M12 8v8"/></svg></span><span class="menu-copy"><b>開発</b><small>DEVELOPMENT</small></span><span class="menu-arrow" aria-hidden="true">↗</span>';
    solo.parentNode.insertBefore(b, $s('mnset') || solo.nextSibling);
    b.onclick = () => { try { closeMenu(); } catch (_) { } openPanel(); };
    hud();
  }

  install();
  if (hasUI()) mountUI();
  root.PokecaScenario = { VERSION, FORMAT, S, Store, capturable, capture, restore, resample, summary, startRun, nextTrial, finishTrial, commit, redo, skip, stopRun, exportNdjson, importScenarioText, openPanel };
  if (typeof module !== 'undefined') module.exports = root.PokecaScenario;
})(typeof window === 'undefined' ? globalThis : window);
