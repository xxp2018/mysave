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

  /** 将记录序列排布成绘制指令 */
  function layout(records) {
    var cells = [];      // {col,row,result,lines}
    var col = 0, row = 0;
    var lastType = null;
    var lastCell = null;
    var lineSeq = 0;

    records.forEach(function (r) {
      var res = r.result;
      if (res === 'tie') {
        // 和局：在上一期结果的圈上叠加浅绿横线，不画新圈
        if (lastCell) {
          lastCell.lines = lastCell.lines || [];
          lastCell.lines.push(lineSeq++);
        }
        return;
      }
      // 非和局：红大/蓝大/终极6
      if (lastType === res && row < MAX_ROWS - 1) {
        row++; // 连续同类向下叠加
      } else {
        col++; // 换行或超6格 → 向右延伸新列
        row = 0;
      }
      var cell = { col: col, row: row, result: res, lines: [] };
      cells.push(cell);
      lastCell = cell;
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

    // 数据需要的列数（至少 1 列）
    var dataCols = Math.max(1, lay.maxCol + 1);
    var height = PAD * 2 + MAX_ROWS * CELL;

    // 可视宽度能容纳的列数：保证无结果的地方也铺满浅白格子
    var clientW = wrap.clientWidth || 360;
    var visibleCols = Math.max(1, Math.ceil((clientW - PAD * 2 + GAP) / COL_W));
    var cols = Math.max(visibleCols, dataCols);
    var width = Math.max(clientW, PAD * 2 + cols * COL_W);
    // 宽度取整到完整格子，避免右侧出现无格子的空白带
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

    // 浅白色网格：铺满所有列（含无数据的空列），每列 MAX_ROWS 个格子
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

    // 结果圈
    lay.cells.forEach(function (cell) {
      var cx = PAD + cell.col * COL_W + (CELL - GAP) / 2;
      var cy = PAD + cell.row * CELL + (CELL - GAP) / 2;

      if (cell.result === 'ultimate6') {
        // 红圈 + 金色6
        ctx.beginPath();
        ctx.arc(cx, cy, RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = hexA(red, .12);
        ctx.fill();
        ctx.strokeStyle = red; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = gold;
        ctx.font = 'bold 12px -apple-system, sans-serif';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillText('6', cx, cy + 1);
      } else {
        var color = cell.result === 'redBig' ? red : blue;
        ctx.beginPath();
        ctx.arc(cx, cy, RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = hexA(color, .12);
        ctx.fill();
        ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.stroke();
      }

      // 和局横线：在该圈上依次叠加多条浅绿横线
      (cell.lines || []).forEach(function (idx, i) {
        var offset = (i % 5) * 3 - 6;
        ctx.beginPath();
        ctx.moveTo(cx - RADIUS + 2, cy + offset);
        ctx.lineTo(cx + RADIUS - 2, cy + offset);
        ctx.strokeStyle = hexA(green, .65);
        ctx.lineWidth = 1.5;
        ctx.stroke();
      });
    });

    // 最新一列高亮标记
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

    // 空数据提示（网格始终显示）
    emptyEl.style.display = recs.length ? 'none' : 'flex';

    // 数据超出可视区时自动滚动到最新（最右），否则停在最左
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
