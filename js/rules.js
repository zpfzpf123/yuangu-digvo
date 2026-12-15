/* ============================================================
 * rules.js —— 纯规则层：地形/移动/攻击/占领/经济/胜负 + 敌军 AI
 *
 * 设计约束：
 *   1. 只操作 state 对象，不碰 DOM、不做动画 —— 这样 Node 里能直接跑对局自检。
 *   2. 所有会改变局面的函数都接受 state 作为第一个参数，方便 AI 在克隆态上推演。
 *   3. 坐标统一用 "列,行" 字符串做 map 键（key）。
 * ============================================================ */
(function () {
  'use strict';

  var G = window.G;
  var R = (G.RULES = {});

  /* 8 方向（含斜向），攻击距离用切比雪夫距离 */
  var DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

  function key(c, r) { return c + ',' + r; }
  function parseKey(k) {
    var i = k.indexOf(',');
    return { c: +k.slice(0, i), r: +k.slice(i + 1) };
  }
  R.key = key;
  R.parseKey = parseKey;

  /* 深拷贝：对局状态是纯数据，JSON 往返足够且不依赖新 API */
  R.clone = function (s) { return JSON.parse(JSON.stringify(s)); };

  /* ---------------- 查询类 ---------------- */

  R.tileDef = function (s, c, r) {
    var row = s.map[r];
    if (!row || c < 0 || c >= row.length) return null;
    return G.TERRAIN[row[c]] || null;
  };

  R.unitAt = function (s, c, r) {
    for (var i = 0; i < s.units.length; i++) {
      var u = s.units[i];
      if (u.c === c && u.r === r) return u;
    }
    return null;
  };

  R.unitById = function (s, id) {
    for (var i = 0; i < s.units.length; i++) if (s.units[i].id === id) return s.units[i];
    return null;
  };

  R.buildingAt = function (s, c, r) { return s.buildings[key(c, r)] || null; };

  R.dist = function (a, b) {
    return Math.max(Math.abs(a.c - b.c), Math.abs(a.r - b.r));
  };

  /* ---------------- 对局创建 ---------------- */

  R.newGame = function () {
    var map = G.MAP.map(function (row) { return row.split(''); });
    var s = {
      version: 1,
      map: map,
      turn: 1,
      side: 'player',
      gold: { player: G.CONFIG.startGold, enemy: G.CONFIG.startGold },
      units: [],
      buildings: {},
      capitals: {},
      nextId: 1,
      result: null,
      stats: {
        player: { kills: 0, lost: 0, goldEarned: 0 },
        enemy: { kills: 0, lost: 0, goldEarned: 0 }
      }
    };

    /* 建筑：按地图上的村/城初始化，全部先归中立 */
    for (var r = 0; r < map.length; r++) {
      for (var c = 0; c < map[r].length; c++) {
        var t = G.TERRAIN[map[r][c]];
        if (!t || !t.building) continue;
        var maxHp = t.building === 'castle' ? G.CONFIG.castleHp : G.CONFIG.villageHp;
        s.buildings[key(c, r)] = { type: t.building, owner: 'neutral', hp: maxHp, maxHp: maxHp };
      }
    }

    /* 主城归属固定：主城易主 = 直接输，这是主要胜负线 */
    var pc = G.START.playerCastle, ec = G.START.enemyCastle;
    s.capitals.player = key(pc[0], pc[1]);
    s.capitals.enemy = key(ec[0], ec[1]);
    s.buildings[s.capitals.player].owner = 'player';
    s.buildings[s.capitals.enemy].owner = 'enemy';

    /* 开局部队 */
    G.START.player.forEach(function (d) { R.spawn(s, 'player', d[0], d[1], d[2]); });
    G.START.enemy.forEach(function (d) { R.spawn(s, 'enemy', d[0], d[1], d[2]); });

    return s;
  };

  /* 新建一个满血单位放到指定格（不做合法性校验，调用方保证） */
  R.spawn = function (s, side, kind, c, r) {
    var u = {
      id: s.nextId++,
      kind: kind,
      side: side,
      c: c,
      r: r,
      hp: G.UNITS[kind].hp,
      acted: false
    };
    s.units.push(u);
    return u;
  };

  /* ---------------- 移动 ---------------- */

  /* 进入某格的移动力消耗；崎岖地形对骑兵额外 +1 */
  R.moveCost = function (s, unit, c, r) {
    var t = R.tileDef(s, c, r);
    if (!t || t.cost >= 99) return Infinity;
    var extra = (unit.kind === 'knight' && t.rough) ? 1 : 0;
    return t.cost + extra;
  };

  /**
   * 计算移动范围（Dijkstra）
   * 规则：敌军格子完全挡路；友军格子可以穿过但不能停下。
   * 返回：{ stops: {key: 消耗}, parent: {key: 上个格子}, cost: {key: 消耗} }
   */
  R.moveRange = function (s, unit) {
    var budget = G.UNITS[unit.kind].mov;
    var startK = key(unit.c, unit.r);
    var cost = {}; cost[startK] = 0;
    var parent = {};
    var open = [[0, unit.c, unit.r]];

    while (open.length) {
      /* 地图只有 12×9=108 格，线性找最小值的开销可以忽略 */
      var bi = 0;
      for (var i = 1; i < open.length; i++) if (open[i][0] < open[bi][0]) bi = i;
      var cur = open.splice(bi, 1)[0];
      var cc = cur[1], cr = cur[2];
      if (cur[0] > cost[key(cc, cr)]) continue; /* 过期条目 */

      for (var d = 0; d < DIRS.length; d++) {
        var nc = cc + DIRS[d][0], nr = cr + DIRS[d][1];
        if (!R.tileDef(s, nc, nr)) continue;
        var occ = R.unitAt(s, nc, nr);
        if (occ && occ.side !== unit.side) continue; /* 敌军挡路 */
        var step = R.moveCost(s, unit, nc, nr);
        if (step === Infinity) continue;
        var nk = key(nc, nr), ncost = cur[0] + step;
        if (ncost > budget) continue;
        if (cost[nk] === undefined || ncost < cost[nk]) {
          cost[nk] = ncost;
          parent[nk] = key(cc, cr);
          open.push([ncost, nc, nr]);
        }
      }
    }

    /* 可停留格：不能是别的单位所在格；原地也不算"移动"，由调用方自行处理 */
    var stops = {};
    Object.keys(cost).forEach(function (k) {
      var p = parseKey(k);
      var occ = R.unitAt(s, p.c, p.r);
      if (occ && occ.id !== unit.id) return;
      if (k === startK) return;
      stops[k] = cost[k];
    });

    return { stops: stops, parent: parent, cost: cost };
  };

  /* 从当前格到目标格的路径（含终点，不含起点）；不可达返回空数组 */
  R.pathTo = function (s, unit, tc, tr) {
    var mv = R.moveRange(s, unit);
    var target = key(tc, tr);
    var path = [];
    var cur = target;
    var guard = 0;
    while (cur && cur !== key(unit.c, unit.r) && guard++ < 200) {
      var p = parseKey(cur);
      path.unshift({ c: p.c, r: p.r });
      cur = mv.parent[cur];
    }
    /* 走不到（parent 链没连回起点）就返回空，调用方按"原地不动"处理 */
    if (cur !== key(unit.c, unit.r)) return [];
    return path;
  };

  /* ---------------- 攻击 ---------------- */

  /* 从 (fc,fr) 出发能否打到 target；不传坐标则用攻击者当前位置 */
  R.canHit = function (attacker, target, fc, fr) {
    var A = G.UNITS[attacker.kind];
    var ac = (fc === undefined) ? attacker.c : fc;
    var ar = (fr === undefined) ? attacker.r : fr;
    var d = Math.max(Math.abs(ac - target.c), Math.abs(ar - target.r));
    return d >= A.minRange && d <= A.maxRange;
  };

  /**
   * 伤害值：攻 - 防 - 目标地形防御，最低 1
   * jitter=true 时加 ±10% 浮动；AI 推演与"显示预计伤害"用 false
   */
  R.damageValue = function (s, attacker, defender, jitter) {
    var A = G.UNITS[attacker.kind], D = G.UNITS[defender.kind];
    var tDef = R.tileDef(s, defender.c, defender.r);
    var terrain = (!tDef || A.ignoreTerrain) ? 0 : (tDef.def || 0);
    var raw = A.atk - D.def - terrain;
    if (raw < 1) return 1;
    if (jitter) {
      var j = G.CONFIG.damageJitter;
      raw = raw * (1 - j + Math.random() * j * 2);
    }
    return Math.max(1, Math.round(raw));
  };

  /* 反击伤害：防守方射程够不到攻击方时为 0 */
  R.counterValue = function (s, defender, attacker, jitter) {
    if (!R.canHit(defender, attacker)) return 0;
    return Math.max(1, Math.round(R.damageValue(s, defender, attacker, jitter) * G.CONFIG.counterRate));
  };

  /**
   * 预览一次攻击（不改状态）：UI 显示"预计 -X / 反击 -Y"用这个
   * jitter=false → 用固定值给玩家看，避免每次预览数字跳动
   */
  R.previewAttack = function (s, attacker, defender) {
    var dmg = R.damageValue(s, attacker, defender, false);
    var kill = dmg >= defender.hp;
    return {
      dmg: dmg,
      kill: kill,
      counter: kill ? 0 : R.counterValue(s, defender, attacker, false),
      counterKill: (!kill && R.counterValue(s, defender, attacker, false) >= attacker.hp)
    };
  };

  /* 实际结算一次攻击（带随机），返回伤害与反击结果 */
  R.rollAttack = function (s, attacker, defender) {
    var dmg = R.damageValue(s, attacker, defender, true);
    var out = { dmg: dmg, counter: 0, defenderDead: dmg >= defender.hp, attackerDead: false };
    if (!out.defenderDead) {
      out.counter = R.counterValue(s, defender, attacker, true);
      out.attackerDead = out.counter >= attacker.hp;
    }
    return out;
  };

  /* 扣血并在阵亡时从场上移除；killerSide 用于记战损 */
  R.hurt = function (s, unit, dmg, killerSide) {
    unit.hp -= dmg;
    if (unit.hp > 0) return false;
    R.removeUnit(s, unit);
    if (killerSide && s.stats[killerSide]) s.stats[killerSide].kills++;
    return true;
  };

  R.removeUnit = function (s, unit) {
    var i = s.units.indexOf(unit);
    if (i >= 0) s.units.splice(i, 1);
    if (s.stats[unit.side]) s.stats[unit.side].lost++;
  };

  /* 确定性攻击（AI 推演用，不加随机） */
  R.attackDeterministic = function (s, attacker, defender) {
    var dmg = R.damageValue(s, attacker, defender, false);
    var dead = R.hurt(s, defender, dmg, attacker.side);
    var counter = 0;
    if (!dead) {
      counter = R.counterValue(s, defender, attacker, false);
      if (counter > 0) R.hurt(s, attacker, counter, defender.side);
    }
    return { dmg: dmg, counter: counter };
  };

  /* ---------------- 占领 ---------------- */

  /* 站在无主/敌方的建筑上才能占领 */
  R.canCapture = function (s, unit) {
    var b = R.buildingAt(s, unit.c, unit.r);
    return !!(b && b.owner !== unit.side);
  };

  /* 单次占领进度：与单位残余血量挂钩（残兵占领更慢），并夹在上下限之间 */
  R.captureValue = function (unit) {
    return Math.max(G.CONFIG.captureMin, Math.min(unit.hp, G.CONFIG.captureMax));
  };

  R.capturePreview = function (s, unit) {
    var b = R.buildingAt(s, unit.c, unit.r);
    if (!b || b.owner === unit.side) return null;
    var dmg = R.captureValue(unit);
    return { building: b, dmg: dmg, remain: Math.max(0, b.hp - dmg), flip: dmg >= b.hp };
  };

  /* 执行占领：耐久清零则易主，并把耐久重新填满（方便下家再抢回来） */
  R.capture = function (s, unit) {
    var b = R.buildingAt(s, unit.c, unit.r);
    if (!b || b.owner === unit.side) return null;
    var dmg = R.captureValue(unit);
    b.hp -= dmg;
    var flipped = false;
    if (b.hp <= 0) {
      b.owner = unit.side;
      b.hp = b.maxHp;
      flipped = true;
    }
    return { building: b, dmg: dmg, flipped: flipped };
  };

  /* ---------------- 经济与招兵 ---------------- */

  R.income = function (s, side) {
    var total = 0;
    Object.keys(s.buildings).forEach(function (k) {
      var b = s.buildings[k];
      if (b.owner !== side) return;
      total += b.type === 'castle' ? G.CONFIG.castleIncome : G.CONFIG.villageIncome;
    });
    /* 难度旋钮：默认 0（公平对局），调大后敌军补兵更快 */
    if (side === 'enemy') total += G.CONFIG.aiIncomeBonus || 0;
    s.gold[side] += total;
    s.stats[side].goldEarned += total;
    return total;
  };

  /* 某座己方城堡周围可落兵的格子（城堡格 + 8 邻格，需空且可通行） */
  R.recruitSpots = function (s, side, castleKey) {
    var b = s.buildings[castleKey];
    if (!b || b.type !== 'castle' || b.owner !== side) return [];
    var p = parseKey(castleKey);
    var spots = [];
    [[0, 0]].concat(DIRS).forEach(function (d) {
      var c = p.c + d[0], r = p.r + d[1];
      var t = R.tileDef(s, c, r);
      if (!t || t.cost >= 99) return;
      if (R.unitAt(s, c, r)) return;
      spots.push(key(c, r));
    });
    return spots;
  };

  R.canRecruit = function (s, side, kind, c, r) {
    var def = G.UNITS[kind];
    if (!def || !def.cost) return false;
    if (s.gold[side] < def.cost) return false;
    var b = R.buildingAt(s, c, r);
    if (b && b.type === 'castle' && b.owner === side) return true;
    /* 也允许落在己方城堡的相邻空格 */
    return DIRS.some(function (d) {
      var nb = R.buildingAt(s, c - d[0], r - d[1]);
      return !!(nb && nb.type === 'castle' && nb.owner === side);
    });
  };

  /* 招兵：扣钱、落地、本回合已行动（新兵不能立刻冲锋） */
  R.recruit = function (s, side, kind, c, r) {
    var def = G.UNITS[kind];
    if (!def || s.gold[side] < def.cost) return null;
    s.gold[side] -= def.cost;
    var u = R.spawn(s, side, kind, c, r);
    u.acted = true;
    return u;
  };

  /* ---------------- 回合与胜负 ---------------- */

  R.startTurn = function (s, side) {
    s.side = side;
    var gain = R.income(s, side);
    s.units.forEach(function (u) { if (u.side === side) u.acted = false; });
    return gain;
  };

  R.nextTurn = function (s) {
    if (s.side === 'enemy') s.turn++;
    return R.startTurn(s, s.side === 'enemy' ? 'player' : 'enemy');
  };

  /**
   * 结算分：建筑价值 + 场上兵力。
   * 只在打满回合上限时使用（双方都打不穿时，谁占的地多、兵多谁赢）。
   */
  R.score = function (s, side) {
    var v = 0;
    Object.keys(s.buildings).forEach(function (k) {
      var b = s.buildings[k];
      if (b.owner !== side) return;
      v += b.type === 'castle' ? 200 : 100;
    });
    s.units.forEach(function (u) {
      if (u.side !== side) return;
      v += u.hp;
    });
    return v;
  };

  /**
   * 胜负判定（每步行动后都要调用）
   * 只看两条硬线：主城易主、全军覆没；打满回合上限则比结算分。
   * （早期版本还有"指挥官阵亡即判负"，自对弈证明那会让"偷将"变成唯一解法，
   *   两回合集火就结束比赛，占点经营全部失去意义，因此整个兵种已移除。）
   * 返回 'win' / 'lose' / null，并写入 s.result
   */
  R.checkEnd = function (s) {
    if (s.result) return s.result;

    /* 回合上限：到点结算，避免双方谁也不敢过桥造成无限僵持 */
    if (G.CONFIG.turnLimit && s.turn > G.CONFIG.turnLimit) {
      return (s.result = R.score(s, 'player') >= R.score(s, 'enemy') ? 'win' : 'lose');
    }

    var pCap = s.buildings[s.capitals.player];
    var eCap = s.buildings[s.capitals.enemy];
    if (pCap.owner !== 'player') return (s.result = 'lose');
    if (eCap.owner !== 'enemy') return (s.result = 'win');

    var pAlive = false, eAlive = false;
    s.units.forEach(function (u) {
      if (u.side === 'player') pAlive = true;
      else eAlive = true;
    });
    if (!pAlive) return (s.result = 'lose');
    if (!eAlive) return (s.result = 'win');
    return null;
  };

  /* ============================================================
   * 敌军 AI
   * 思路：贪心 + 启发式，不做多层搜索。
   *   1) 先招兵（缺远程补远程，缺前排补前排）
   *   2) 每个单位按"远程优先"顺序行动：
   *      找一个能站的位置，使得"打出的伤害 - 承受的反击 + 地形加成"最高
   *      打不到就抢建筑，抢不到就朝目标推进
   *   3) 受威胁时会先救家：优先处理靠近自己主城的敌人
   * ponytail: 单层贪心，没有组合推演；如果玩起来"太蠢"，再给它加一层威胁评分。
   * ============================================================ */

  var KIND_ORDER = { archer: 0, mage: 1, knight: 2, sword: 3 };

  function opposite(side) { return side === 'player' ? 'enemy' : 'player'; }
  R.opposite = opposite;

  /**
   * 为一个阵营规划整回合动作（不改动传入的 state）
   * side 默认 'enemy'；自检时传 'player' 就可以跑 AI 对 AI 的整局模拟。
   * 返回动作序列：{t:'recruit'|'move'|'attack'|'capture', ...}
   */
  R.planAI = function (state, side) {
    side = side || 'enemy';
    var foe = opposite(side);
    var s = R.clone(state);
    var acts = [];

    /* ---------- 1. 招兵 ---------- */
    var castles = Object.keys(s.buildings).filter(function (k) {
      var b = s.buildings[k];
      return b.type === 'castle' && b.owner === side;
    });

    var guard = 0;
    while (guard++ < 20) {
      var mine = s.units.filter(function (u) { return u.side === side; });
      if (mine.length >= G.CONFIG.aiMaxUnits) break;

      var ranged = mine.filter(function (u) { return G.UNITS[u.kind].maxRange > 1; }).length;
      var kind = null;
      if (ranged < 2 && s.gold[side] >= G.UNITS.archer.cost) kind = 'archer';
      else if (mine.length < 5 && s.gold[side] >= G.UNITS.mage.cost) kind = 'mage';
      else if (mine.length < 6 && s.gold[side] >= G.UNITS.knight.cost) kind = 'knight';
      else if (s.gold[side] >= G.UNITS.sword.cost) kind = 'sword';
      if (!kind) break;

      var spot = pickRecruitSpot(s, side, castles, foe);
      if (!spot) break;

      R.recruit(s, side, kind, spot.c, spot.r);
      acts.push({ t: 'recruit', side: side, kind: kind, c: spot.c, r: spot.r });
    }

    /* ---------- 2. 单位行动 ---------- */
    var squad = s.units.filter(function (u) { return u.side === side; });
    squad.sort(function (a, b) {
      var ka = KIND_ORDER[a.kind] === undefined ? 9 : KIND_ORDER[a.kind];
      var kb = KIND_ORDER[b.kind] === undefined ? 9 : KIND_ORDER[b.kind];
      return ka - kb;
    });

    for (var i = 0; i < squad.length; i++) {
      var u = squad[i];
      /* 可能在上一轮反击里阵亡，或被玩家单位挡住；按 id 重新取一次 */
      if (!R.unitById(s, u.id)) continue;
      if (u.acted) continue;
      var plan = decide(s, u);
      if (!plan) continue;
      planActs(acts, s, u, plan);
    }

    return acts;
  };

  /* 招兵落点：朝对方主城方向靠，避免新兵缩在角落 */
  function pickRecruitSpot(s, side, castles, foe) {
    var tp = parseKey(s.capitals[foe]);
    var best = null;
    castles.forEach(function (k) {
      R.recruitSpots(s, side, k).forEach(function (sk) {
        var p = parseKey(sk);
        var d = Math.max(Math.abs(p.c - tp.c), Math.abs(p.r - tp.r));
        if (!best || d < best.d) best = { c: p.c, r: p.r, d: d };
      });
    });
    return best;
  }

  /* 攻击收益评估：伤害 + 击杀奖励 + 目标价值 - 反击风险 + 地形收益 */
  function evalAttack(s, u, target, p) {
    var dmg = R.damageValue(s, u, target, false);
    var willKill = dmg >= target.hp;
    var counter = willKill ? 0 : R.counterValue(s, target, u, false);
    var tDef = R.tileDef(s, p.c, p.r);
    /* 击杀价值按兵种造价折算：越贵的兵越值得优先集火 */
    var worth = G.UNITS[target.kind].cost / 3;
    var score = dmg * 1.0
      + (willKill ? 30 + worth : 0)
      - counter * 0.85
      + (tDef ? tDef.def : 0) * 1.2;
    if (counter >= u.hp) score -= 70; /* 会被反杀的组合基本不选 */
    return { dmg: dmg, counter: counter, willKill: willKill, score: score, worth: worth };
  }

  /* 决定一个单位这回合干什么；返回 { kind, p, target } 或 null */
  function decide(s, u) {
    var reach = R.moveRange(s, u);
    var stops = [{ c: u.c, r: u.r }];
    Object.keys(reach.stops).forEach(function (k) { stops.push(parseKey(k)); });

    /* 2.1 先找最优攻击组合（站位 + 目标） */
    var best = null;
    stops.forEach(function (p) {
      s.units.forEach(function (t) {
        if (t.side === u.side) return;
        if (!R.canHit(u, t, p.c, p.r)) return;
        var ev = evalAttack(s, u, t, p);
        if (!best || ev.score > best.ev.score) best = { p: p, target: t, ev: ev };
      });
    });

    if (best && best.ev.score > 0) {
      var risky = best.ev.counter >= u.hp * 0.7;
      if (!(risky && !best.ev.willKill)) {
        return { kind: 'attack', p: best.p, target: best.target };
      }
    }

    /* 2.2 抢建筑：敌方城堡最值钱，其次村庄 */
    var capBest = null;
    stops.forEach(function (p) {
      var b = s.buildings[key(p.c, p.r)];
      if (!b || b.owner === u.side) return;
      var v = (b.type === 'castle' ? 100 : 50) - b.hp;
      if (!capBest || v > capBest.v) capBest = { p: p, v: v };
    });
    if (capBest) return { kind: 'capture', p: capBest.p };

    /* 2.3 推进到离目标最近的可站格 */
    var goal = pickGoal(s, u);
    var step = pickAdvance(s, u, stops, goal);
    if (!step) return null;
    return { kind: 'move', p: step };
  }

  /* 目标选择：先救家（近主城的敌人），再抢近处村庄，再追最近的敌人 */
  function pickGoal(s, u) {
    var home = parseKey(s.capitals[u.side]);
    var threat = null, tdist = Infinity;
    s.units.forEach(function (t) {
      if (t.side === u.side) return;
      var d = Math.max(Math.abs(t.c - home.c), Math.abs(t.r - home.r));
      if (d <= 4 && d < tdist) { tdist = d; threat = t; }
    });
    if (threat) return { c: threat.c, r: threat.r };

    var village = null, vdist = Infinity;
    Object.keys(s.buildings).forEach(function (k) {
      var b = s.buildings[k];
      if (b.type !== 'village' || b.owner === u.side) return;
      var p = parseKey(k);
      var d = R.dist(u, p);
      if (d < vdist) { vdist = d; village = p; }
    });
    if (village && vdist <= 3) return village;

    var prey = null, pd = Infinity;
    s.units.forEach(function (t) {
      if (t.side === u.side) return;
      var d = R.dist(u, t);
      if (d < pd) { pd = d; prey = { c: t.c, r: t.r }; }
    });
    if (prey) return prey;

    var enemyCap = parseKey(s.capitals[opposite(u.side)]);
    return { c: enemyCap.c, r: enemyCap.r };
  }

  /* 在可站格中挑一个"离目标最近、地形防御最好"的落点 */
  function pickAdvance(s, u, stops, goal) {
    var lowHp = u.hp / G.UNITS[u.kind].hp < 0.45;
    var best = null;
    stops.forEach(function (p) {
      var d = Math.max(Math.abs(p.c - goal.c), Math.abs(p.r - goal.r));
      var t = R.tileDef(s, p.c, p.r);
      var score = -d * 10 + (t ? t.def : 0) * (lowHp ? 2.2 : 0.8);
      if (!best || score > best.score) best = { c: p.c, r: p.r, score: score };
    });
    if (!best) return null;
    if (best.c === u.c && best.r === u.r) return null;
    return { c: best.c, r: best.r };
  }

  /* 把决策落到克隆态上，并记录成 UI 可回放的动作序列 */
  function planActs(acts, s, u, plan) {
    if (plan.p && (plan.p.c !== u.c || plan.p.r !== u.r)) {
      u.c = plan.p.c;
      u.r = plan.p.r;
      acts.push({ t: 'move', id: u.id, c: u.c, r: u.r });
    }
    if (plan.kind === 'attack') {
      var res = R.attackDeterministic(s, u, plan.target);
      acts.push({ t: 'attack', id: u.id, targetId: plan.target.id, dmg: res.dmg, counter: res.counter });
    } else if (plan.kind === 'capture') {
      var cp = R.capture(s, u);
      acts.push({ t: 'capture', id: u.id, flipped: !!(cp && cp.flipped) });
    }
    u.acted = true;
  }
})();
