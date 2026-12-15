/* ============================================================
 * render.js —— 战场绘制层
 *
 * 职责：把 state 画成 canvas 像素，以及播放"移动/攻击/受伤/阵亡"动画。
 * 不含任何规则判断：能不能走、打不打得到都由 rules.js 决定，
 * 这里只接收 UI 传进来的高亮数据（RD.view）。
 * ============================================================ */
(function () {
  'use strict';

  var G = window.G;
  var RD = (G.RENDER = {});

  var canvas = null, ctx = null;
  var tile = 32, dpr = 1;
  var state = null;
  var anims = [];     /* 进行中的动画，进度由 rAF 推进 */
  var effects = [];   /* 短命特效：飘字、闪光、烟尘 */

  /* 每帧绘制所需的高亮信息，由 UI 层设置 */
  RD.view = null;

  /* ---------------- 初始化与尺寸 ---------------- */

  RD.init = function (canvasEl) {
    canvas = canvasEl;
    ctx = canvas.getContext('2d');
    RD.resize();
    window.addEventListener('resize', RD.resize);
    window.addEventListener('orientationchange', function () { setTimeout(RD.resize, 260); });
    if (window.ResizeObserver) new ResizeObserver(RD.resize).observe(canvas.parentElement);
    requestAnimationFrame(loop);
  };

  RD.set = function (s) { state = s; };

  /* 按可用空间算格子边长：手机竖屏 12 列正好铺满，桌面不超过 72px 免得糊成大色块 */
  RD.resize = function () {
    if (!canvas) return;
    var wrap = canvas.parentElement;
    var availW = Math.max(120, wrap.clientWidth - 12);
    var availH = Math.max(120, wrap.clientHeight - 12);
    var t = Math.floor(Math.min(availW / G.COLS, availH / G.ROWS));
    t = Math.max(16, Math.min(72, t));

    var newDpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    if (t === tile && newDpr === dpr && canvas.width) return;

    tile = t;
    dpr = newDpr;
    canvas.style.width = (G.COLS * tile) + 'px';
    canvas.style.height = (G.ROWS * tile) + 'px';
    canvas.width = Math.round(G.COLS * tile * dpr);
    canvas.height = Math.round(G.ROWS * tile * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  };

  RD.tileSize = function () { return tile; };

  /* 屏幕坐标 → 格子坐标；点在棋盘外返回 null */
  RD.pick = function (clientX, clientY) {
    var rect = canvas.getBoundingClientRect();
    var c = Math.floor((clientX - rect.left) / tile);
    var r = Math.floor((clientY - rect.top) / tile);
    if (c < 0 || r < 0 || c >= G.COLS || r >= G.ROWS) return null;
    return { c: c, r: r };
  };

  /* ---------------- 动画 / 特效 API ---------------- */

  RD.wait = function (ms) {
    return new Promise(function (res) { setTimeout(res, ms); });
  };

  /* 沿路径逐格移动；path 为 [{c,r}, ...]，最后一个点即落点 */
  RD.flyUnit = function (unit, path) {
    if (!path || !path.length) return Promise.resolve();
    var dur = Math.min(520, 110 * path.length);
    var anim = { start: performance.now(), dur: dur };
    unit._anim = { from: { c: unit.c, r: unit.r }, path: path, start: anim.start, dur: dur };
    anim.onDone = function () { unit._anim = null; };
    anims.push(anim);
    return new Promise(function (res) { anim.resolve = res; });
  };

  /* 攻击时朝目标方向的短促突刺 */
  RD.lunge = function (unit, target) {
    var dx = target.c - unit.c, dy = target.r - unit.r;
    var len = Math.hypot(dx, dy) || 1;
    var dur = 240;
    var anim = { start: performance.now(), dur: dur };
    unit._lunge = { x: dx / len, y: dy / len, start: anim.start, dur: dur };
    anim.onDone = function () { unit._lunge = null; };
    anims.push(anim);
    return new Promise(function (res) { anim.resolve = res; });
  };

  /* 受击：格子闪白 + 伤害飘字 */
  RD.hitFx = function (c, r, text, color) {
    effects.push({ type: 'flash', c: c, r: r, start: performance.now(), dur: 240 });
    effects.push({ type: 'float', c: c, r: r, text: text, color: color || '#ffd6cf', start: performance.now(), dur: 780 });
  };

  /* 阵亡：一圈扩散的烟尘 */
  RD.puff = function (c, r) {
    effects.push({ type: 'puff', c: c, r: r, start: performance.now(), dur: 380 });
  };

  /* 点击反馈：轻闪一下，让手指知道点到了哪格 */
  RD.tapFx = function (c, r) {
    effects.push({ type: 'tap', c: c, r: r, start: performance.now(), dur: 180 });
  };

  /* ---------------- 主循环 ---------------- */

  function loop(now) {
    for (var i = anims.length - 1; i >= 0; i--) {
      var a = anims[i];
      var p = a.dur <= 0 ? 1 : (now - a.start) / a.dur;
      if (p >= 1) {
        anims.splice(i, 1);
        if (a.onDone) a.onDone();
        if (a.resolve) a.resolve();
      }
    }
    for (var j = effects.length - 1; j >= 0; j--) {
      if (now - effects[j].start >= effects[j].dur) effects.splice(j, 1);
    }
    if (state) draw(now);
    requestAnimationFrame(loop);
  }

  /* ---------------- 绘制 ---------------- */

  function draw(now) {
    var W = G.COLS * tile, H = G.ROWS * tile;
    ctx.clearRect(0, 0, W, H);
    ctx.save();

    for (var r = 0; r < G.ROWS; r++) {
      for (var c = 0; c < G.COLS; c++) {
        drawTerrain(c, r, now);
        drawBuildingOverlay(c, r);
      }
    }

    drawHighlights(now);

    /* 单位按行排序：靠下的后画，压住上方单位的边角，产生一点层次 */
    var list = state.units.slice().sort(function (a, b) {
      return (a.r - b.r) || (a.c - b.c);
    });
    list.forEach(function (u) { drawUnit(u, now); });

    drawEffects(now);
    ctx.restore();
  }

  /* 地形图块之间有极轻微的色差，避免大片纯色显得死板 */
  function jitter(c, r, salt) {
    var x = Math.sin(c * 127.1 + r * 311.7 + salt * 74.7) * 43758.5453;
    return x - Math.floor(x);
  }

  function drawTerrain(c, r, now) {
    var ch = state.map[r][c];
    var x = c * tile, y = r * tile;
    var v = jitter(c, r, 1);

    switch (ch) {
      case '水':
        ctx.fillStyle = 'rgb(' + (34 + v * 6 | 0) + ',' + (88 + v * 10 | 0) + ',' + (116 + v * 10 | 0) + ')';
        ctx.fillRect(x, y, tile, tile);
        drawWaves(c, r, now);
        break;

      case '山':
        drawGrassBase(x, y, v);
        ctx.fillStyle = '#4b4740';
        ctx.beginPath();
        ctx.moveTo(x + tile * 0.16, y + tile * 0.94);
        ctx.lineTo(x + tile * 0.46, y + tile * 0.18);
        ctx.lineTo(x + tile * 0.76, y + tile * 0.94);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = '#6b665c';
        ctx.beginPath();
        ctx.moveTo(x + tile * 0.46, y + tile * 0.18);
        ctx.lineTo(x + tile * 0.76, y + tile * 0.94);
        ctx.lineTo(x + tile * 0.52, y + tile * 0.94);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = 'rgba(235,240,245,0.85)';
        ctx.beginPath();
        ctx.moveTo(x + tile * 0.46, y + tile * 0.18);
        ctx.lineTo(x + tile * 0.6, y + tile * 0.44);
        ctx.lineTo(x + tile * 0.32, y + tile * 0.44);
        ctx.closePath();
        ctx.fill();
        break;

      case '丘':
        drawGrassBase(x, y, v);
        ctx.fillStyle = 'rgb(' + (108 + v * 10 | 0) + ',' + (98 + v * 8 | 0) + ',' + (56 + v * 8 | 0) + ')';
        ctx.beginPath();
        ctx.ellipse(x + tile * 0.42, y + tile * 0.68, tile * 0.36, tile * 0.24, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.ellipse(x + tile * 0.68, y + tile * 0.52, tile * 0.26, tile * 0.18, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255,240,190,0.18)';
        ctx.lineWidth = Math.max(1, tile * 0.04);
        ctx.beginPath();
        ctx.ellipse(x + tile * 0.42, y + tile * 0.64, tile * 0.3, tile * 0.19, 0, Math.PI * 1.05, Math.PI * 1.75);
        ctx.stroke();
        break;

      case '林':
        drawGrassBase(x, y, v);
        drawTree(x + tile * 0.3, y + tile * 0.62, tile * 0.3, v);
        drawTree(x + tile * 0.62, y + tile * 0.72, tile * 0.26, v + 0.5);
        drawTree(x + tile * 0.5, y + tile * 0.42, tile * 0.22, v + 0.9);
        break;

      case '路':
        /* 上下邻接水面 = 桥（河是竖向的）：画木板与护栏，让"两座桥"一眼可辨 */
        if (isWater(c, r - 1) || isWater(c, r + 1)) {
          drawBridge(x, y);
          break;
        }
        ctx.fillStyle = 'rgb(' + (138 + v * 8 | 0) + ',' + (120 + v * 8 | 0) + ',' + (84 + v * 8 | 0) + ')';
        ctx.fillRect(x, y, tile, tile);
        ctx.fillStyle = 'rgba(90,74,48,0.35)';
        ctx.beginPath();
        ctx.arc(x + tile * (0.28 + v * 0.3), y + tile * 0.34, Math.max(1, tile * 0.05), 0, Math.PI * 2);
        ctx.fill();
        ctx.beginPath();
        ctx.arc(x + tile * (0.6 + v * 0.2), y + tile * 0.72, Math.max(1, tile * 0.04), 0, Math.PI * 2);
        ctx.fill();
        break;

      case '村':
        drawGrassBase(x, y, v);
        break;

      case '城':
        ctx.fillStyle = 'rgb(' + (104 + v * 8 | 0) + ',' + (99 + v * 8 | 0) + ',' + (88 + v * 8 | 0) + ')';
        ctx.fillRect(x, y, tile, tile);
        /* 石砖缝 */
        ctx.strokeStyle = 'rgba(0,0,0,0.16)';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(x, y + tile * 0.5); ctx.lineTo(x + tile, y + tile * 0.5);
        ctx.moveTo(x + tile * 0.5, y); ctx.lineTo(x + tile * 0.5, y + tile * 0.5);
        ctx.moveTo(x + tile * 0.25, y + tile * 0.5); ctx.lineTo(x + tile * 0.25, y + tile);
        ctx.stroke();
        break;

      default:
        drawGrassBase(x, y, v);
    }
  }

  /* 该格是不是水面（越界按非水面处理） */
  function isWater(c, r) {
    if (r < 0 || r >= G.ROWS || c < 0 || c >= G.COLS) return false;
    return state.map[r][c] === '水';
  }

  /* 桥：木板 + 上下护栏，配合水面波纹能看出这是一条过河通道 */
  function drawBridge(x, y) {
    ctx.fillStyle = '#7d5a34';
    ctx.fillRect(x, y, tile, tile);

    ctx.strokeStyle = 'rgba(44,30,14,0.4)';
    ctx.lineWidth = Math.max(1, tile * 0.028);
    for (var i = 1; i < 5; i++) {
      ctx.beginPath();
      ctx.moveTo(x + tile * i / 5, y + tile * 0.12);
      ctx.lineTo(x + tile * i / 5, y + tile * 0.88);
      ctx.stroke();
    }

    ctx.fillStyle = '#5a3d20';
    ctx.fillRect(x, y + tile * 0.04, tile, Math.max(2, tile * 0.09));
    ctx.fillRect(x, y + tile * 0.87, tile, Math.max(2, tile * 0.09));
  }

  function drawGrassBase(x, y, v) {    ctx.fillStyle = 'rgb(' + (70 + v * 12 | 0) + ',' + (100 + v * 14 | 0) + ',' + (58 + v * 10 | 0) + ')';
    ctx.fillRect(x, y, tile, tile);
    ctx.fillStyle = 'rgba(0,0,0,0.055)';
    ctx.beginPath();
    ctx.arc(x + tile * (0.2 + v * 0.5), y + tile * (0.3 + v * 0.4), Math.max(1, tile * 0.1), 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(200,230,160,0.10)';
    ctx.beginPath();
    ctx.arc(x + tile * (0.7 - v * 0.3), y + tile * (0.66 - v * 0.3), Math.max(1, tile * 0.07), 0, Math.PI * 2);
    ctx.fill();
  }

  function drawTree(x, y, s, v) {
    ctx.fillStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.ellipse(x, y + s * 0.72, s * 0.55, s * 0.22, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#3c2a18';
    ctx.fillRect(x - s * 0.07, y + s * 0.24, s * 0.14, s * 0.46);
    ctx.fillStyle = 'rgb(' + (44 + v * 12 | 0) + ',' + (82 + v * 16 | 0) + ',' + (44 + v * 10 | 0) + ')';
    ctx.beginPath();
    ctx.moveTo(x, y - s * 0.86);
    ctx.lineTo(x + s * 0.52, y + s * 0.34);
    ctx.lineTo(x - s * 0.52, y + s * 0.34);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,210,0.10)';
    ctx.beginPath();
    ctx.moveTo(x, y - s * 0.86);
    ctx.lineTo(x + s * 0.2, y + s * 0.3);
    ctx.lineTo(x - s * 0.02, y + s * 0.3);
    ctx.closePath();
    ctx.fill();
  }

  /* 水面波纹用全局坐标算相位，跨格连成一条线，不会一格一格断开 */
  function drawWaves(c, r, now) {
    ctx.strokeStyle = 'rgba(168,224,240,0.20)';
    ctx.lineWidth = Math.max(1, tile * 0.045);
    for (var k = 0; k < 2; k++) {
      var y0 = r * tile + tile * (0.34 + k * 0.36);
      ctx.beginPath();
      for (var px = 0; px <= tile; px += Math.max(2, tile / 8)) {
        var gx = c * tile + px;
        var yy = y0 + Math.sin(gx * 0.11 + now * 0.0009 + k * 1.7) * tile * 0.055;
        if (px === 0) ctx.moveTo(gx, yy); else ctx.lineTo(gx, yy);
      }
      ctx.stroke();
    }
  }

  /* 村庄/城堡的归属旗 + 占领进度条 */
  function drawBuildingOverlay(c, r) {
    var b = state.buildings[c + ',' + r];
    if (!b) return;
    var x = c * tile, y = r * tile;
    var color = ownerColor(b.owner);

    if (b.type === 'village') drawVillage(x, y, color);
    else drawCastle(x, y, color);

    if (b.hp < b.maxHp) {
      var w = tile * 0.76, h = Math.max(3, tile * 0.085);
      var bx = x + (tile - w) / 2, by = y + tile - h - tile * 0.06;
      roundRect(bx - 1, by - 1, w + 2, h + 2, h);
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      ctx.fill();
      roundRect(bx, by, w * (b.hp / b.maxHp), h, h / 2);
      ctx.fillStyle = '#e08a3c';
      ctx.fill();
    }
  }

  function drawVillage(x, y, color) {
    /* 主屋 */
    ctx.fillStyle = '#6b4a2a';
    ctx.fillRect(x + tile * 0.2, y + tile * 0.44, tile * 0.34, tile * 0.3);
    ctx.fillStyle = '#a8543a';
    ctx.beginPath();
    ctx.moveTo(x + tile * 0.14, y + tile * 0.46);
    ctx.lineTo(x + tile * 0.37, y + tile * 0.26);
    ctx.lineTo(x + tile * 0.6, y + tile * 0.46);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#2a1a10';
    ctx.fillRect(x + tile * 0.32, y + tile * 0.56, tile * 0.1, tile * 0.18);

    /* 偏屋 */
    ctx.fillStyle = '#5c4126';
    ctx.fillRect(x + tile * 0.6, y + tile * 0.56, tile * 0.24, tile * 0.18);
    ctx.fillStyle = '#8f4632';
    ctx.beginPath();
    ctx.moveTo(x + tile * 0.56, y + tile * 0.58);
    ctx.lineTo(x + tile * 0.72, y + tile * 0.44);
    ctx.lineTo(x + tile * 0.88, y + tile * 0.58);
    ctx.closePath();
    ctx.fill();

    /* 归属旗 */
    ctx.strokeStyle = 'rgba(20,15,10,0.8)';
    ctx.lineWidth = Math.max(1, tile * 0.045);
    ctx.beginPath();
    ctx.moveTo(x + tile * 0.16, y + tile * 0.44);
    ctx.lineTo(x + tile * 0.16, y + tile * 0.14);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x + tile * 0.16, y + tile * 0.14);
    ctx.lineTo(x + tile * 0.42, y + tile * 0.2);
    ctx.lineTo(x + tile * 0.16, y + tile * 0.27);
    ctx.closePath();
    ctx.fill();
  }

  function drawCastle(x, y, color) {
    /* 主楼 */
    ctx.fillStyle = '#8a8478';
    ctx.fillRect(x + tile * 0.24, y + tile * 0.34, tile * 0.52, tile * 0.44);
    /* 城垛 */
    ctx.fillStyle = '#9a9488';
    for (var i = 0; i < 3; i++) {
      ctx.fillRect(x + tile * (0.24 + i * 0.19), y + tile * 0.24, tile * 0.13, tile * 0.12);
    }
    /* 城门 */
    ctx.fillStyle = '#2b241b';
    ctx.beginPath();
    ctx.moveTo(x + tile * 0.42, y + tile * 0.78);
    ctx.lineTo(x + tile * 0.42, y + tile * 0.56);
    ctx.arc(x + tile * 0.5, y + tile * 0.56, tile * 0.08, Math.PI, 0);
    ctx.lineTo(x + tile * 0.58, y + tile * 0.78);
    ctx.closePath();
    ctx.fill();
    /* 旗 */
    ctx.strokeStyle = 'rgba(20,15,10,0.85)';
    ctx.lineWidth = Math.max(1, tile * 0.05);
    ctx.beginPath();
    ctx.moveTo(x + tile * 0.5, y + tile * 0.24);
    ctx.lineTo(x + tile * 0.5, y + tile * 0.04);
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(x + tile * 0.5, y + tile * 0.04);
    ctx.lineTo(x + tile * 0.78, y + tile * 0.1);
    ctx.lineTo(x + tile * 0.5, y + tile * 0.17);
    ctx.closePath();
    ctx.fill();
  }

  function ownerColor(owner) {
    if (owner === 'player') return '#4f97ef';
    if (owner === 'enemy') return '#e3574a';
    return '#a8a294';
  }

  /* ---------------- 高亮 ---------------- */

  function drawHighlights(now) {
    var v = RD.view;
    if (!v) return;

    if (v.recruit) {
      Object.keys(v.recruit).forEach(function (k) {
        var p = G.RULES.parseKey(k);
        var pulse = 0.5 + 0.5 * Math.sin(now / 300);
        fillCell(p.c, p.r, 'rgba(99,192,125,' + (0.18 + pulse * 0.12) + ')');
        strokeCell(p.c, p.r, 'rgba(120,220,150,0.75)', 2);
      });
    }

    if (v.moves) {
      Object.keys(v.moves).forEach(function (k) {
        var p = G.RULES.parseKey(k);
        fillCell(p.c, p.r, 'rgba(96,165,250,0.24)');
        strokeCell(p.c, p.r, 'rgba(147,197,253,0.45)', 1.5);
      });
    }

    if (v.attackTiles) {
      Object.keys(v.attackTiles).forEach(function (k) {
        var p = G.RULES.parseKey(k);
        fillCell(p.c, p.r, 'rgba(248,113,113,0.16)');
      });
    }

    (v.targets || []).forEach(function (t) {
      var x = t.c * tile, y = t.r * tile;
      var pulse = 0.5 + 0.5 * Math.sin(now / 220);
      ctx.strokeStyle = 'rgba(248,113,113,' + (0.55 + pulse * 0.4) + ')';
      ctx.lineWidth = Math.max(2, tile * 0.075);
      roundRect(x + tile * 0.1, y + tile * 0.1, tile * 0.8, tile * 0.8, tile * 0.16);
      ctx.stroke();
    });

    if (v.sel) {
      var pulse2 = 0.5 + 0.5 * Math.sin(now / 280);
      ctx.strokeStyle = 'rgba(240,200,100,' + (0.6 + pulse2 * 0.35) + ')';
      ctx.lineWidth = Math.max(2, tile * 0.08);
      roundRect(v.sel.c * tile + 2, v.sel.r * tile + 2, tile - 4, tile - 4, tile * 0.18);
      ctx.stroke();
    }
  }

  function fillCell(c, r, color) {
    ctx.fillStyle = color;
    roundRect(c * tile + 1, r * tile + 1, tile - 2, tile - 2, tile * 0.16);
    ctx.fill();
  }

  function strokeCell(c, r, color, w) {
    ctx.strokeStyle = color;
    ctx.lineWidth = w;
    roundRect(c * tile + 1.5, r * tile + 1.5, tile - 3, tile - 3, tile * 0.16);
    ctx.stroke();
  }

  /* ---------------- 单位 ---------------- */

  function unitCenter(u, now) {
    var cx = u.c * tile + tile / 2;
    var cy = u.r * tile + tile / 2;
    var lift = 0;

    if (u._anim) {
      var a = u._anim;
      var pts = [a.from].concat(a.path);
      var segs = pts.length - 1;
      var t = Math.min(1, Math.max(0, (now - a.start) / a.dur)) * segs;
      var i = Math.min(segs - 1, Math.floor(t));
      var f = t - i;
      var c = pts[i].c + (pts[i + 1].c - pts[i].c) * f;
      var r = pts[i].r + (pts[i + 1].r - pts[i].r) * f;
      cx = c * tile + tile / 2;
      cy = r * tile + tile / 2;
      lift = Math.sin(f * Math.PI) * tile * 0.16;
    }

    if (u._lunge) {
      var l = u._lunge;
      var lp = Math.min(1, (now - l.start) / l.dur);
      var k = Math.sin(lp * Math.PI) * tile * 0.26;
      cx += l.x * k;
      cy += l.y * k;
    }

    return { x: cx, y: cy - lift };
  }

  function drawUnit(u, now) {
    var p = unitCenter(u, now);
    var rad = tile * 0.40;
    var cx = p.x, cy = p.y;

    /* 影子 */
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath();
    ctx.ellipse(cx, cy + rad * 0.82, rad * 0.82, rad * 0.32, 0, 0, Math.PI * 2);
    ctx.fill();

    /* 底盘 */
    var g = ctx.createLinearGradient(cx, cy - rad, cx, cy + rad);
    if (u.side === 'player') {
      g.addColorStop(0, '#5aa0f0');
      g.addColorStop(1, '#1d4c8c');
    } else {
      g.addColorStop(0, '#e8604f');
      g.addColorStop(1, '#8b2a20');
    }
    ctx.beginPath();
    ctx.arc(cx, cy, rad, 0, Math.PI * 2);
    ctx.fillStyle = g;
    ctx.fill();

    ctx.lineWidth = Math.max(1.2, tile * 0.045);
    ctx.strokeStyle = 'rgba(0,0,0,0.5)';
    ctx.stroke();

    drawIcon(u.kind, cx, cy, rad * 0.86);

    /* 已行动：整块压暗，表示这回合不能再动 */
    if (u.acted) {
      ctx.beginPath();
      ctx.arc(cx, cy, rad, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(18,14,9,0.55)';
      ctx.fill();
    }

    drawHpBar(u, cx, cy - rad);
  }

  function drawHpBar(u, cx, topY) {
    var max = G.UNITS[u.kind].hp;
    var ratio = Math.max(0, Math.min(1, u.hp / max));
    var w = tile * 0.72, h = Math.max(3, tile * 0.08);
    var x = cx - w / 2, y = topY - h - tile * 0.07;

    roundRect(x - 1, y - 1, w + 2, h + 2, h);
    ctx.fillStyle = 'rgba(0,0,0,0.7)';
    ctx.fill();

    roundRect(x, y, Math.max(1, w * ratio), h, h / 2);
    ctx.fillStyle = ratio > 0.6 ? '#63c07d' : ratio > 0.3 ? '#e0b13c' : '#d9483b';
    ctx.fill();
  }

  function drawIcon(kind, cx, cy, s) {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    var white = 'rgba(255,255,255,0.96)';

    if (kind === 'sword') {
      ctx.rotate(-Math.PI / 4);
      ctx.fillStyle = white;
      ctx.beginPath();
      ctx.moveTo(0, -s);
      ctx.lineTo(s * 0.17, -s * 0.68);
      ctx.lineTo(s * 0.17, s * 0.16);
      ctx.lineTo(-s * 0.17, s * 0.16);
      ctx.lineTo(-s * 0.17, -s * 0.68);
      ctx.closePath();
      ctx.fill();
      ctx.fillRect(-s * 0.52, s * 0.16, s * 1.04, s * 0.19);
      ctx.fillRect(-s * 0.11, s * 0.35, s * 0.22, s * 0.42);

    } else if (kind === 'archer') {
      ctx.strokeStyle = white;
      ctx.lineWidth = Math.max(1.6, s * 0.17);
      ctx.beginPath();
      ctx.arc(s * 0.5, 0, s * 0.92, Math.PI * 0.5, Math.PI * 1.5);
      ctx.stroke();

      ctx.lineWidth = Math.max(1, s * 0.075);
      ctx.beginPath();
      ctx.moveTo(s * 0.5, -s * 0.92);
      ctx.lineTo(s * 0.5, s * 0.92);
      ctx.stroke();

      ctx.lineWidth = Math.max(1.4, s * 0.12);
      ctx.beginPath();
      ctx.moveTo(-s * 0.85, 0);
      ctx.lineTo(s * 0.75, 0);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(s * 0.75, 0);
      ctx.lineTo(s * 0.45, -s * 0.24);
      ctx.moveTo(s * 0.75, 0);
      ctx.lineTo(s * 0.45, s * 0.24);
      ctx.stroke();

    } else if (kind === 'knight') {
      ctx.rotate(-Math.PI / 4);
      ctx.strokeStyle = white;
      ctx.lineWidth = Math.max(2, s * 0.19);
      ctx.beginPath();
      ctx.moveTo(0, s * 0.95);
      ctx.lineTo(0, -s * 0.72);
      ctx.stroke();
      ctx.fillStyle = white;
      ctx.beginPath();
      ctx.moveTo(0, -s * 1.02);
      ctx.lineTo(0, -s * 0.62);
      ctx.lineTo(s * 0.72, -s * 0.82);
      ctx.closePath();
      ctx.fill();

    } else if (kind === 'mage') {
      ctx.rotate(-Math.PI / 8);
      ctx.strokeStyle = white;
      ctx.lineWidth = Math.max(2, s * 0.15);
      ctx.beginPath();
      ctx.moveTo(0, s * 0.98);
      ctx.lineTo(0, -s * 0.34);
      ctx.stroke();
      ctx.fillStyle = white;
      ctx.beginPath();
      ctx.arc(0, -s * 0.68, s * 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.7)';
      ctx.lineWidth = Math.max(1, s * 0.09);
      for (var i = 0; i < 4; i++) {
        var ang = i * Math.PI / 2 + Math.PI / 4;
        ctx.beginPath();
        ctx.moveTo(Math.cos(ang) * s * 0.44, -s * 0.68 + Math.sin(ang) * s * 0.44);
        ctx.lineTo(Math.cos(ang) * s * 0.66, -s * 0.68 + Math.sin(ang) * s * 0.66);
        ctx.stroke();
      }
    }

    ctx.restore();
  }

  /* ---------------- 特效 ---------------- */

  function drawEffects(now) {
    effects.forEach(function (e) {
      var p = Math.min(1, (now - e.start) / e.dur);
      var x = e.c * tile, y = e.r * tile;

      if (e.type === 'flash') {
        ctx.fillStyle = 'rgba(255,255,255,' + (0.5 * (1 - p)) + ')';
        ctx.fillRect(x, y, tile, tile);
      } else if (e.type === 'tap') {
        ctx.fillStyle = 'rgba(255,255,255,' + (0.28 * (1 - p)) + ')';
        roundRect(x + 1, y + 1, tile - 2, tile - 2, tile * 0.16);
        ctx.fill();
      } else if (e.type === 'puff') {
        ctx.strokeStyle = 'rgba(230,220,200,' + (0.65 * (1 - p)) + ')';
        ctx.lineWidth = Math.max(1.5, tile * 0.06);
        ctx.beginPath();
        ctx.arc(x + tile / 2, y + tile / 2, tile * (0.2 + p * 0.55), 0, Math.PI * 2);
        ctx.stroke();
      } else if (e.type === 'float') {
        var up = p * tile * 0.85;
        ctx.font = '700 ' + Math.max(11, Math.round(tile * 0.42)) + 'px "PingFang SC", "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = Math.max(2, tile * 0.1);
        ctx.strokeStyle = 'rgba(0,0,0,' + (0.75 * (1 - p)) + ')';
        ctx.strokeText(e.text, x + tile / 2, y + tile * 0.42 - up);
        ctx.globalAlpha = 1 - p * p;
        ctx.fillStyle = e.color || '#ffd6cf';
        ctx.fillText(e.text, x + tile / 2, y + tile * 0.42 - up);
        ctx.globalAlpha = 1;
      }
    });
  }

  /* 圆角矩形：Safari 16 以下没有 ctx.roundRect，这里自己兜一层 */
  function roundRect(x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    if (ctx.roundRect) {
      ctx.roundRect(x, y, w, h, r);
      return;
    }
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
  }
})();
