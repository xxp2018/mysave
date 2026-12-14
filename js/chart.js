/* ============ chart.js — Canvas 实时趋势图 ============ */
(function (global) {
  'use strict';

  var MAX_ROWS = 6;      // 竖向最多格子数：连续同类先向下叠满 6 格，再在底部横向延伸
  var CELL = 28;         // 单元格边长（保证 6 行整列完整可见）
  var GAP = 3;           // 格间距
  var PAD = 7;           // 内边距
  var COL_W = CELL + GAP;
  var RADIUS = 9.4;      // 结果圈半径
  var canvas, ctx, wrap, emptyEl;

  function init() {
    canvas = document.getElementById('trendCanvas');
    wrap = document.getElementById('chartWrap');
    emptyEl = document.getElementById('chartEmpty');
    ctx = canvas.getContext('2d');
  }

  function css(name) {
    return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  }

  /**
   * 将「每期读取的结果」排布成绘制指令。
   *
   * 排布规则（6 行 × N 列 的格子）：
   *  - 一段连续同类结果占一列，从第 1 行「从上到下」叠，最多 6 格；
   *  - 叠满 6 格后同类还在继续 → 停在最底行（第 6 行），向右侧继续横向延伸，
   *    形成底部一条横线（不会冒出第 7 行，也不会在上面另起一列把连续性打断）；
   *  - 一旦换成另一种结果（红 ↔ 蓝），新一段紧挨着「上一段第一个结果」右侧的那一列，
   *    从第 1 行重新往下排 —— 不是接在长龙尾巴后面（尾巴只占最底行，换色回到顶部对齐）。
   *    这一列的最底行可能已被上一段的尾巴占着，那一格就顺延到右边第一个空格。
   *
   * 和局不单独占格：它不产生新圈，只在「当前最后一个结果圈」上叠一条绿色横线
   * （cells[].ties 计数）。连续多期和 → 同一个圈上叠多条横线，等间距铺开不重合。
   * 因此和局也不打断连续性判断：红大 / 和 / 红大 仍算连续同类，向下叠加。
   *
   * 终极6 也是红：它只是「红圈里多一个 6 字样」，不是另一种颜色。所以排布时按红大计入
   * 同一段连续性（红 / 终极6 / 红 仍是同一列往下叠，不会把红段切成两截），
   * 只有画圈时才区分——终极6 在红圈中央多写一个 6。
   */
  function kindOf(res) {
    return res === 'ultimate6' ? 'redBig' : res; // 终极6 归入红大
  }

  function layout(records) {
    var cells = [];      // {col,row,result,ties}
    var taken = {};      // 已占格子：'col,row' -> true
    var col = 0, row = 0;
    var runStartCol = 0; // 本段第一个结果所在的列
    var lastType = null;
    var started = false;

    function isFree(c, r) { return !taken[c + ',' + r]; }

    records.forEach(function (r) {
      var res = r && r.result;
      if (res === 'tie') {
        // 和局：不占格，叠在上一个结果圈上；前面还没有圈（最早几期就和）时无圈可叠，忽略
        if (cells.length) cells[cells.length - 1].ties++;
        return;
      }
      if (['redBig', 'blueBig', 'ultimate6'].indexOf(res) < 0) return; // 异常/未知不画
      var kind = kindOf(res);     // 排布只看「红 / 蓝」，终极6 当红

      if (!started) {
        started = true;             // 第一个结果落在第 1 列第 1 行
        col = 0; row = 0; runStartCol = 0;
      } else if (lastType === kind) {
        if (row < MAX_ROWS - 1) {
          row++;                    // 同类继续：向下叠一格
          while (!isFree(col, row)) col++;   // 该格被更早的底部横展占掉 → 顺到右一列同行
        } else {
          col++;                    // 已到最底行：保持最底行，向右横向延伸
          while (!isFree(col, row)) col++;
        }
      } else {
        col = runStartCol + 1;      // 换色：紧挨「上一段第一个结果」右侧那一列
        row = 0;                    // 从第 1 行重新往下排
        while (!isFree(col, row)) col++;
        runStartCol = col;
      }
      taken[col + ',' + row] = true;
      cells.push({ col: col, row: row, result: res, kind: kind, ties: 0 });
      lastType = kind;
    });

    var maxCol = cells.reduce(function (m, c) { return Math.max(m, c.col); }, 0);
    return { cells: cells, maxCol: maxCol };
  }

  function draw(records) {
    if (!ctx) init();
    var dpr = window.devicePixelRatio || 1;
    var recs = records || [];
    var lay = layout(recs);

    var dataCols = Math.max(1, lay.maxCol + 1);
    var height = PAD * 2 + MAX_ROWS * CELL;

    var clientW = wrap.clientWidth || 360;
    var visibleCols = Math.max(1, Math.floor((clientW - PAD * 2 + GAP) / COL_W));
    var cols = Math.max(visibleCols, dataCols);
    var width = Math.max(clientW, PAD * 2 + cols * COL_W - GAP);

    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);

    var grid = css('--grid-line') || '#eef1f6';
    var chartBg = css('--chart-bg') || '#fbfcfe';
    var red = css('--red') || '#e5484d';
    var blue = css('--blue') || '#2f7ef7';
    var green = css('--green') || '#2fae6a';

    // 背景
    ctx.fillStyle = chartBg;
    ctx.fillRect(0, 0, width, height);

    // 浅白网格：铺满所有列（含空列）
    for (var c = 0; c < cols; c++) {
      for (var r = 0; r < MAX_ROWS; r++) {
        var x = PAD + c * COL_W;
        var y = PAD + r * CELL;
        var s = CELL - GAP;
        ctx.fillStyle = chartBg;
        ctx.fillRect(x, y, s, s);
        ctx.strokeStyle = grid;
        ctx.lineWidth = 1;
        ctx.strokeRect(x + 0.5, y + 0.5, s - 1, s - 1);
      }
    }

    // 每期结果的圈：只有红/蓝两种颜色；终极6 是红圈，圈中央多一个 6；有和局则叠绿横线
    lay.cells.forEach(function (cell) {
      var cx = PAD + cell.col * COL_W + (CELL - GAP) / 2;
      var cy = PAD + cell.row * CELL + (CELL - GAP) / 2;

      var isUltimate = cell.result === 'ultimate6';
      var color = cell.kind === 'blueBig' ? blue : red;

      ctx.beginPath();
      ctx.arc(cx, cy, RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = hexA(color, .12);
      ctx.fill();
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();

      // 和局标记：在这一期圈上横穿绿线（连续和就是多条，互不重合）
      if (cell.ties > 0) drawTieLines(cx, cy, cell.ties, green);

      // 终极6：同一只红圈，中央加写「6」（放在横线之后画，免得被绿线盖住）
      if (isUltimate) {
        ctx.font = 'bold 12px -apple-system, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        if (cell.ties > 0) {
          ctx.lineWidth = 3.2;
          ctx.strokeStyle = chartBg;
          ctx.strokeText('6', cx, cy + 1);
        }
        ctx.fillStyle = color;
        ctx.fillText('6', cx, cy + 1);
      }
      // 红大 / 蓝大：空心圈，颜色区分
    });

    // 最新一期高亮标记
    if (lay.cells.length) {
      var last = lay.cells[lay.cells.length - 1];
      var hx = PAD + last.col * COL_W + (CELL - GAP) / 2;
      var hy = PAD + last.row * CELL + (CELL - GAP) / 2;
      ctx.beginPath();
      ctx.arc(hx, hy, RADIUS + 3, 0, Math.PI * 2);
      ctx.strokeStyle = hexA(css('--accent') || red, .5);
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    emptyEl.style.display = lay.cells.length ? 'none' : 'flex';

    // 数据超出可视区时自动滚动到最新（最右）
    wrap.scrollLeft = dataCols > visibleCols ? wrap.scrollWidth : 0;
  }

  /**
   * 在结果圈上画「和」的绿色横线。
   * n 条线沿竖向等间距铺开（n=1 走直径正中），线宽随间距自动收窄，
   * 保证相邻两条之间始终留出缝隙——连续出现和时是「连续横穿、且互不重合」。
   * 每条线的长度取该高度上的弦长再加一点出圈，越靠上下越短，不会画出圈外太远。
   */
  function drawTieLines(cx, cy, n, color) {
    if (n <= 0) return;
    var span = 2 * (RADIUS - 1.4);                       // 竖向可分布高度（圈内）
    var step = n > 1 ? Math.min(4.4, span / (n - 1)) : 0; // 相邻两线的中心距
    var lw = n === 1 ? 2 : Math.min(1.8, Math.max(1, step * 0.62)); // 线宽 < 间距 → 不重合
    ctx.strokeStyle = color;
    ctx.lineWidth = lw;
    ctx.lineCap = 'round';
    for (var i = 0; i < n; i++) {
      var dy = (i - (n - 1) / 2) * step;
      var half = Math.sqrt(Math.max(RADIUS * RADIUS - dy * dy, 1)) + 1.1;
      ctx.beginPath();
      ctx.moveTo(cx - half, cy + dy);
      ctx.lineTo(cx + half, cy + dy);
      ctx.stroke();
    }
  }

  function hexA(hex, a) {
    if (!hex) return 'rgba(0,0,0,' + a + ')';
    hex = hex.replace('#', '');
    if (hex.length === 3) hex = hex.split('').map(function (c) { return c + c; }).join('');
    var r = parseInt(hex.slice(0, 2), 16);
    var g = parseInt(hex.slice(2, 4), 16);
    var b = parseInt(hex.slice(4, 6), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }

  global.Chart = { init: init, draw: draw };
})(window);
