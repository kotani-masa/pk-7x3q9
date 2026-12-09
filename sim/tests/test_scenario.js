'use strict';
/* 固定局面ラボ（scenario/scenario.js）：固定・復元・再シャッフル・自動記録・書き出しのテスト（画面なし） */
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const {Sim}=require('../lib/headless.js'),D=require('../lib/decks.js');
const file=path.join(root,'scenario/scenario.js'),src=fs.readFileSync(file,'utf8');
new vm.Script(src,{filename:'scenario/scenario.js'});
assert(fs.readFileSync(path.join(root,'index.html'),'utf8').includes('<script src="scenario/scenario.js"></script>'),'index.html must load scenario/scenario.js');
(async()=>{
  const sim=new Sim(),ctx=sim.open({decks:[D.zoroark,D.dragapult],seed:11,extraScripts:[src]});
  const ev=s=>ctx.__dbg(s);
  // 後攻1ターン目（相手の1ターン目が終わった直後）まで進める
  await ev(`(async()=>{window.PokecaMatchRecorder=null;CPU.on=1;CPU.who=[1,1];CPU.srch=0;NET.on=0;G.mode='play';CPU.d=0;HS={push(){},pop(){},shift(){},length:0};
    const decks=${JSON.stringify([D.zoroark,D.dragapult])};P[0].cards=decks[0];P[1].cards=decks[1];CPUX.opt=[{},{}];
    [0,1].forEach(z=>{cur=z;start()});cur=0;cpuBind();const w=Math.random()<.5?0:1;G.fp=cpuOrder(w)?w:1-w;let g=0;
    while(!G.over&&g++<6000){SIDEFLY=null;FLIPEND=0;FXEND=0;MULLQ.length=0;mullCheck();if(G.mdraw)mdrawAsk();
      if(TE||(G.act===undefined&&!P.some(p=>p.phase==='setup'))){await new Promise(r=>setTimeout(r,0));continue}
      const c=CTRL();if(P[c].phase==='setup'){await cpuSetup(c);continue}
      if(P[c].phase==='play'&&G.act===c){if(G.turn>=2)break;await cpuTurn(c)}else break}})()`);
  const SC=ctx.PokecaScenario;
  assert.equal(SC.capturable(),null,'capturable at the second player\'s turn');
  const scn=SC.capture('テスト局面');
  assert.equal(JSON.stringify(scn.resample),JSON.stringify([{p:scn.owner,zones:['deck','side']}]));
  await SC.Store.putScenario(scn);
  const snap=scn.snapshot,o=scn.owner,strip=p=>JSON.stringify(p,(k,v)=>k==='deck'||k==='side'||k==='dko'?undefined:v);
  // 1) 再シャッフルは seed で決まり、見えている情報は変わらない
  const orders=[];
  for(const seed of [1,1,2,3]){
    SC.restore(scn);SC.resample(scn.resample,seed);
    const st=JSON.parse(await ev('JSON.stringify(P)'));
    orders.push(JSON.stringify([st[o].deck.map(c=>c.u),st[o].side.map(c=>c.u)]));
    assert.equal(st[o].hand.length,snap.P[o].hand.length);
    assert.equal(strip(st[o].hand),strip(snap.P[o].hand),'own hand fixed');assert.equal(JSON.stringify(st[o].piles),JSON.stringify(snap.P[o].piles),'own board fixed');
    assert.equal(JSON.stringify(st[1-o]),JSON.stringify(snap.P[1-o]),'opponent side untouched');
    assert.equal(st[o].deck.length,snap.P[o].deck.length);assert.equal(st[o].side.length,snap.P[o].side.length);
    assert.deepEqual([...st[o].deck,...st[o].side].map(c=>c.u).sort(),[...snap.P[o].deck,...snap.P[o].side].map(c=>c.u).sort(),'same unseen cards');
    assert.equal(await ev('P[%d].dko'.replace('%d',o)),snap.P[o].dko,'deck-out flag untouched');
  }
  assert.equal(orders[0],orders[1],'same seed → same order');assert.notEqual(orders[0],orders[2]);assert.notEqual(orders[2],orders[3]);
  // 1b) 手札の入れ替え：枚数と全体のカード集合は保存され、盤面・相手側は固定のまま
  for(const [hm,expectK] of [[{mode:'swap',k:2},2],[{mode:'swap',k:0},0],[{mode:'all'},snap.P[o].hand.length]]){
    SC.restore(scn);const info=SC.resample(scn.resample,7,hm);
    const st=JSON.parse(await ev('JSON.stringify(P)')),u=x=>x.map(c=>c.u);
    assert.equal(st[o].hand.length,snap.P[o].hand.length);assert.equal(st[o].deck.length,snap.P[o].deck.length);assert.equal(st[o].side.length,snap.P[o].side.length);
    assert.equal(u(st[o].hand).filter((x,i)=>x!==snap.P[o].hand[i].u).length,expectK,'hand cards replaced: '+hm.mode+expectK);
    assert.deepEqual([...u(st[o].hand),...u(st[o].deck),...u(st[o].side)].sort(),[...u(snap.P[o].hand),...u(snap.P[o].deck),...u(snap.P[o].side)].sort(),'all unseen+hand cards preserved');
    assert.equal(JSON.stringify(st[o].piles),JSON.stringify(snap.P[o].piles));assert.equal(JSON.stringify(st[1-o]),JSON.stringify(snap.P[1-o]));
    assert.equal(info[o].hand?info[o].hand.in.length:0,expectK);
  }
  SC.restore(scn);SC.resample(scn.resample,7,{mode:'swap',k:2});const h7=await ev('JSON.stringify(P[%d].hand.map(c=>c.u))'.replace('%d',o));
  SC.restore(scn);SC.resample(scn.resample,7,{mode:'swap',k:2});assert.equal(await ev('JSON.stringify(P[%d].hand.map(c=>c.u))'.replace('%d',o)),h7,'swap is reproducible from seed');
  // 2) ターン終了で試行が終わる（ターンは進めない）。保存・次の試行・書き出し
  const N=3;await SC.startRun(scn,N,{mode:'swap',k:1});const seeds=[],sides=new Set(),hands=new Set();
  for(let i=0;i<N;i++){
    const T=SC.S.trial;assert(T&&!T.done);seeds.push(T.seed);
    await ev('act(()=>{const q=me();q.trash.push(q.hand.pop())})');          // 人間の操作の代わり
    const turn0=await ev('G.turn');await ev('endTurn()');
    assert.equal(await ev('G.turn'),turn0,'the turn must not advance after the trial ends');
    const rec=SC.S.last;assert.equal(rec.idx,i);assert.equal(rec.endReason,'end-turn');assert(rec.steps.length>=2);assert.equal(rec.steps[0].label,'start');
    assert.equal(rec.final.me.handN,snap.P[o].hand.length-1);assert.equal(rec.final.me.trash.length,snap.P[o].trash.length+1);
    sides.add(rec.hidden[o].side.join());hands.add(JSON.stringify(rec.steps[0].me.hand));assert.equal(rec.handMode.mode,'swap');
    const more=SC.nextTrial();assert.equal(!!more,i<N-1);
  }
  assert(hands.size>1,'hands vary between trials in swap mode');assert.equal(new Set(seeds).size,N);assert.equal(sides.size,N,'prizes differ between trials');
  assert.equal(await SC.Store.count(scn.id),N);
  const lines=(await SC.exportNdjson(scn.id)).trim().split('\n').map(l=>JSON.parse(l));
  assert.deepEqual(lines.map(l=>l.type),['header','scenario','trial','trial','trial']);
  assert.equal(lines[0].format,'pokeca-scenario-log');assert.deepEqual(lines.slice(2).map(t=>t.idx),[0,1,2]);
  // 3) 同じ seed の試行は、保存した局面から再現できる（山札・サイドの並び）
  SC.restore(scn);SC.resample(scn.resample,lines[2].seed,lines[2].handMode);
  assert.equal(JSON.stringify(JSON.parse(await ev('JSON.stringify(P)'))[o].side.map(c=>c.u)),JSON.stringify(lines[2].hidden[o].side),'trial is reproducible from seed');
  // 3b) 集計：1局面の詳細と、複数局面の一覧
  const os=require('node:os'),cp=require('node:child_process'),tmp=fs.mkdtempSync(path.join(os.tmpdir(),'scn-'));
  fs.writeFileSync(path.join(tmp,'a.ndjson'),await SC.exportNdjson(scn.id));
  const scn2={...scn,id:scn.id+'-b',name:'二つ目の局面'};await SC.Store.putScenario(scn2);
  for(const t of lines.slice(2))await SC.Store.addTrial({...t,scenario:scn2.id,run:'r2',idx:t.idx});
  fs.writeFileSync(path.join(tmp,'b.ndjson'),await SC.exportNdjson(scn2.id));
  const run=args=>cp.spawnSync(process.execPath,[path.join(root,'sim/tools/scenario_report.js'),...args],{encoding:'utf8'});
  const one=run([path.join(tmp,'a.ndjson')]),many=run([tmp]);
  assert.equal(one.status,0,one.stderr);assert(one.stdout.includes('到達した状態')&&one.stdout.includes('テスト局面'));
  assert.equal(many.status,0,many.stderr);assert(many.stdout.includes('2局面 / 6試行')&&many.stdout.includes('局面一覧')&&many.stdout.includes('手札にあったカード別の使用率'),many.stdout.slice(0,300));
  // 4) 局面ファイルの読み込み
  const imp=await SC.importScenarioText(JSON.stringify(scn));assert.equal(imp.id,scn.id);
  // 2b) 技できぜつさせると視点(cur)が相手側に切り替わる。それでも試行は終わり、ターンは進まない
  await SC.startRun(scn,3);{
    const turn0=await ev('G.turn');await ev(`cur=1-${o}`);await ev('endTurn()');
    assert.equal(await ev('G.turn'),turn0,'trial must end even when the view has flipped to the opponent');assert.equal(SC.S.last.endReason,'end-turn');
    // 手動で完了（「完了」ボタン）／決着（G.over）
    SC.nextTrial();await ev(`cur=${o}`);await SC.finishTrial('manual');assert.equal(SC.S.last.endReason,'manual');
    SC.nextTrial();await ev('act(()=>{G.over=1})');await new Promise(r=>setTimeout(r,20));assert.equal(SC.S.last.endReason,'game-over','game over ends the trial');
  }
  console.log('PASS scenario lab: fixed hand/board, seeded prize+deck resampling, auto record at turn end, ndjson export, reproducibility');
})().catch(e=>{console.error(e);process.exit(1)});
