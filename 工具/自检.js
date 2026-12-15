/* ============================================================
 * 自检.js —— 纯逻辑层回归测试（在 Node 里跑，不需要浏览器）
 *
 * 覆盖：
 *   1. 地图数据完整性（行宽、字符合法、开局站位合法、两岸连通）
 *   2. 核心规则（伤害、反击、移动、占领、招兵、收入、胜负）
 *   3. AI 自对弈整局模拟（双方都交给 AI，检查每步不存在非法动作）
 *
 * 跑法：node 工具/自检.js
 * ============================================================ */
'use strict';

const fs = require('fs');
const path = require('path');
const vm = require('vm');

/* data.js / rules.js 里用 window.G 挂命名空间，这里把 window 指到 global 就能直接加载 */
global.window = global;
const root = path.join(__dirname, '..');
for (const f of ['js/data.js', 'js/rules.js']) {
  vm.runInThisContext(fs.readFileSync(path.join(root, f), 'utf8'), { filename: f });
}

const G = global.G;
const R = G.RULES;

let failed = 0;
function ok(cond, msg) {
  if (cond) {
    console.log('  \u2713 ' + msg);
  } else {
    failed++;
    console.log('  \u2717 ' + msg);
  }
}

function section(name) { console.log('\n[' + name + ']'); }

/* ---------------- 1. 地图与开局数据 ---------------- */
section('地图数据');

ok(G.MAP.length === G.ROWS, '行数一致：' + G.ROWS);

let widthOk = true, charOk = true;
G.MAP.forEach((row) => {
  if (row.length !== G.COLS) widthOk = false;
  for (const ch of row) if (!G.TERRAIN[ch]) charOk = false;
});
ok(widthOk, '每行都是 ' + G.COLS + ' 格');
ok(charOk, '所有地形字符都在 G.TERRAIN 中登记');

const mapAt = (c, r) => G.MAP[r][c];
ok(mapAt(G.START.playerCastle[0], G.START.playerCastle[1]) === '城', '玩家主城坐标落在城堡格');
ok(mapAt(G.START.enemyCastle[0], G.START.enemyCastle[1]) === '城', '敌军主城坐标落在城堡格');

/* 开局站位：不重叠、可通行 */
const occupied = new Set();
let standOk = true;
[...G.START.player, ...G.START.enemy].forEach(([kind, c, r]) => {
  const key = c + ',' + r;
  if (occupied.has(key)) standOk = false;
  occupied.add(key);
  const t = G.TERRAIN[mapAt(c, r)];
  if (!t || t.cost >= 99 || !G.UNITS[kind]) standOk = false;
});
ok(standOk, '双方开局单位都在可通行格且不重叠');

/* 连通性：从玩家主城能走到敌军主城（否则这局根本打不到） */
(function connectivity() {
  const seen = new Set();
  const queue = [G.START.playerCastle];
  seen.add(G.START.playerCastle.join(','));
  while (queue.length) {
    const [c, r] = queue.shift();
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
      const nc = c + dc, nr = r + dr;
      if (nc < 0 || nr < 0 || nc >= G.COLS || nr >= G.ROWS) continue;
      const t = G.TERRAIN[mapAt(nc, nr)];
      if (!t || t.cost >= 99) continue;
      const k = nc + ',' + nr;
      if (seen.has(k)) continue;
      seen.add(k);
      queue.push([nc, nr]);
    }
  }
  ok(seen.has(G.START.enemyCastle.join(',')), '两座主城之间有可通行路径');
})();

/* ---------------- 2. 核心规则 ---------------- */
section('核心规则');

let s = R.newGame();
ok(s.units.length === 8, '开局双方共 8 个单位');
ok(s.gold.player === G.CONFIG.startGold, '开局金币为 ' + G.CONFIG.startGold);
ok(s.buildings[s.capitals.player].owner === 'player', '玩家主城归属玩家');

const mage = R.unitAt(s, 2, 7);
ok(!!mage && mage.kind === 'mage', '玩家法师在 (2,7)');

const mv = R.moveRange(s, mage);
ok(Object.keys(mv.stops).length > 0, '法师有可移动格（' + Object.keys(mv.stops).length + ' 格）');

/* 河流不可通行 */
const waterKey = (function () {
  for (let r = 0; r < G.ROWS; r++) for (let c = 0; c < G.COLS; c++) if (mapAt(c, r) === '水') return c + ',' + r;
  return null;
})();
ok(waterKey && !mv.stops[waterKey], '河面不能作为落点');

/* 伤害：剑士(14) 打 剑士(防3) 在草地上 = 11 */
const atk = { kind: 'sword', side: 'player', c: 2, r: 6, hp: 30 };
const def = { kind: 'sword', side: 'enemy', c: 3, r: 6, hp: 30 };
ok(R.damageValue(s, atk, def, false) === 11, '剑士打草地剑士 = 11 点（14-3）');

/* 森林防御 +2 */
const defForest = { kind: 'sword', side: 'enemy', c: 4, r: 0, hp: 30 }; /* (4,0) 是森林 */
ok(R.tileDef(s, 4, 0).name === '森林', '(4,0) 是森林');
ok(R.damageValue(s, atk, defForest, false) === 9, '森林里的目标少挨 2 点（11 → 9）');

/* 法师无视地形 */
ok(R.damageValue(s, { kind: 'mage', side: 'player', c: 2, r: 6, hp: 22 }, defForest, false) === 12,
  '法师无视地形防御（15-3）');

/* 反击：贴脸近战会被反击，弓手在 2 格外打近战不会挨打 */
ok(R.counterValue(s, def, atk, false) > 0, '相邻近战挨打会反击');
ok(R.counterValue(s, { kind: 'sword', side: 'enemy', c: 4, r: 6, hp: 30 }, atk, false) === 0,
  '弓手在 2 格外输出不会被近战反击');

/* 移动消耗：骑兵进森林多花 1 点 */
const knight = { kind: 'knight', side: 'player', c: 3, r: 0, hp: 42 };
ok(R.moveCost(s, knight, 4, 0) === 3, '骑兵进森林耗 3 点移动力（骑兵不擅林战）');
ok(R.moveCost(s, { kind: 'sword', side: 'player', c: 3, r: 0 }, 4, 0) === 2, '剑士进森林耗 2 点');

/* 占领：站上中立村庄，两次占领后易主 */
const s2 = R.newGame();
const capUnit = R.unitAt(s2, 3, 6); /* 玩家剑士，旁边 (3,7) 是村 */
const villageKey = '3,7';
ok(s2.buildings[villageKey].owner === 'neutral', '村庄初始中立');
capUnit.c = 3; capUnit.r = 7;
ok(R.canCapture(s2, capUnit), '站在中立村庄上可以占领');
const c1 = R.capture(s2, capUnit);
ok(!c1.flipped && c1.building.hp > 0, '第一次占领只推进进度，不直接易主');
const c2 = R.capture(s2, capUnit);
ok(c2.flipped && c2.building.owner === 'player', '第二次占领完成易主');

/* 收入：主城 + 村庄 */
const before = s2.gold.player;
const gain = R.income(s2, 'player');
const expect = G.CONFIG.castleIncome + G.CONFIG.villageIncome;
ok(gain === expect, '开局收入 = 城堡 ' + G.CONFIG.castleIncome + ' + 村庄 ' + G.CONFIG.villageIncome + ' = ' + gain);
ok(s2.gold.player === before + gain, '金币已入账');

/* 招兵：扣钱、落地、当回合不能行动 */
const goldBefore = s2.gold.player;
const spots = R.recruitSpots(s2, 'player', s2.capitals.player);
ok(spots.length > 0, '主城周围有空位可招兵');
const spot = R.parseKey(spots[0]);
const fresh = R.recruit(s2, 'player', 'sword', spot.c, spot.r);
ok(!!fresh && fresh.acted === true, '新兵落地且本回合已行动');
ok(s2.gold.player === goldBefore - G.UNITS.sword.cost, '招兵扣了 ' + G.UNITS.sword.cost + ' 金');

/* 胜负：全歼敌军 → 胜 */
const s3 = R.newGame();
s3.units.filter(function (u) { return u.side === 'enemy'; })
  .slice()
  .forEach(function (u) { R.removeUnit(s3, u); });
ok(R.checkEnd(s3) === 'win', '全歼敌军直接获胜');

/* 胜负：主城易主 */
const s4 = R.newGame();
s4.buildings[s4.capitals.player].owner = 'enemy';
ok(R.checkEnd(s4) === 'lose', '主城被占直接失败');

/* ---------------- 3. AI 自对弈整局模拟 ---------------- */
section('AI 自对弈');

/* 按 UI 的播放逻辑执行一条 AI 动作；顺带校验动作本身合法 */
function applyAction(st, a) {
  if (a.t === 'recruit') {
    R.recruit(st, a.side, a.kind, a.c, a.r);
    return;
  }
  const u = R.unitById(st, a.id);
  if (!u) return;

  if (a.t === 'move') {
    if (u.c !== a.c || u.r !== a.r) {
      const range = R.moveRange(st, u);
      if (!range.stops[a.c + ',' + a.r]) throw new Error('AI 走到了不可达格 ' + a.c + ',' + a.r);
      u.c = a.c;
      u.r = a.r;
    }
    u.acted = true;
    return;
  }

  if (a.t === 'attack') {
    const t = R.unitById(st, a.targetId);
    if (!t) return;
    if (!R.canHit(u, t)) throw new Error('AI 攻击了射程外目标');
    R.attackDeterministic(st, u, t);
    u.acted = true;
    return;
  }

  if (a.t === 'capture') {
    if (!R.canCapture(st, u)) throw new Error('AI 在不可占领的格子上占领');
    R.capture(st, u);
    u.acted = true;
  }
}

/* 每步之后检查硬性不变量：不重叠、不出现 0 血、不站在水里、金币不为负 */
function checkInvariants(st, tag) {
  const seen = new Set();
  for (const u of st.units) {
    const k = u.c + ',' + u.r;
    if (seen.has(k)) throw new Error(tag + '：两个单位重叠在 ' + k);
    seen.add(k);
    if (u.hp <= 0) throw new Error(tag + '：存在 0 血单位 ' + u.kind);
    const t = R.tileDef(st, u.c, u.r);
    if (!t || t.cost >= 99) throw new Error(tag + '：单位站在不可通行格 ' + k);
  }
  for (const side of ['player', 'enemy']) {
    if (st.gold[side] < 0) throw new Error(tag + '：' + side + ' 金币为负');
  }
}

const GAMES = 20;
let win = 0, lose = 0, stall = 0, totalTurns = 0;
let crash = null;

for (let i = 0; i < GAMES && !crash; i++) {
  try {
    const st = R.newGame();
    R.startTurn(st, 'player');
    let half = 0;

    while (!st.result && half < 200) {
      const acts = R.planAI(st, st.side);
      for (const a of acts) {
        applyAction(st, a);
        checkInvariants(st, '第' + i + '局 第' + st.turn + '回合');
        if (R.checkEnd(st)) break;
      }
      if (st.result) break;
      R.nextTurn(st);
      half++;
    }

    totalTurns += st.turn;
    if (st.result === 'win') win++;
    else if (st.result === 'lose') lose++;
    else stall++;
  } catch (err) {
    crash = err;
  }
}

ok(!crash, '自对弈全程无异常' + (crash ? '：' + crash.message : ''));
ok(stall === 0, '每局都能分出胜负（平局/卡死 ' + stall + ' 局）');
console.log('    结果分布：玩家方胜 ' + win + ' 局，敌军胜 ' + lose + ' 局，平均 ' +
  (totalTurns / GAMES).toFixed(1) + ' 回合结束');

/* ---------------- 汇总 ---------------- */
console.log('\n' + (failed === 0 ? '全部通过 ✅' : failed + ' 项失败 ❌'));
process.exit(failed === 0 ? 0 : 1);
