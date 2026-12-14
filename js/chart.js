/* ============ chart.js — Canvas 实时趋势图 ============ */
(function (global) {
  'use strict';

  var MAX_ROWS = 6;      // 竖向最多格子数：连续同类向下叠加，超过则换列
  var CELL = 30;         // 单元格边长（整体缩小，一屏可见更多结果）
  var GAP = 3;           // 格间距
  var PAD = 8;           // 内边距
  var COL_W = CELL + GAP;
  var RADIUS = 10;       // 结果圈半径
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
   * 四种结果——红大/蓝大/和局/终极6——每一期都各画一个圈，按时间从左到右排列。
   * 连续同类向下叠加（最多 6 行），超过则换列，保持紧凑。
   */
  function layout(records) {
    var cells = [];      // {col,row,result}
    var col = 0, row = 0;
    var lastType = null;

    records.forEach(function (r) {
      var res = r && r.result;
      if (['redBig', 'blueBig', 'tie', 'ultimate6'].indexOf(res) < 0) return; // 异常/未知不画
      if (lastType === res && row < MAX_ROWS - 1) {
        row++; // 连续同类向下叠加
      } else {
        col++; // 换结果或超 6 格 → 向右新开一列
        row = 0;
      }
      cells.push({ col: col, row: row, result: res });
      lastType = res;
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
    var visibleCols = Math.max(1, Math.ceil((clientW - PAD * 2 + GAP) / COL_W));
    var cols = Math.max(visibleCols, dataCols);
    var width = Math.max(clientW, PAD * 2 + cols * COL_W);
    cols = Math.max(1, Math.ceil((width - PAD * 2 + GAP) / COL_W));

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
    var gold = css('--gold') || '#d4a017';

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

    // 每期结果的圈：红大=红圈、蓝大=蓝圈、和局=绿圈(内横线)、终极6=金圈(内6)
    lay.cells.forEach(function (cell) {
      var cx = PAD + cell.col * COL_W + (CELL - GAP) / 2;
      var cy = PAD + cell.row * CELL + (CELL - GAP) / 2;

      var color = red;
      if (cell.result === 'blueBig') color = blue;
      else if (cell.result === 'tie') color = green;
      else if (cell.result === 'ultimate6') color = gold;

      ctx.beginPath();
      ctx.arc(cx, cy, RADIUS, 0, Math.PI * 2);
      ctx.fillStyle = hexA(color, .12);
      ctx.fill();
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();

      if (cell.result === 'ultimate6') {
        // 金圈 + 数字 6
        ctx.fillStyle = color;
        ctx.font = 'bold 12px -apple-system, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('6', cx, cy + 1);
      } else if (cell.result === 'tie') {
        // 和局：绿圈内画一条横线表示「和」
        ctx.beginPath();
        ctx.moveTo(cx - 5, cy);
        ctx.lineTo(cx + 5, cy);
        ctx.strokeStyle = color; ctx.lineWidth = 1.6; ctx.stroke();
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

    emptyEl.style.display = recs.length ? 'none' : 'flex';

    // 数据超出可视区时自动滚动到最新（最右）
    wrap.scrollLeft = dataCols > visibleCols ? wrap.scrollWidth : 0;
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
