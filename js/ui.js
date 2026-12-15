/* ============================================================
 * ui.js —— 操作流、面板、存档、结算
 *
 * 交互设计（手机优先）：
 *   1. 点我方单位 → 蓝色格子=可走；点格子走；走完在底部出现"打/占领/待机"
 *   2. 打谁写明预计伤害与反击，避免"点了才知道亏"
 *   3. 走错了可"撤销移动"（还没行动前）
 *   4. 所有按钮都在底部拇指区，最小 44px，单手能按到
 * ============================================================ */
(function () {
  'use strict';

  var G = window.G, R = G.RULES, RD = G.RENDER;
  var UI = (G.UI = {});

  /* st.mode：idle 空闲 / move 选中待移动 / act 已移动待行动 /
   *          recruit 选兵种 / place 选落点 / enemy 敌军回合 / over 结束 */
  var st = {
    state: null,
    sel: null,
    pre: null,       /* 移动前的坐标，用于撤销 */
    place: null,     /* {kind, spots[]} 招兵落点 */
    recruitAt: null, /* 正在招兵的城堡坐标 */
    mode: 'idle',
    busy: false
  };

  UI.st = st;

  var el = {};

  /* ---------------- 初始化 ---------------- */

  UI.init = function () {
    el.turnLabel = document.getElementById('turnLabel');
    el.goldLabel = document.getElementById('goldLabel');
    el.armyLabel = document.getElementById('armyLabel');
    el.sideLabel = document.getElementById('sideLabel');
    el.panelBody = document.getElementById('panelBody');
    el.btnEndTurn = document.getElementById('btnEndTurn');
    el.btnRestart = document.getElementById('btnRestart');
    el.btnHelp = document.getElementById('btnHelp');
    el.overlay = document.getElementById('overlay');
    el.overlayCard = document.getElementById('overlayCard');
    el.board = document.getElementById('board');

    el.board.addEventListener('pointerdown', onBoardTap);
    el.panelBody.addEventListener('click', onPanelClick);
    el.overlayCard.addEventListener('click', onOverlayClick);
    el.btnEndTurn.addEventListener('click', endTurn);
    el.btnRestart.addEventListener('click', askRestart);
    el.btnHelp.addEventListener('click', showRules);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (st.mode === 'move' || st.mode === 'act') { clearSel(); renderAll(); }
      }
    });

    showStart();
  };

  /* ---------------- 开始页 / 浮层 ---------------- */

  function hasSave() { return !!readSave(); }

  function showStart() {
    var saved = hasSave();
    el.overlay.hidden = false;
    el.overlayCard.innerHTML =
      '<h1>远古帝国</h1>' +
      '<p class="sub">单 场 战 棋 · 12 × 9</p>' +
      '<div class="stack">' +
        '<button class="btn btn-primary" data-act="new">开始新战斗</button>' +
        (saved ? '<button class="btn" data-act="continue">继续上一局</button>' : '') +
        '<button class="btn btn-ghost" data-act="rules">玩法说明</button>' +
      '</div>';
  }

  function showRules() {
    /* 兵种表直接从 data.js 生成，改数值时不用回来改文案 */
    var unitRows = Object.keys(G.UNITS).map(function (k) {
      var d = G.UNITS[k];
      var price = d.cost ? d.cost + ' 金' : '开局自带';
      return '<li><b>' + d.name + '</b>（' + price + '）— ' + d.desc +
        '<br><span style="color:var(--muted)">血 ' + d.hp + ' · 攻 ' + d.atk + ' · 防 ' + d.def +
        ' · 移 ' + d.mov + ' · 射程 ' + d.minRange + '-' + d.maxRange + '</span></li>';
    }).join('');

    el.overlay.hidden = false;
    el.overlayCard.innerHTML =
      '<h2>玩法说明</h2>' +
      '<div class="rules">' +
        '<h3>目标</h3>' +
        '<ul>' +
          '<li>攻下右上角的<b>敌军城堡</b>，或全歼敌军 → 胜利</li>' +
          '<li>自己的城堡被夺，或我军全灭 → 失败</li>' +
        '</ul>' +
        '<h3>操作</h3>' +
        '<ul>' +
          '<li>点我方单位 → 点<b>蓝色格子</b>移动（走完还能再行动一次）</li>' +
          '<li>移动后底部会列出<b>攻击目标</b>，按钮上直接写预计伤害与反击</li>' +
          '<li>站在村庄/城堡上可以<b>占领</b>，耐久打空就易主</li>' +
          '<li>点自己的城堡可以<b>招兵</b>，新兵当回合不能动</li>' +
          '<li>走错了点<b>撤销移动</b>（只要还没出手）</li>' +
        '</ul>' +
        '<h3>规则要点</h3>' +
        '<ul>' +
          '<li>每回合每个单位只能行动一次；结束回合后敌军行动</li>' +
          '<li>地形有防御加成：森林 +2、丘陵 +3、村庄 +2、城堡 +3</li>' +
          '<li>被打时射程够得着就会<b>反击</b>（法师无视地形防御）</li>' +
          '<li>河流只能从两座桥过；村庄每回合产 30 金，城堡产 40 金</li>' +
          '<li>限 ' + G.CONFIG.turnLimit + ' 回合：打满还没分出胜负，就按"建筑 + 兵力"结算</li>' +
        '</ul>' +
        '<h3>兵种</h3>' +
        '<ul>' + unitRows + '</ul>' +
      '</div>' +
      '<div class="stack"><button class="btn btn-primary" data-act="closeOverlay">明白了</button></div>';
  }

  function showResult(win) {
    var s = st.state;
    var byTime = s.turn > G.CONFIG.turnLimit;
    el.overlay.hidden = false;
    el.overlayCard.innerHTML =
      '<h2 style="color:' + (win ? 'var(--gold)' : '#e88b7f') + '">' + (win ? '胜 利' : '战 败') + '</h2>' +
      '<p class="sub">' +
        (byTime ? '打满 ' + G.CONFIG.turnLimit + ' 回合，按建筑与兵力结算' :
          (win ? '敌城已破，边境归你' : '主城失守，全军溃散')) +
      '</p>' +
      '<div class="result-stats">' +
        '<div><b>' + s.turn + '</b><span>回合数</span></div>' +
        '<div><b>' + s.stats.player.kills + '</b><span>击杀</span></div>' +
        '<div><b>' + s.stats.player.lost + '</b><span>损失</span></div>' +
      '</div>' +
      '<div class="stack">' +
        '<button class="btn btn-primary" data-act="new">再来一局</button>' +
        '<button class="btn btn-ghost" data-act="closeOverlay">看看棋盘</button>' +
      '</div>';
  }

  function closeOverlay() { el.overlay.hidden = true; }

  function onOverlayClick(e) {
    var btn = e.target.closest('[data-act]');
    if (!btn) return;
    var act = btn.dataset.act;
    if (act === 'new') { closeOverlay(); newGame(); }
    else if (act === 'continue') { closeOverlay(); continueGame(); }
    else if (act === 'rules') { showRules(); }
    else if (act === 'closeOverlay') { closeOverlay(); }
    else if (act === 'confirmRestart') { closeOverlay(); newGame(); }
  }

  function askRestart() {
    el.overlay.hidden = false;
    el.overlayCard.innerHTML =
      '<h2>重开这一局？</h2>' +
      '<p class="sub">当前兵力、金币和已占建筑都会重置</p>' +
      '<div class="stack">' +
        '<button class="btn btn-danger" data-act="confirmRestart">确认重开</button>' +
        '<button class="btn btn-ghost" data-act="closeOverlay">取消</button>' +
      '</div>';
  }

  /* ---------------- 开局 / 存档 ---------------- */

  function newGame() {
    st.state = R.newGame();
    st.sel = null; st.pre = null; st.place = null; st.recruitAt = null;
    st.mode = 'idle'; st.busy = false;
    R.startTurn(st.state, 'player'); /* 第一回合也发钱，双方起点一致 */
    save();
    renderAll();
  }

  function continueGame() {
    var s = readSave();
    if (!s) { newGame(); return; }
    st.state = s;
    st.sel = null; st.pre = null; st.place = null; st.recruitAt = null;
    st.mode = s.side === 'player' ? 'idle' : 'enemy';
    st.busy = false;
    renderAll();

    /* 上次可能正好在敌军回合被关掉：把这一回合跑完，否则会卡在"敌军行动中" */
    if (s.side === 'enemy') runEnemyTurn();
  }

  function save() {
    try { localStorage.setItem(G.SAVE_KEY, JSON.stringify(st.state)); } catch (e) { /* 隐私模式写不进去就跳过 */ }
  }

  function readSave() {
    try {
      var raw = localStorage.getItem(G.SAVE_KEY);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || s.version !== 1 || !s.map || !s.units || !s.buildings) return null;
      if (s.result) return null; /* 已结束的局不再续 */
      return s;
    } catch (e) { return null; }
  }

  function clearSave() {
    try { localStorage.removeItem(G.SAVE_KEY); } catch (e) {}
  }

  /* ---------------- 棋盘点击 ---------------- */

  function onBoardTap(e) {
    e.preventDefault();
    var p = RD.pick(e.clientX, e.clientY);
    if (!p) return;
    RD.tapFx(p.c, p.r);
    var s = st.state;
    if (!s || st.busy || s.result || s.side !== 'player') return;

    if (st.mode === 'place') { placeAt(p.c, p.r); return; }

    var here = R.unitAt(s, p.c, p.r);

    /* 已移动待行动：只能点射程内的敌人，其余忽略（逼玩家先做决定） */
    if (st.mode === 'act') {
      if (here && here.side === 'enemy' && R.canHit(st.sel, here)) doAttack(here);
      else toast('先选择：攻击 / 占领 / 待机');
      return;
    }

    if (st.mode === 'move' || st.mode === 'idle') {
      var k = p.c + ',' + p.r;

      /* 点可走格 → 移动 */
      if (st.mode === 'move' && st.moveTiles && st.moveTiles[k]) { doMove(p.c, p.r); return; }

      /* 点自己另一个单位 → 换选中 */
      if (here && here.side === 'player') {
        if (here.acted) { toast('这名单位本回合已行动'); return; }
        selectUnit(here);
        return;
      }

      /* 点自己城堡 → 招兵 */
      var b = R.buildingAt(s, p.c, p.r);
      if (b && b.type === 'castle' && b.owner === 'player') {
        openRecruit(p.c, p.r);
        return;
      }

      /* 点敌人：射程内直接原地开打；打不到就只看信息 */
      if (here) {
        if (st.sel && R.canHit(st.sel, here)) { attackInPlace(here); return; }
        inspectUnit(here);
        return;
      }

      if (st.mode === 'move') { clearSel(); renderAll(); }
    }
  }

  function selectUnit(u) {
    st.sel = u;
    st.pre = null;
    st.mode = 'move';
    var mv = R.moveRange(st.state, u);
    st.moveTiles = mv.stops;
    /* 同时标出"原地就能打到的敌人"，允许不移动直接出手 */
    var targets = st.state.units.filter(function (t) {
      return t.side !== 'player' && R.canHit(u, t);
    });
    RD.view = { sel: u, moves: mv.stops, targets: targets };
    renderAll();
  }

  /* 不移动，直接在当前位置攻击（战棋里的常规操作，省一次点击） */
  function attackInPlace(target) {
    st.mode = 'act';
    st.pre = null;
    updateActView();
    renderAll();
    doAttack(target);
  }

  function clearSel() {
    st.sel = null;
    st.pre = null;
    st.mode = st.state && st.state.side === 'player' ? 'idle' : st.mode;
    st.moveTiles = null;
    RD.view = null;
  }

  /* ---------------- 玩家动作 ---------------- */

  async function doMove(c, r) {
    var u = st.sel;
    if (!u) return;
    var path = R.pathTo(st.state, u, c, r);

    st.busy = true;
    if (st.mode === 'move') { st.pre = { c: u.c, r: u.r }; }
    await RD.flyUnit(u, path);
    u.c = c;
    u.r = r;
    st.mode = 'act';
    st.busy = false;
    updateActView();
    renderAll();
    save();
  }

  /* 移动后：高亮攻击覆盖范围与可打目标 */
  function updateActView() {
    var u = st.sel;
    if (!u) { RD.view = null; return; }
    var A = G.UNITS[u.kind];
    var tiles = {};
    for (var r = 0; r < G.ROWS; r++) {
      for (var c = 0; c < G.COLS; c++) {
        var d = Math.max(Math.abs(c - u.c), Math.abs(r - u.r));
        if (d >= A.minRange && d <= A.maxRange) tiles[c + ',' + r] = true;
      }
    }
    var targets = st.state.units.filter(function (t) {
      return t.side !== 'player' && R.canHit(u, t);
    });
    RD.view = { sel: u, attackTiles: tiles, targets: targets };
  }

  async function doAttack(target) {
    if (st.busy) return;
    var u = st.sel;
    if (!u) return;
    st.busy = true;
    renderAll();
    await resolveAttack(u, target);

    if (st.state.units.indexOf(u) >= 0) u.acted = true;
    st.busy = false;
    clearSel();
    renderAll();
    save();
    afterPlayerAction();
  }

  /* 攻击结算（双方共用）：突刺 → 伤害飘字 → 反击 → 可能阵亡 */
  async function resolveAttack(u, t) {
    await RD.lunge(u, t);
    var res = R.rollAttack(st.state, u, t);
    var dead = res.defenderDead;

    t.hp = Math.max(0, t.hp - res.dmg);
    RD.hitFx(t.c, t.r, '-' + res.dmg, '#ffd6cf');
    await RD.wait(dead ? 210 : 300);

    if (dead) {
      RD.puff(t.c, t.r);
      R.removeUnit(st.state, t);
      st.state.stats[u.side].kills++;
      await RD.wait(220);
      return;
    }

    if (res.counter > 0) {
      var cdead = res.attackerDead;
      u.hp = Math.max(0, u.hp - res.counter);
      RD.hitFx(u.c, u.r, '-' + res.counter, '#ffd490');
      await RD.wait(cdead ? 210 : 300);
      if (cdead) {
        RD.puff(u.c, u.r);
        R.removeUnit(st.state, u);
        st.state.stats[t.side].kills++;
        await RD.wait(200);
      }
    }
  }

  async function doCapture() {
    if (st.busy) return;
    var u = st.sel;
    if (!u) return;
    var prev = R.capturePreview(st.state, u);
    if (!prev) return;

    st.busy = true;
    var res = R.capture(st.state, u);
    RD.hitFx(u.c, u.r, '-' + res.dmg, '#ffd490');
    await RD.wait(360);

    u.acted = true;
    st.busy = false;
    clearSel();
    renderAll();
    save();

    if (res.flipped) {
      var name = res.building.type === 'castle' ? '城堡' : '村庄';
      toast('已占领' + name);
    }
    afterPlayerAction();
  }

  function doWait() {
    if (!st.sel) return;
    st.sel.acted = true;
    clearSel();
    renderAll();
    save();
    afterPlayerAction();
  }

  function undoMove() {
    if (!st.sel || !st.pre) return;
    st.sel.c = st.pre.c;
    st.sel.r = st.pre.r;
    st.pre = null;
    st.mode = 'move';
    st.moveTiles = R.moveRange(st.state, st.sel).stops;
    RD.view = { sel: st.sel, moves: st.moveTiles };
    renderAll();
  }

  /* 每次玩家行动后统一收尾：判胜负 → 刷新 → 存档 */
  function afterPlayerAction() {
    var r = R.checkEnd(st.state);
    if (r) { endGame(r); return; }
    if (st.state.units.every(function (u) { return u.side !== 'player' || u.acted; })) {
      toast('我方单位都行动过了，可以结束回合');
    }
  }

  function endGame(result) {
    st.mode = 'over';
    st.busy = false;
    clearSave();
    renderAll();
    if (result === 'win') showResult(true);
    else showResult(false);
  }

  /* ---------------- 招兵 ---------------- */

  function openRecruit(c, r) {
    clearSel();
    st.recruitAt = { c: c, r: r };
    st.mode = 'recruit';
    RD.view = null;
    renderAll();
  }

  function pickRecruit(kind) {
    var s = st.state;
    var key = st.recruitAt.c + ',' + st.recruitAt.r;
    var spots = R.recruitSpots(s, 'player', key);
    var def = G.UNITS[kind];
    if (!def) return;
    if (s.gold.player < def.cost) { toast('金币不够，还差 ' + (def.cost - s.gold.player)); return; }
    if (!spots.length) { toast('城堡周围没有空格，先挪开一个单位'); return; }

    st.place = { kind: kind, spots: spots };
    st.mode = 'place';
    var map = {};
    spots.forEach(function (k) { map[k] = true; });
    RD.view = { recruit: map };
    renderAll();
  }

  function placeAt(c, r) {
    var k = c + ',' + r;
    if (!st.place || st.place.spots.indexOf(k) < 0) return;
    var def = G.UNITS[st.place.kind];
    var u = R.recruit(st.state, 'player', st.place.kind, c, r);
    if (!u) return;
    st.place = null;
    st.mode = 'idle';
    RD.view = null;
    RD.puff(c, r);
    renderAll();
    save();
    toast('已招募 ' + def.name + '（本回合不能行动）');
    afterPlayerAction();
  }

  /* ---------------- 结束回合与敌军 AI ---------------- */

  async function endTurn() {
    var s = st.state;
    if (!s || st.busy || s.result || s.side !== 'player') return;

    clearSel();
    R.startTurn(s, 'enemy'); /* 敌军收入 + 重置行动 */
    save();
    await runEnemyTurn();
  }

  /* 敌军整回合：招兵 → 逐个走位/攻击。拆成独立函数，
     这样"存档时正在敌军回合"被中途关掉也能从继续游戏里跑完，不会卡死。 */
  async function runEnemyTurn() {
    var s = st.state;
    st.mode = 'enemy';
    st.busy = true;
    renderAll();

    await RD.wait(360);

    var acts = R.planAI(s);
    for (var i = 0; i < acts.length; i++) {
      await applyAIAction(acts[i]);
      if (R.checkEnd(s)) break;
      await RD.wait(140);
    }

    if (s.result) { st.busy = false; endGame(s.result); return; }

    s.turn++;
    R.startTurn(s, 'player');
    st.mode = 'idle';
    st.busy = false;
    RD.view = null;
    renderAll();
    save();

    /* 打满回合上限：立刻按结算分判定，不再让玩家多走一轮 */
    if (R.checkEnd(s)) { endGame(s.result); return; }

    toast('第 ' + s.turn + ' 回合：我方行动');
  }

  async function applyAIAction(a) {
    var s = st.state;
    if (a.t === 'recruit') {
      R.recruit(s, 'enemy', a.kind, a.c, a.r);
      RD.puff(a.c, a.r);
      return;
    }

    var u = R.unitById(s, a.id);
    if (!u) return;

    if (a.t === 'move') {
      if (u.c === a.c && u.r === a.r) return;
      var path = R.pathTo(s, u, a.c, a.r);
      await RD.flyUnit(u, path);
      u.c = a.c;
      u.r = a.r;
      return;
    }

    if (a.t === 'attack') {
      var t = R.unitById(s, a.targetId);
      if (!t) return;
      await resolveAttack(u, t);
      if (R.unitById(s, u.id)) u.acted = true;
      return;
    }

    if (a.t === 'capture') {
      var res = R.capture(s, u);
      if (res) RD.hitFx(u.c, u.r, '-' + res.dmg, '#ffd490');
      await RD.wait(300);
      u.acted = true;
    }
  }

  /* ---------------- 渲染 ---------------- */

  function renderAll() {
    var s = st.state;
    RD.set(s);

    if (s) {
      el.turnLabel.textContent = '第 ' + s.turn + '/' + G.CONFIG.turnLimit + ' 回合';
      el.goldLabel.innerHTML = '金币 <b>' + s.gold.player + '</b>';
      var mine = 0;
      s.units.forEach(function (u) { if (u.side === 'player') mine++; });
      el.armyLabel.innerHTML = '兵力 <b>' + mine + '</b>';
      el.sideLabel.textContent = s.side === 'player' ? '我方回合' : '敌军回合';
      el.sideLabel.className = 'hud-banner ' + (s.side === 'player' ? 'player' : 'enemy');
      el.btnEndTurn.disabled = s.side !== 'player' || st.busy || !!s.result;
    }

    el.panelBody.innerHTML = panelHTML();
  }

  function panelHTML() {
    var s = st.state;
    if (!s) return '<p class="hint">准备中…</p>';
    if (s.result) return '<p class="hint">本局已结束，点"重开"再来一局。</p>';
    if (st.mode === 'enemy') {
      return '<div class="ai-thinking"><span class="ai-dot"></span>敌军行动中…</div>' +
             '<p class="hint" style="margin-top:6px">趁这段时间看一下地形：桥头是最容易被打的地方。</p>';
    }
    if (st.mode === 'recruit') return recruitHTML();
    if (st.mode === 'place') return placeHTML();
    if (st.sel && (st.mode === 'act' || st.mode === 'move')) return actionHTML();
    if (st.inspect) return inspectHTML();
    return idleHTML();
  }

  function hpColor(ratio) {
    return ratio > 0.6 ? '#63c07d' : ratio > 0.3 ? '#e0b13c' : '#d9483b';
  }

  function unitCardHTML(u, opts) {
    opts = opts || {};
    var def = G.UNITS[u.kind];
    var ratio = Math.max(0, u.hp / def.hp);
    var terrain = R.tileDef(st.state, u.c, u.r);
    var badge = u.side === 'player' ? 'player' : 'enemy';
    var initial = def.name.charAt(0);
    return '<div class="unit-card">' +
      '<div class="unit-badge ' + badge + '">' + initial + '</div>' +
      '<div class="unit-main">' +
        '<div class="unit-name">' + def.name +
          '<small>' + (u.side === 'player' ? '我方' : '敌军') + ' · HP ' + Math.max(0, u.hp) + '/' + def.hp + '</small>' +
        '</div>' +
        '<div class="hp-bar"><i style="width:' + (ratio * 100) + '%;background:' + hpColor(ratio) + '"></i></div>' +
        '<div class="unit-stats">' +
          '<span>攻 <b>' + def.atk + '</b></span>' +
          '<span>防 <b>' + def.def + '</b></span>' +
          '<span>移动 <b>' + def.mov + '</b></span>' +
          '<span>地形 <b>' + (terrain ? terrain.name : '—') + (terrain && terrain.def ? ' +' + terrain.def : '') + '</b></span>' +
          (u.acted ? '<span class="acted">本回合已行动</span>' : '') +
        '</div>' +
      '</div>' +
    '</div>' + (opts.after || '');
  }

  function idleHTML() {
    var s = st.state;
    var done = s.units.filter(function (u) { return u.side === 'player' && u.acted; }).length;
    var total = s.units.filter(function (u) { return u.side === 'player'; }).length;
    return '<p class="hint">点<b>我方单位</b>移动或攻击 · 点<b>城堡</b>招兵</p>' +
      '<p class="hint" style="margin-top:4px">已行动 ' + done + '/' + total +
      ' · 村庄每回合 +30 金，城堡 +40 金</p>';
  }

  /* 移动中 / 移动后共用的行动面板：
     两个阶段唯一的区别是"还能不能再走"，所以合并成一套按钮，
     让玩家可以"不移动直接打"，少一次点击。 */
  function actionHTML() {
    var s = st.state, u = st.sel;
    var targets = s.units.filter(function (t) { return t.side !== 'player' && R.canHit(u, t); });
    var actions = '';

    targets.forEach(function (t) {
      var pv = R.previewAttack(s, u, t);
      var label = '打 ' + G.UNITS[t.kind].name + ' · -' + pv.dmg +
        (pv.kill ? '（击杀）' : (pv.counter ? ' / 反击 -' + pv.counter : ' / 无反'));
      actions += '<button class="btn" data-act="attack" data-id="' + t.id + '">' + label + '</button>';
    });

    var cap = R.capturePreview(s, u);
    if (cap) {
      actions += '<button class="btn" data-act="capture">占领' +
        (cap.building.type === 'castle' ? '城堡' : '村庄') +
        (cap.flip ? '（本回合拿下）' : '（剩 ' + cap.remain + '）') + '</button>';
    }

    actions += '<button class="btn" data-act="wait">待机</button>';
    if (st.pre) actions += '<button class="btn btn-ghost" data-act="undo">撤销移动</button>';
    if (st.mode === 'move') actions += '<button class="btn btn-ghost" data-act="cancel">取消</button>';

    var hint = st.mode === 'move'
      ? '<p class="hint" style="margin-top:8px">点<b>蓝色格子</b>移动，或直接用上面的按钮原地行动</p>'
      : (targets.length || cap ? '' : '<p class="hint" style="margin-top:8px">附近没有能打的目标，待机结束这个单位。</p>');

    return unitCardHTML(u, { after: '<div class="actions">' + actions + '</div>' + hint });
  }

  function recruitHTML() {
    var s = st.state;
    var money = s.gold.player;
    var items = G.RECRUITABLE.map(function (k) {
      var d = G.UNITS[k];
      var lack = money < d.cost;
      return '<button class="recruit-item" data-act="recruit" data-kind="' + k + '"' + (lack ? ' disabled' : '') + '>' +
        '<span class="ri-name">' + d.name + ' <span class="price">' + d.cost + ' 金</span></span>' +
        '<small class="ri-stat">攻 ' + d.atk + ' · 防 ' + d.def + ' · 移 ' + d.mov + ' · 射 ' + d.maxRange + '</small>' +
      '</button>';
    }).join('');

    return '<div class="panel-head">' +
        '<p class="section-title">城堡招兵 · 现有 ' + money + ' 金</p>' +
        '<button class="link-btn" data-act="close">关闭</button>' +
      '</div>' +
      '<div class="recruit-grid">' + items + '</div>';
  }

  function placeHTML() {
    var d = G.UNITS[st.place.kind];
    return '<p class="hint">点<b>绿色格子</b>放下 ' + d.name + '（' + d.cost + ' 金，本回合不能行动）</p>' +
      '<div class="actions"><button class="btn btn-ghost" data-act="cancelPlace">取消</button></div>';
  }

  function inspectHTML() {
    var u = st.inspect;
    return unitCardHTML(u, {
      after: '<div class="actions"><button class="btn btn-ghost" data-act="closeInspect">关闭</button></div>'
    });
  }

  function inspectUnit(u) {
    st.inspect = u;
    renderAll();
  }

  /* ---------------- 面板事件 ---------------- */

  function onPanelClick(e) {
    var btn = e.target.closest('[data-act]');
    if (!btn || btn.disabled) return;
    var act = btn.dataset.act;

    if (act === 'attack') {
      var t = R.unitById(st.state, +btn.dataset.id);
      if (t) doAttack(t);
    } else if (act === 'capture') {
      doCapture();
    } else if (act === 'wait') {
      doWait();
    } else if (act === 'undo') {
      undoMove();
    } else if (act === 'cancel') {
      clearSel(); renderAll();
    } else if (act === 'recruit') {
      pickRecruit(btn.dataset.kind);
    } else if (act === 'cancelPlace') {
      st.place = null; st.mode = 'recruit'; RD.view = null; renderAll();
    } else if (act === 'close') {
      st.mode = 'idle'; st.recruitAt = null; RD.view = null; renderAll();
    } else if (act === 'closeInspect') {
      st.inspect = null; renderAll();
    }
  }

  /* ---------------- 轻提示 ---------------- */

  var toastTimer = null;
  function toast(msg) {
    var d = document.getElementById('uiToast');
    if (!d) {
      d = document.createElement('div');
      d.id = 'uiToast';
      d.className = 'toast';
      document.body.appendChild(d);
    }
    d.textContent = msg;
    /* 重启动画：先置 none 再强制回流，否则连续提示不会重新播放 */
    d.style.animation = 'none';
    void d.offsetWidth;
    d.style.animation = '';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      if (d.parentNode) d.parentNode.removeChild(d);
    }, 1500);
  }

  UI.newGame = newGame;
  UI.continueGame = continueGame;
  UI.showRules = showRules;
  UI.toast = toast;
})();
