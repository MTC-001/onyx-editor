(function () {
  'use strict';
  const cv = document.getElementById('cv');
  const ctx = cv.getContext('2d');
  const tipPill = document.getElementById('tip-pill');
  const sizeBadge = document.getElementById('size-badge');
  const toolBar = document.getElementById('tool-bar');
  const textInput = document.getElementById('text-input');
  const mosaicTmp = document.createElement('canvas');
  const mctx = mosaicTmp.getContext('2d');

  const bg = new Image();
  let viewW = 1280, viewH = 800, scaleX = 1, scaleY = 1; // viewW/viewH 始终为覆盖层 CSS 视口像素
  let sel = null;
  let tool = 'select';
  let color = '#ef4444';
  let lineWidth = 3.5;
  let dashed = false;
  let fontSize = 20;
  let fontBold = true;
  const shapes = [];
  const redoStack = [];
  let draft = null;
  let polyDraft = null; // { type:'polyline', points:[[x,y]...], preview:[x,y]|null, color, width, dash }
  let drag = null;
  let textPos = null;
  let textActive = false;
  let committingText = false;
  let lastActivitySent = 0;

  function pingActivity() {
    const now = Date.now();
    if (now - lastActivitySent > 5000) {
      lastActivitySent = now;
      try { window.ssBridge.activity(); } catch (_) {}
    }
  }

  function syncViewportMetrics() {
    viewW = window.innerWidth || document.documentElement.clientWidth || 1280;
    viewH = window.innerHeight || document.documentElement.clientHeight || 800;
    cv.style.width = viewW + 'px';
    cv.style.height = viewH + 'px';
    if (bg.complete && bg.naturalWidth && bg.naturalHeight) {
      scaleX = bg.naturalWidth / viewW;
      scaleY = bg.naturalHeight / viewH;
    }
  }
  window.addEventListener('resize', () => { syncViewportMetrics(); render(); });

  function init(payload) {
    syncViewportMetrics();
    cv.width = payload.imgW; cv.height = payload.imgH;
    scaleX = payload.imgW / viewW;
    scaleY = payload.imgH / viewH;
    bg.onload = () => {
      // 以位图真实像素尺寸为唯一基准，CSS 视口像素与鼠标 clientX/clientY 一一对应
      if (bg.naturalWidth && bg.naturalHeight) { cv.width = bg.naturalWidth; cv.height = bg.naturalHeight; }
      syncViewportMetrics();
      render();
      // 连续两个 animation frame 确保背景图与首帧已真正光栅化上屏，再允许主进程 show 窗口（防黑屏闪烁）
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          try { window.ssBridge.painted(); } catch (_) {}
        });
      });
    };
    bg.onerror = () => {
      // 背景解码异常兜底：立即取消覆盖层，绝不显示纯色空窗
      try { window.ssBridge.cancel(); } catch (_) {}
    };
    bg.src = payload.dataUrl;
  }

  function drawArrow(c, x1, y1, x2, y2, lw) {
    const ang = Math.atan2(y2 - y1, x2 - x1);
    const head = Math.max(12, lw * 4.2);
    const dash = c.getLineDash();
    c.beginPath();
    c.moveTo(x1, y1);
    c.lineTo(x2, y2);
    c.stroke();
    c.setLineDash([]); // 箭头头部实心填充，不受虚线影响
    c.beginPath();
    c.moveTo(x2, y2);
    c.lineTo(x2 - head * Math.cos(ang - Math.PI / 6), y2 - head * Math.sin(ang - Math.PI / 6));
    c.lineTo(x2 - head * Math.cos(ang + Math.PI / 6), y2 - head * Math.sin(ang + Math.PI / 6));
    c.closePath();
    c.fill();
    c.setLineDash(dash);
  }

  function pixelate(c, x, y, w, h) {
    if (w < 2 || h < 2) return;
    const sx = Math.max(1, Math.round(w / 11));
    const sy = Math.max(1, Math.round(h / 11));
    mosaicTmp.width = sx; mosaicTmp.height = sy;
    mctx.imageSmoothingEnabled = true;
    mctx.drawImage(bg, x * scaleX, y * scaleY, w * scaleX, h * scaleY, 0, 0, sx, sy);
    c.save();
    c.imageSmoothingEnabled = false;
    c.drawImage(mosaicTmp, 0, 0, sx, sy, x, y, w, h);
    c.restore();
  }

  function drawShape(c, s) {
    c.save();
    const col = s.color || '#ef4444';
    c.strokeStyle = col;
    c.fillStyle = col;
    c.lineWidth = s.width || 3.5;
    c.lineCap = 'round';
    c.lineJoin = 'round';
    if (s.dash) c.setLineDash([Math.max(7, c.lineWidth * 2.8), Math.max(5, c.lineWidth * 2)]);
    const w = s.w || 0, h = s.h || 0;
    if (s.type === 'rect') {
      c.strokeRect(s.x, s.y, w, h);
    } else if (s.type === 'ellipse') {
      if (w > 1 && h > 1) {
        c.beginPath();
        c.ellipse(s.x + w / 2, s.y + h / 2, w / 2, h / 2, 0, 0, Math.PI * 2);
        c.stroke();
      }
    } else if (s.type === 'circle') {
      const r = Math.min(w, h) / 2;
      if (r > 0.5) {
        c.beginPath();
        c.arc(s.x + w / 2, s.y + h / 2, r, 0, Math.PI * 2);
        c.stroke();
      }
    } else if (s.type === 'triangle') {
      if (w > 2 && h > 2) {
        c.beginPath();
        c.moveTo(s.x + w / 2, s.y);
        c.lineTo(s.x + w, s.y + h);
        c.lineTo(s.x, s.y + h);
        c.closePath();
        c.stroke();
      }
    } else if (s.type === 'line') {
      c.beginPath();
      c.moveTo(s.x1, s.y1);
      c.lineTo(s.x2, s.y2);
      c.stroke();
    } else if (s.type === 'arrow') {
      drawArrow(c, s.x1, s.y1, s.x2, s.y2, c.lineWidth);
    } else if (s.type === 'pen' || s.type === 'polyline') {
      const pts = s.points || [];
      const drawPts = s.preview ? pts.concat([s.preview]) : pts;
      if (drawPts.length > 1) {
        c.beginPath();
        c.moveTo(drawPts[0][0], drawPts[0][1]);
        for (let i = 1; i < drawPts.length; i++) c.lineTo(drawPts[i][0], drawPts[i][1]);
        c.stroke();
      } else if (s.type === 'polyline' && drawPts.length === 1) {
        c.fillRect(drawPts[0][0] - 1.5, drawPts[0][1] - 1.5, 3, 3);
      }
    } else if (s.type === 'text') {
      const fs = s.fontSize || 20;
      c.font = (s.bold !== false ? 'bold ' : '') + fs + 'px "Microsoft YaHei", "Segoe UI", sans-serif';
      c.textBaseline = 'alphabetic';
      c.lineWidth = Math.max(3, fs * 0.18);
      c.setLineDash([]);
      // 白字/浅色字用深色描边，其余颜色用白描边，任何背景上文字都清晰可读
      c.strokeStyle = col === '#ffffff' ? 'rgba(15,23,42,0.94)' : 'rgba(255,255,255,0.94)';
      c.lineJoin = 'round';
      c.strokeText(s.text, s.x, s.y);
      c.fillText(s.text, s.x, s.y);
    } else if (s.type === 'mosaic') {
      pixelate(c, s.x, s.y, w, h);
    }
    c.restore();
  }

  function handlesFor(r) {
    const x = r.x, y = r.y, w = r.w, h = r.h;
    return [
      { id: 'nw', x, y, cur: 'nwse-resize' }, { id: 'n', x: x + w / 2, y, cur: 'ns-resize' }, { id: 'ne', x: x + w, y, cur: 'nesw-resize' },
      { id: 'w', x, y: y + h / 2, cur: 'ew-resize' }, { id: 'e', x: x + w, y: y + h / 2, cur: 'ew-resize' },
      { id: 'sw', x, y: y + h, cur: 'nesw-resize' }, { id: 's', x: x + w / 2, y: y + h, cur: 'ns-resize' }, { id: 'se', x: x + w, y: y + h, cur: 'nwse-resize' },
    ];
  }

  function render() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cv.width, cv.height);
    ctx.drawImage(bg, 0, 0, cv.width, cv.height); // 原图像素 1:1 铺底，再由 CSS 等比显示到视口
    ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
    ctx.fillStyle = 'rgba(12, 18, 32, 0.46)';
    if (!sel) {
      ctx.fillRect(0, 0, viewW, viewH);
      tipPill.style.display = 'block';
      tipPill.textContent = '拖动框选区域 · Enter 保存截图 · Esc 取消';
      sizeBadge.style.display = 'none';
      toolBar.style.display = 'none';
      return;
    }
    tipPill.style.display = 'none';
    ctx.fillRect(0, 0, viewW, sel.y);
    ctx.fillRect(0, sel.y + sel.h, viewW, Math.max(0, viewH - (sel.y + sel.h)));
    ctx.fillRect(0, sel.y, sel.x, sel.h);
    ctx.fillRect(sel.x + sel.w, sel.y, Math.max(0, viewW - (sel.x + sel.w)), sel.h);

    for (const s of shapes) drawShape(ctx, s);
    if (draft) drawShape(ctx, draft);
    if (polyDraft) drawShape(ctx, polyDraft);

    ctx.save();
    ctx.strokeStyle = '#3b82f6';
    ctx.lineWidth = 2;
    ctx.setLineDash([]);
    ctx.strokeRect(sel.x, sel.y, sel.w, sel.h);
    for (const hd of handlesFor(sel)) {
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(hd.x - 3.5, hd.y - 3.5, 7, 7);
      ctx.strokeRect(hd.x - 3.5, hd.y - 3.5, 7, 7);
    }
    ctx.restore();

    const pw = Math.round(sel.w * scaleX), ph = Math.round(sel.h * scaleY);
    sizeBadge.textContent = pw + ' × ' + ph + ' px';
    sizeBadge.style.display = 'block';
    sizeBadge.style.left = Math.max(4, Math.min(viewW - 120, sel.x)) + 'px';
    sizeBadge.style.top = Math.max(4, sel.y - 26) + 'px';

    if (!textActive) {
      toolBar.style.display = 'flex';
      // 折线提示叠在工具栏上方尺寸徽标右侧不遮挡，改用 title/徽标文本提示
      if (polyDraft) sizeBadge.textContent += ' · 折线绘制中：单击加点，双击/回车结束，Esc 取消折线';
      const bw = toolBar.offsetWidth || 620, bh = toolBar.offsetHeight || 80;
      let tx = sel.x + sel.w - bw;
      tx = Math.max(10, Math.min(tx, viewW - bw - 10));
      let ty = sel.y + sel.h + 10;
      if (ty + bh > viewH - 8) ty = sel.y - bh - 10;
      if (ty < 8) ty = Math.max(8, Math.min(viewH - bh - 10, sel.y + sel.h - bh - 10));
      toolBar.style.left = Math.round(tx) + 'px';
      toolBar.style.top = Math.round(ty) + 'px';
    } else {
      toolBar.style.display = 'none';
    }
  }

  function hitTestHandle(mx, my) {
    if (!sel) return null;
    for (const hd of handlesFor(sel)) {
      if (Math.abs(mx - hd.x) <= 7 && Math.abs(my - hd.y) <= 7) return hd;
    }
    return null;
  }

  function inSel(mx, my) {
    return sel && mx >= sel.x && mx <= sel.x + sel.w && my >= sel.y && my <= sel.y + sel.h;
  }

  function pushShape(s) {
    if (!s) return;
    shapes.push(s);
    redoStack.length = 0;
  }

  function undoShape() {
    if (shapes.length) { redoStack.push(shapes.pop()); render(); }
  }
  function redoShape() {
    if (redoStack.length) { shapes.push(redoStack.pop()); render(); } else if (polyDraft) { finishPolyline(); }
  }

  function finishPolyline() {
    if (!polyDraft) return;
    const pts = polyDraft.points.slice();
    polyDraft = null;
    if (pts.length >= 2) {
      // 去掉距离过近的重复尾点
      const cleanPts = [pts[0]];
      for (let i = 1; i < pts.length; i++) {
        const last = cleanPts[cleanPts.length - 1];
        if (Math.hypot(pts[i][0] - last[0], pts[i][1] - last[1]) >= 3) cleanPts.push(pts[i]);
      }
      if (cleanPts.length >= 2) {
        pushShape({ type: 'polyline', points: cleanPts, color, width: lineWidth, dash: dashed });
      }
    }
    render();
  }

  function commitText() {
    if (!textActive || committingText) return;
    committingText = true;
    const val = textInput.value.trim();
    textActive = false;
    textInput.style.display = 'none';
    textInput.value = '';
    if (val && textPos) {
      pushShape({ type: 'text', x: textPos.x, y: textPos.y, text: val, color, fontSize, bold: fontBold });
    }
    textPos = null;
    committingText = false;
    render();
  }

  function cancelText() {
    textActive = false;
    textPos = null;
    textInput.value = '';
    textInput.style.display = 'none';
    render();
  }

  textInput.addEventListener('blur', () => { if (textActive) commitText(); });
  textInput.addEventListener('keydown', (ev) => {
    ev.stopPropagation();
    if (ev.key === 'Enter') { ev.preventDefault(); commitText(); }
    else if (ev.key === 'Escape') { ev.preventDefault(); cancelText(); }
  });

  function updateTextInputStyle() {
    textInput.style.fontSize = fontSize + 'px';
    textInput.style.fontWeight = fontBold ? 'bold' : 'normal';
    textInput.style.height = Math.max(30, fontSize + 14) + 'px';
  }

  function openTextInput(mx, my) {
    commitText();
    textPos = { x: mx, y: Math.max(my, fontSize + 4) };
    textActive = true;
    updateTextInputStyle();
    textInput.style.color = color;
    textInput.style.left = Math.round(Math.min(mx, viewW - 260)) + 'px';
    textInput.style.top = Math.round(Math.max(8, textPos.y - fontSize - 8)) + 'px';
    textInput.style.border = '2px solid ' + color;
    textInput.style.display = 'block';
    render();
    setTimeout(() => textInput.focus(), 20);
  }

  function setTool(next) {
    if (textActive) commitText();
    if (polyDraft) finishPolyline();
    tool = next;
    document.querySelectorAll('[data-tool]').forEach((b) => b.classList.toggle('active', b.getAttribute('data-tool') === tool));
    render();
  }

  document.querySelectorAll('[data-tool]').forEach((b) => b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setTool(b.getAttribute('data-tool'));
  }));
  document.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    if (textActive) commitText();
    color = b.getAttribute('data-color');
    document.querySelectorAll('[data-color]').forEach((d) => d.classList.toggle('active', d === b));
  }));
  document.querySelectorAll('[data-width]').forEach((b) => b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    lineWidth = parseFloat(b.getAttribute('data-width')) || 3.5;
    document.querySelectorAll('[data-width]').forEach((d) => d.classList.toggle('active', d === b));
  }));
  document.querySelectorAll('[data-fontsize]').forEach((b) => b.addEventListener('click', (ev) => {
    ev.stopPropagation();
    fontSize = parseInt(b.getAttribute('data-fontsize'), 10) || 20;
    document.querySelectorAll('[data-fontsize]').forEach((d) => d.classList.toggle('active', d === b));
    updateTextInputStyle();
  }));
  document.getElementById('opt-dash').addEventListener('click', (ev) => {
    ev.stopPropagation();
    dashed = !dashed;
    ev.currentTarget.classList.toggle('active', dashed);
  });
  document.getElementById('opt-bold').addEventListener('click', (ev) => {
    ev.stopPropagation();
    fontBold = !fontBold;
    ev.currentTarget.classList.toggle('active', fontBold);
    updateTextInputStyle();
  });
  document.getElementById('btn-undo').addEventListener('click', (ev) => { ev.stopPropagation(); undoShape(); });
  document.getElementById('btn-redo').addEventListener('click', (ev) => { ev.stopPropagation(); redoShape(); });
  document.getElementById('btn-cancel').addEventListener('click', (ev) => { ev.stopPropagation(); window.ssBridge.cancel(); });
  document.getElementById('btn-done').addEventListener('click', (ev) => { ev.stopPropagation(); finish(); });
  toolBar.addEventListener('mousedown', (ev) => ev.stopPropagation());

  cv.addEventListener('contextmenu', (ev) => {
    ev.preventDefault();
    // 右键快捷取消当前进行中的折线/草稿；否则清空选区返回初始框选态
    if (polyDraft) { polyDraft = null; render(); return; }
    if (sel && !drag) { sel = null; shapes.length = 0; render(); }
  });

  cv.addEventListener('mousedown', (ev) => {
    pingActivity();
    if (ev.button !== 0) return;
    const mx = ev.clientX, my = ev.clientY;
    if (textActive && !(ev.target === textInput)) { commitText(); }

    // 折线工具：每次左键单击加一个顶点（双击/回车结束由 dblclick 与 Enter 处理）
    if (tool === 'polyline' && sel && inSel(mx, my) && !hitTestHandle(mx, my)) {
      if (!polyDraft) polyDraft = { type: 'polyline', points: [], preview: null, color, width: lineWidth, dash: dashed };
      polyDraft.points.push([mx, my]);
      render();
      return;
    }

    if (!sel) {
      drag = { mode: 'new', sx: mx, sy: my };
      sel = { x: mx, y: my, w: 0, h: 0 };
      render();
      return;
    }
    const hh = hitTestHandle(mx, my);
    if (hh) { drag = { mode: hh.id, orig: Object.assign({}, sel), sx: mx, sy: my }; return; }
    if (inSel(mx, my) && tool === 'select') {
      drag = { mode: 'move', orig: Object.assign({}, sel), sx: mx, sy: my, lastX: mx, lastY: my };
      return;
    }
    if (!inSel(mx, my)) {
      // 在选区外按下重新框选（保存原 shapes 仅供不撤销？重选区域后旧标注不适用于新选区，清空且清空重做）
      if (polyDraft) polyDraft = null;
      draft = null;
      drag = { mode: 'new', sx: mx, sy: my };
      sel = { x: mx, y: my, w: 0, h: 0 };
      shapes.length = 0;
      redoStack.length = 0;
      render();
      return;
    }
    if (tool === 'text') { openTextInput(mx, my); return; }
    if (tool === 'rect' || tool === 'ellipse' || tool === 'circle' || tool === 'triangle' || tool === 'mosaic') {
      draft = { type: tool, x: mx, y: my, w: 0, h: 0, color, width: lineWidth, dash: dashed, _sx: mx, _sy: my };
      if (tool === 'mosaic') { delete draft.color; }
    } else if (tool === 'arrow' || tool === 'line') {
      draft = { type: tool, x1: mx, y1: my, x2: mx, y2: my, color, width: lineWidth, dash: dashed };
    } else if (tool === 'pen') {
      draft = { type: 'pen', points: [[mx, my]], color, width: lineWidth };
    }
    render();
  });

  cv.addEventListener('dblclick', (ev) => {
    if (polyDraft) {
      ev.preventDefault();
      finishPolyline();
    }
  });

  window.addEventListener('mousemove', (ev) => {
    const mx = ev.clientX, my = ev.clientY;
    if (!drag && sel) {
      const hd = hitTestHandle(mx, my);
      cv.style.cursor = hd ? hd.cur : (inSel(mx, my) && tool === 'select' ? 'move' : 'crosshair');
    }
    if (polyDraft) {
      polyDraft.preview = [mx, my];
      render();
    }
    if (drag) {
      const dx = mx - drag.sx, dy = my - drag.sy;
      if (drag.mode === 'new') {
        sel.x = Math.max(0, Math.min(drag.sx, mx));
        sel.y = Math.max(0, Math.min(drag.sy, my));
        sel.w = Math.abs(dx);
        sel.h = Math.abs(dy);
      } else if (drag.mode === 'move') {
        const nx = Math.max(0, Math.min(viewW - sel.w, drag.orig.x + dx));
        const ny = Math.max(0, Math.min(viewH - sel.h, drag.orig.y + dy));
        const mdx = nx - sel.x, mdy = ny - sel.y;
        sel.x = nx; sel.y = ny;
        // 选区移动时，已有标注跟随选区一起平移，保持标注与目标内容的对应关系
        if (mdx || mdy) {
          for (const s of shapes) translateShape(s, mdx, mdy);
        }
      } else {
        const o = drag.orig;
        let x1 = o.x, y1 = o.y, x2 = o.x + o.w, y2 = o.y + o.h;
        if (drag.mode.includes('w')) x1 = Math.min(x2 - 10, o.x + dx);
        if (drag.mode.includes('e')) x2 = Math.max(x1 + 10, o.x + o.w + dx);
        if (drag.mode.includes('n')) y1 = Math.min(y2 - 10, o.y + dy);
        if (drag.mode.includes('s')) y2 = Math.max(y1 + 10, o.y + o.h + dy);
        x1 = Math.max(0, x1); y1 = Math.max(0, y1);
        x2 = Math.min(viewW, x2); y2 = Math.min(viewH, y2);
        sel = { x: x1, y: y1, w: Math.max(10, x2 - x1), h: Math.max(10, y2 - y1) };
      }
      render();
      return;
    }
    if (draft) {
      if (draft.type === 'circle') {
        const rawDx = mx - draft._sx, rawDy = my - draft._sy;
        const side = Math.max(Math.abs(rawDx), Math.abs(rawDy));
        const sx = rawDx < 0 ? -1 : 1, sy = rawDy < 0 ? -1 : 1;
        const rx = sx > 0 ? draft._sx : draft._sx - side;
        const ry = sy > 0 ? draft._sy : draft._sy - side;
        draft.x = Math.max(0, Math.min(viewW, rx));
        draft.y = Math.max(0, Math.min(viewH, ry));
        const maxW = Math.min(Math.abs(viewW - draft.x), side), maxH = Math.min(Math.abs(viewH - draft.y), side);
        const d = Math.min(maxW, maxH);
        draft.w = Math.max(0, d); draft.h = Math.max(0, d);
      } else if (draft.type === 'rect' || draft.type === 'mosaic' || draft.type === 'ellipse' || draft.type === 'triangle') {
        draft.x = Math.min(draft._sx, mx); draft.y = Math.min(draft._sy, my);
        draft.w = Math.abs(mx - draft._sx); draft.h = Math.abs(my - draft._sy);
      } else if (draft.type === 'arrow' || draft.type === 'line') {
        draft.x2 = mx; draft.y2 = my;
      } else if (draft.type === 'pen') {
        const pts = draft.points;
        const last = pts[pts.length - 1];
        if (!last || Math.hypot(mx - last[0], my - last[1]) >= 1.5) pts.push([mx, my]);
      }
      render();
    }
  });

  function translateShape(s, dx, dy) {
    if (typeof s.x === 'number') s.x += dx;
    if (typeof s.y === 'number') s.y += dy;
    if (typeof s.x1 === 'number') { s.x1 += dx; s.y1 += dy; s.x2 += dx; s.y2 += dy; }
    if (Array.isArray(s.points)) s.points = s.points.map((p) => [p[0] + dx, p[1] + dy]);
  }

  window.addEventListener('mouseup', () => {
    if (draft) {
      const validBox = draft.type === 'rect' || draft.type === 'mosaic' || draft.type === 'ellipse' || draft.type === 'circle' || draft.type === 'triangle' ? (draft.w >= 4 && draft.h >= 4) : true;
      const validLine = draft.type === 'arrow' || draft.type === 'line' ? Math.hypot(draft.x2 - draft.x1, draft.y2 - draft.y1) >= 4 : true;
      if (validBox && validLine) pushShape(draft);
      draft = null;
    }
    if (drag) {
      if (sel && (sel.w < 4 || sel.h < 4)) sel = null;
      drag = null;
    }
    render();
  });

  // 窗口失焦兜底：结束拖拽/画笔状态，防止松开鼠标在窗外导致草稿卡在手上
  window.addEventListener('blur', () => {
    if (drag) { if (sel && (sel.w < 4 || sel.h < 4)) sel = null; drag = null; }
    if (draft) { draft = null; }
    render();
  });

  function finish() {
    if (textActive) commitText();
    if (polyDraft) finishPolyline();
    if (!sel || sel.w < 2 || sel.h < 2) return;
    const scX = bg.naturalWidth / viewW, scY = bg.naturalHeight / viewH;
    const W = Math.max(1, Math.round(sel.w * scX));
    const H = Math.max(1, Math.round(sel.h * scY));
    const sx = Math.max(0, Math.min(Math.max(0, bg.naturalWidth - W), Math.round(sel.x * scX)));
    const sy = Math.max(0, Math.min(Math.max(0, bg.naturalHeight - H), Math.round(sel.y * scY)));
    const sw = Math.min(W, bg.naturalWidth - sx), sh = Math.min(H, bg.naturalHeight - sy);
    const out = document.createElement('canvas');
    out.width = W; out.height = H;
    const oc = out.getContext('2d');
    oc.drawImage(bg, sx, sy, sw, sh, 0, 0, sw, sh);
    oc.setTransform(scX, 0, 0, scY, -sx, -sy);
    for (const s of shapes) drawShape(oc, s);
    window.ssBridge.done({ dataUrl: out.toDataURL('image/png'), width: W, height: H });
  }

  window.addEventListener('keydown', (ev) => {
    pingActivity();
    if (ev.target === textInput) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      if (polyDraft) { polyDraft = null; render(); return; } // 先取消未完成的折线，再按 Esc 才退出截图
      window.ssBridge.cancel();
    } else if (ev.key === 'Enter' && !textActive) {
      ev.preventDefault();
      if (polyDraft) { finishPolyline(); return; }
      finish();
    } else if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'z' && !ev.shiftKey) {
      ev.preventDefault(); undoShape();
    } else if ((ev.ctrlKey || ev.metaKey) && (ev.key.toLowerCase() === 'y' || (ev.key.toLowerCase() === 'z' && ev.shiftKey))) {
      ev.preventDefault(); redoShape();
    }
  });

  window.ssBridge.onInit(init);
  window.ssBridge.ready();
})();
