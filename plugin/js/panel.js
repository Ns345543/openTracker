(function () {
  'use strict';

  const nodeReq =
    (typeof window.cep_node === 'object' && window.cep_node && window.cep_node.require) ||
    (typeof window.require === 'function' ? window.require : null);

  const fs = nodeReq ? nodeReq('fs') : null;
  const path = nodeReq ? nodeReq('path') : null;
  const os = nodeReq ? nodeReq('os') : null;
  const cp = nodeReq ? nodeReq('child_process') : null;

  function extRoot() {
    let p = '';
    if (window.__adobe_cep__ && typeof window.__adobe_cep__.getSystemPath === 'function') {
      p = window.__adobe_cep__.getSystemPath('extension') || '';
    }
    if (p) {
      if (/^file:\/\//i.test(p)) {
        p = decodeURIComponent(p.replace(/^file:\/\//i, ''));
        if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(p)) p = p.slice(1);
      }
      return p;
    }
    if (typeof __dirname !== 'undefined' && path) return path.resolve(__dirname, '..');
    try {
      let wp = decodeURIComponent(new URL('.', window.location.href).pathname);
      if (process.platform === 'win32' && /^\/[A-Za-z]:/.test(wp)) wp = wp.slice(1);
      return wp;
    } catch (_) {
      return '.';
    }
  }

  const OtAttach = window.OtAttach || (nodeReq && path ? nodeReq(path.join(extRoot(), 'engine', 'attach.js')) : null);
  const OtLogic = window.OtLogic || (nodeReq && path ? nodeReq(path.join(extRoot(), 'js', 'logic.js')) : null);
  const OtTour = window.OtTour;
  const workspaces = nodeReq && path ? nodeReq(path.join(extRoot(), 'engine', 'workflow2.js')) : null;
  if (workspaces) workspaces.cleanupStale().catch(() => {});

  function $(id) {
    return document.getElementById(id);
  }

  const logs = [];
  let tracker2Panel = null;
  let last3DScreen = 'screenIdle';
  function log(msg) {
    const line = `[${new Date().toISOString().slice(11, 19)}] ${msg}`;
    logs.push(line);
    if (logs.length > 400) logs.shift();
    const pre = $('diagLog');
    if (pre) pre.textContent = logs.join('\n');
  }

  function resolveNodeBin() {
    if (!fs || !path) return 'node';
    const root = extRoot();
    const isWin = process.platform === 'win32';
    const bundled = path.join(root, 'bin', isWin ? 'win' : 'mac', isWin ? 'node.exe' : 'node');
    if (fs.existsSync(bundled)) return bundled;
    if (process.env.OPENTRACKER_NODE && fs.existsSync(process.env.OPENTRACKER_NODE)) {
      return process.env.OPENTRACKER_NODE;
    }
    if (isWin) {
      const pf = path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe');
      if (fs.existsSync(pf)) return pf;
    }
    return 'node';
  }

  function evalHost(script, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!window.__adobe_cep__ || typeof window.__adobe_cep__.evalScript !== 'function') {
        reject(new Error('Adobe CEP host bridge unavailable.'));
        return;
      }
      let done = false;
      const timer = setTimeout(() => {
        if (!done) {
          done = true;
          reject(new Error(`Host script timed out (${timeoutMs} ms)`));
        }
      }, timeoutMs);

      window.__adobe_cep__.evalScript(script, (res) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (res === 'EvalScript error.') {
          reject(new Error('ExtendScript evaluation error.'));
          return;
        }
        try {
          resolve(res ? JSON.parse(res) : { ok: true });
        } catch (e) {
          resolve({ ok: false, raw: res, error: e.message });
        }
      });
    });
  }

  function newTargetSlot(idx) {
    return {
      name: `Target ${idx + 1}`,
      selState: null,
      target: null,
      rawTrack: null,
      track: null,
      layer: null,
      attached: null,
      off: [0, 0, 0],
      rot: [0, 0, 0],
      size: 28,
      smooth: 1,
      stand: false,
    };
  }

  const state = {
    screen: 'screenIdle',
    prevScreen: 'screenIdle',
    gizmo: 'move',
    hostOk: false,
    sel: null,
    bg: null,
    workDir: null,
    prevDir: null,
    solve: null,
    curFrame: 0,
    requestedFrame: 0,
    child: null,
    busy: false,
    resolving: false,
    retrack: null,
    method: 'auto',
    ptUse: 'auto',
    pickedPts: [],
    poly: null,
    drawBox: null,
    ign: [],
    ignMode: false,
    ignDirty: false,
    tracks: [newTargetSlot(0)],
    active: 0,
    layer: null,
    layers: [],
    lastSelKey: null,
    origMotion: {},
    cleanContent: {},
    contentCache: {},
    attachCache: null,
    livePending: false,
    shadowed: {},
    bgMap: {},
    imgCache: new Map(),
    zoom: 1,
    panX: 0,
    panY: 0,
    undo: [],
    redo: [],
    snapN: 0,
    drag: null,
    hoverGiz: null,
    hoverPreview: null,
    hoverTarget: null,
    thumbKey: null,
    thumbDir: null,
    solveCache: {},
    solveCacheKey: null,
    forceRetrack: false,
  };

  function layerKey(l) {
    return l ? `${l.track}:${l.clip}:${l.name || ''}` : '';
  }

  function applyLayoutClass() {
    const grid = $('placeGrid');
    if (!grid) return;
    grid.classList.toggle('wide', window.innerWidth >= 640);
  }

  function showScreen(id) {
    ['screenIdle', 'screenWork', 'screenPlace', 'screenGuide', 'screen2'].forEach((s) => {
      const el = $(s);
      if (el) {
        const active = s === id;
        el.classList.toggle('active', active);
        // The footage screen switches between flex and grid as the dock resizes.
        el.style.display = active ? (s === 'screenIdle' ? '' : 'flex') : 'none';
      }
    });
    if (id === 'screenPlace') renderSolveQuality(state.solve);
    if (id !== 'screenGuide') state.prevScreen = id;
    state.screen = id;
    $('modes').hidden = id === 'screenWork';
    $('modes').dataset.mode = id === 'screen2' ? '2d' : '3d';
    for (const name of ['mode2', 'mode3']) {
      const selected = (id === 'screen2') === (name === 'mode2');
      $(name).classList.toggle('active', selected);
      $(name).setAttribute('aria-pressed', String(selected));
    }
    applyLayoutClass();
  }

  // Bind mode tabs before the heavier panel boot sequence. If Premiere/CEP
  // reports a host or selection error during startup, the UI tabs must remain usable.
  document.addEventListener('click', (event) => {
    const button = event.target && event.target.closest ? event.target.closest('#mode2, #mode3') : null;
    if (!button) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    const prefs = window.otPreferences;
    if (button.id === 'mode2') {
      if (state.screen !== 'screen2') last3DScreen = state.screen;
      showScreen('screen2');
      if(tracker2Panel)tracker2Panel.restoreSelected();
      if (prefs) prefs.set('trackerMode', '2d');
      return;
    }
    if (state.screen === 'screen2' && tracker2Panel && tracker2Panel.busy()) return;
    showScreen(last3DScreen);
    if (last3DScreen === 'screenPlace') schedulePreviewDraw();
    if (prefs) prefs.set('trackerMode', '3d');
  }, true);

  function loadPreviewImage(frameIdx) {
    if (!state.prevDir || !fs || !path) return null;
    const cache = state.imgCache;
    if (cache.has(frameIdx)) {
      const cached = cache.get(frameIdx);
      cache.delete(frameIdx);
      cache.set(frameIdx, cached);
      return cached;
    }
    const p = path.join(state.prevDir, `p${String(frameIdx).padStart(5, '0')}.jpg`);
    if (!fs.existsSync(p)) return null;
    const img = new Image();
    img.onload = () => {
      if (state.imgCache === cache && state.requestedFrame === frameIdx && state.screen === 'screenPlace') {
        schedulePreviewDraw();
      }
    };
    img.src = 'file:///' + p.replace(/\\/g, '/');
    cache.set(frameIdx, img);
    if (cache.size > 32) cache.delete(cache.keys().next().value);
    return img;
  }

  let previewDrawPending = false;
  function schedulePreviewDraw() {
    if (previewDrawPending) return;
    previewDrawPending = true;
    requestAnimationFrame(() => {
      previewDrawPending = false;
      if (state.screen === 'screenPlace') drawCanvas();
    });
  }

  function requestPreviewFrame(frame) {
    if (!state.solve) return;
    state.requestedFrame = Math.max(0, Math.min(state.solve.frames - 1, frame));
    $('frameRange').value = state.requestedFrame;
    $('frameReadout').textContent = `${state.requestedFrame + 1} / ${state.solve.frames}`;
    schedulePreviewDraw();
    // Decode a small neighborhood around the playhead before it is requested.
    // Limit work to adjacent frames so long sequences do not flood the decoder.
    for (let offset = 1; offset <= 3; offset++) {
      if (state.requestedFrame + offset < state.solve.frames) loadPreviewImage(state.requestedFrame + offset);
      if (state.requestedFrame - offset >= 0) loadPreviewImage(state.requestedFrame - offset);
    }
  }

  let livePreviewQueued = false, livePreviewFrame = null, livePreviewPath = '';
  function drawLivePreview(frameNum, pts) {
    livePreviewFrame = { frameNum, pts };
    if (livePreviewQueued) return;
    livePreviewQueued = true;
    requestAnimationFrame(() => {
      livePreviewQueued = false;
      const next = livePreviewFrame;
      if (!next || state.screen !== 'screenWork') return;
      renderLivePreview(next.frameNum, next.pts);
    });
  }

  function renderLivePreview(frameNum, pts) {
    const cv = $('liveCv');
    const img = $('liveImg');
    const wait = $('liveWait');
    if (!cv) return;
    if (state.prevDir && fs && path) {
      const idx = Math.max(0, (frameNum || 1) - 1);
      const p = path.join(state.prevDir, `p${String(idx).padStart(5, '0')}.jpg`);
      if (p !== livePreviewPath && fs.existsSync(p) && img) {
        livePreviewPath = p;
        img.src = 'file:///' + p.replace(/\\/g, '/');
        img.hidden = false;
        if (wait) wait.hidden = true;
      }
    }
    const ctx = cv.getContext('2d');
    ctx.clearRect(0, 0, cv.width, cv.height);
    if (!pts || !pts.length) return;
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    const stride = Math.max(1, Math.ceil(pts.length / 900));
    for (let i = 0; i < pts.length; i += stride) {
      const x = pts[i][0] * cv.width;
      const y = pts[i][1] * cv.height;
      ctx.moveTo(x - 4, y);
      ctx.lineTo(x + 4, y);
      ctx.moveTo(x, y - 4);
      ctx.lineTo(x, y + 4);
    }
    ctx.stroke();
  }

  function activeSlot() {
    return state.tracks[state.active] || state.tracks[0];
  }

  function syncTargetToUI() {
    const slot = activeSlot();
    $('pxN').value = +slot.off[0].toFixed(2);
    $('pyN').value = +slot.off[1].toFixed(2);
    $('pzN').value = +slot.off[2].toFixed(2);
    $('rxN').value = Math.round(slot.rot[0]);
    $('ryN').value = Math.round(slot.rot[1]);
    $('spinN').value = Math.round(slot.rot[2]);
    $('size').value = slot.size;
    $('sizeN').value = Math.round(slot.size);
    $('smooth').value = slot.smooth;
    $('smoothv').textContent = slot.smooth === 0 ? 'Off' : String(slot.smooth);
    $('standOnFloor').checked = !!slot.stand;
  }

  function removeTargetSlot(idx) {
    if (state.tracks.length <= 1 || idx < 0 || idx >= state.tracks.length) return;
    const remapStack = (stack) =>
      stack.filter((it) => it.k !== 'sel' || it.slotIdx !== idx).map((it) =>
        it.k === 'sel' && it.slotIdx > idx ? { ...it, slotIdx: it.slotIdx - 1 } : it
      );
    state.undo = remapStack(state.undo);
    state.redo = remapStack(state.redo);
    state.tracks.splice(idx, 1);
    state.tracks.forEach((tr, i) => {
      tr.name = `Target ${i + 1}`;
    });
    if (state.active === idx) state.active = Math.min(idx, state.tracks.length - 1);
    else if (state.active > idx) state.active -= 1;
    state.poly = null;
    state.pickedPts = [];
    selectTargetSlot(state.active);
  }

  function renderTargetsBar() {
    const bar = $('targetsBar');
    if (!bar) return;
    bar.innerHTML = '';
    const canRemove = state.tracks.length > 1;
    state.tracks.forEach((tr, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ttab' + (idx === state.active ? ' active' : '') + (tr.attached ? ' attached' : '');
      const lbl = document.createElement('span');
      lbl.className = 'ttab-lbl';
      lbl.textContent = tr.name;
      btn.appendChild(lbl);
      if (canRemove) {
        const rm = document.createElement('span');
        rm.className = 'ttab-x';
        rm.setAttribute('role', 'button');
        rm.setAttribute('aria-label', `Remove ${tr.name}`);
        rm.title = `Remove ${tr.name}`;
        rm.textContent = '×';
        rm.onclick = (e) => {
          e.stopPropagation();
          removeTargetSlot(idx);
        };
        btn.appendChild(rm);
      }
      btn.onclick = () => selectTargetSlot(idx);
      bar.appendChild(btn);
    });
    if (state.tracks.length < 6) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'ttab ttab-add';
      addBtn.textContent = '+ Target';
      addBtn.title = 'Add target';
      addBtn.onclick = () => {
        state.tracks.push(newTargetSlot(state.tracks.length));
        selectTargetSlot(state.tracks.length - 1);
      };
      bar.appendChild(addBtn);
    }
  }

  function selectTargetSlot(idx) {
    if (idx < 0 || idx >= state.tracks.length) return;
    state.active = idx;
    const slot = activeSlot();
    state.layer = slot.layer || state.layer;
    syncTargetToUI();
    renderTargetsBar();
    renderLayerSelector();
    updateButtons();
    drawCanvas();
    if (triggerLive) scheduleLiveUpdate();
  }

  let liveTimer = 0;
  function scheduleLiveUpdate() {
    clearTimeout(liveTimer);
    const slot = activeSlot();
    if (!slot || !slot.attached || !slot.track || !state.layer) return;
    if (!$('liveUpd') || !$('liveUpd').checked) return;
    liveTimer = setTimeout(() => {
      if (state.drag) {
        scheduleLiveUpdate();
        return;
      }
      if (state.busy) {
        state.livePending = true;
        return;
      }
      const cur = activeSlot();
      if (cur && cur.attached && cur.track && state.layer && $('liveUpd')?.checked) {
        attachLayer({ fast: true });
      }
    }, 280);
  }

  function rebuildTrack(pushUndoSel = false, triggerLive = false) {
    const slot = activeSlot();
    if (!slot.target || !state.solve || !OtAttach) {
      slot.rawTrack = null;
      slot.track = null;
      updateButtons();
      drawCanvas();
      return;
    }
    if (pushUndoSel) {
      state.undo.push({ k: 'sel', slotIdx: state.active, selState: slot.selState ? { ...slot.selState } : null });
      if (state.undo.length > 60) state.undo.shift();
      state.redo = [];
    }
    const aspect =
      slot.layer && slot.layer.nw > 0 && slot.layer.nh > 0
        ? slot.layer.nh / slot.layer.nw
        : state.solve.height / state.solve.width;
    slot.rawTrack = OtAttach.buildTrack(slot.target, state.solve, {
      dx: slot.off[0],
      dy: slot.off[1],
      dz: slot.off[2],
      rx: slot.rot[0],
      ry: slot.rot[1],
      spin: slot.rot[2],
      size: slot.size,
      smooth: 0,
      stand: slot.stand,
      aspect,
    });
    slot.track = slot.smooth > 0 ? OtAttach.smooth(slot.rawTrack, slot.smooth) : slot.rawTrack;

    const txt = $('stSurfaceTxt');
    if (txt) {
      if (slot.target.kind === 'plane') {
        if (slot.target.depthChecked) {
          txt.textContent = `3D Plane (${slot.target.inliers || 0} pts · depth verified)`;
        } else if (slot.target.weak) {
          txt.textContent = `3D Plane (${slot.target.inliers || 0} pts · checking depth)`;
        } else {
          txt.textContent = `3D Plane (${slot.target.inliers || 0} pts)`;
        }
      } else if (slot.target.depthMeasured) {
        txt.textContent = 'Placed (depth measured)';
      } else {
        txt.textContent = 'Depth target placed';
      }
    }
    updateButtons();
    drawCanvas();
    if (triggerLive) scheduleLiveUpdate();
  }

  function applySelState(selState, pushUndo = true) {
    const slot = activeSlot();
    slot.selState = selState;
    if (!selState || !state.solve || !OtAttach) {
      slot.target = null;
      slot.rawTrack = null;
      slot.track = null;
      if ($('stSurfaceTxt')) $('stSurfaceTxt').textContent = 'Click anywhere on shot to place target';
      updateButtons();
      drawCanvas();
      return;
    }

    let tgt = null;
    if (selState.method === 'poly' && selState.poly) {
      tgt = OtAttach.pickFromPolygon(state.solve, selState.poly, selState.refFrame);
    } else if (selState.method === 'points' && selState.pointIds) {
      tgt = OtAttach.pickFromPoints(state.solve, selState.pointIds, selState.refFrame, {
        method: selState.ptUse || 'auto',
      });
    } else if (selState.z != null) {
      tgt = OtAttach.targetAtDepth(
        state.solve,
        selState.click[0],
        selState.click[1],
        selState.refFrame,
        selState.z,
        {
          kind: 'point',
          method: 'auto',
          depthMeasured: selState.z,
          prevTarget: selState.baseTarget || null,
        }
      );
    } else if (selState.click) {
      tgt = OtAttach.pickTarget(state.solve, selState.click[0], selState.click[1], selState.refFrame, {
        method: selState.method,
        ptUse: state.ptUse,
      });
      if (tgt) selState.baseTarget = tgt;
    }

    if (!tgt && selState.method === 'poly') {
      slot.selState = null;
      slot.target = null;
      slot.rawTrack = null;
      slot.track = null;
      window.otMediaErrors.show('No trackable points inside the outline. Try a larger area with more detail.');
      updateButtons();
      drawCanvas();
      return;
    }

    slot.target = tgt;
    rebuildTrack(pushUndo, true);
    if (
      selState.method === 'auto' &&
      tgt &&
      (tgt.kind !== 'plane' || tgt.weak) &&
      !selState.z &&
      !selState.zTried
    ) {
      measureDepthAtClick(selState);
    }
  }

  function measureDepthAtClick(selState) {
    if (!cp || !path || !fs) return;
    const solvePath = path.join(state.workDir, 'solve.json');
    if (!fs.existsSync(solvePath)) return;
    selState.zTried = true;

    const args = [
      path.join(extRoot(), 'engine', 'cli.js'),
      'depth',
      '--solve', solvePath,
      '--frame', String(selState.refFrame),
      '--x', String(selState.click[0]),
      '--y', String(selState.click[1]),
    ];
    if (state.bg && state.bg.mediaPath) args.push('--input', state.bg.mediaPath);

    if ($('stSurfaceTxt')) $('stSurfaceTxt').textContent = 'Measuring local depth…';
    let out = '';
    const ch = cp.spawn(resolveNodeBin(), args, {
      windowsHide: true,
      cwd: path.join(extRoot(), 'engine'),
    });
    ch.stdout.on('data', (d) => { out += d; });
    ch.on('close', () => {
      try {
        const res = JSON.parse(out.trim().split('\n').pop());
        if (res && res.ok && res.z > 0) {
          selState.z = res.z;
          log(`Depth at spot: ${res.z.toFixed(2)} (${res.n} samples)`);
          if (activeSlot().selState === selState) {
            applySelState(selState, false);
          }
        }
      } catch (_) {}
    });
  }

  function canvasToSolveCoords(ev) {
    const canvas = $('view');
    const r = canvas.getBoundingClientRect();
    const cx = ((ev.clientX - r.left) / Math.max(1, r.width)) * canvas.width;
    const cy = ((ev.clientY - r.top) / Math.max(1, r.height)) * canvas.height;
    const ix = (cx - state.panX) / state.zoom;
    const iy = (cy - state.panY) / state.zoom;
    const sx = state.solve ? state.solve.width / canvas.width : 1;
    const sy = state.solve ? state.solve.height / canvas.height : 1;
    return [ix * sx, iy * sy];
  }

  function solveToCanvasCoords(u, v) {
    const canvas = $('view');
    if (!state.solve || !canvas) return [0, 0];
    const cx = (u / state.solve.width) * canvas.width;
    const cy = (v / state.solve.height) * canvas.height;
    return [cx * state.zoom + state.panX, cy * state.zoom + state.panY];
  }

  function ringPoints2D(origin, uVec, vVec, radius, cam) {
    if (!OtAttach || !cam || !state.solve) return [];
    const pts = [];
    const steps = 28;
    for (let i = 0; i <= steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const ca = Math.cos(a) * radius;
      const sa = Math.sin(a) * radius;
      const wp = [
        origin[0] + uVec[0] * ca + vVec[0] * sa,
        origin[1] + uVec[1] * ca + vVec[1] * sa,
        origin[2] + uVec[2] * ca + vVec[2] * sa,
      ];
      const pr = OtAttach.projectCam(cam, wp, state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
      if (pr) pts.push(solveToCanvasCoords(pr.u, pr.v));
    }
    return pts;
  }

  function gizmoRadiusWorld(fr) {
    const z = (fr && fr.z) || 10;
    const f = (state.solve && state.solve.f) || 600;
    return Math.max(0.25, (z * 52) / Math.max(100, f));
  }

  const ROTATE_CURSOR =
    'url("data:image/svg+xml;utf8,' +
    encodeURIComponent(
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">' +
      '<path d="M20 11A8 8 0 1 0 17.6 16.9" stroke="#07080c" stroke-width="3.6" stroke-linecap="round"/>' +
      '<path d="M20 11A8 8 0 1 0 17.6 16.9" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>' +
      '<polygon points="21,6 22,12 16,11" fill="#38bdf8" stroke="#07080c" stroke-width="1"/>' +
      '</svg>'
    ) +
    '") 12 12, grab';

  const axisCursorCache = new Map();
  function makeAxisCursor(axis, dx, dy) {
    const deg = Math.round(((Math.atan2(dy, dx) * 180) / Math.PI) / 5) * 5;
    const key = `${axis}:${deg}`;
    if (axisCursorCache.has(key)) return axisCursorCache.get(key);
    const color = axis === 'x' ? '#f87171' : axis === 'y' ? '#4ade80' : '#60a5fa';
    const cur =
      'url("data:image/svg+xml;utf8,' +
      encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none">' +
        `<g transform="rotate(${deg} 12 12)">` +
        '<path d="M5 12H19M7 9L4 12L7 15M17 9L20 12L17 15" stroke="#07080c" stroke-width="3.6" stroke-linecap="round" stroke-linejoin="round"/>' +
        `<path d="M5 12H19M7 9L4 12L7 15M17 9L20 12L17 15" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` +
        '</g></svg>'
      ) +
      '") 12 12, grab';
    axisCursorCache.set(key, cur);
    return cur;
  }

  function distToSeg2D(px, py, ax, ay, bx, by) {
    const vx = bx - ax, vy = by - ay;
    const l2 = vx * vx + vy * vy;
    if (l2 < 1e-6) return Math.hypot(px - ax, py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2));
    return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
  }

  function angleResizeCursor(dx, dy) {
    const a = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 180;
    if (a < 22.5 || a >= 157.5) return 'ew-resize';
    if (a < 67.5) return 'nwse-resize';
    if (a < 112.5) return 'ns-resize';
    return 'nesw-resize';
  }

  function pointInQuad2D(px, py, quad) {
    let inside = false;
    for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
      const xi = quad[i][0], yi = quad[i][1];
      const xj = quad[j][0], yj = quad[j][1];
      if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function updateCanvasCursor(canvas) {
    if (!canvas) return;
    const active = state.drag || state.hoverGiz;
    if (state.drag && state.drag.mode === 'pan') {
      canvas.style.cursor = 'grabbing';
      return;
    }
    if (active) {
      if (active.mode === 'rotRing') {
        canvas.style.cursor = state.drag ? 'grabbing' : ROTATE_CURSOR;
        return;
      }
      if (active.mode === 'corner') {
        const dx = (active.cornerPt && active.cPt) ? active.cornerPt[0] - active.cPt[0] : 1;
        const dy = (active.cornerPt && active.cPt) ? active.cornerPt[1] - active.cPt[1] : 1;
        canvas.style.cursor = angleResizeCursor(dx, dy);
        return;
      }
      if (active.mode === 'axis' && active.dir2d) {
        canvas.style.cursor = state.drag ? 'grabbing' : makeAxisCursor(active.axis || 'x', active.dir2d[0], active.dir2d[1]);
        return;
      }
      if (active.mode === 'move' || active.mode === 'freePlane') {
        canvas.style.cursor = state.drag ? 'grabbing' : 'move';
        return;
      }
    }
    canvas.style.cursor = state.ignMode || state.method === 'poly' || !activeSlot().track ? 'crosshair' : 'default';
  }

  function surfaceHintDefault() {
    const slot = activeSlot();
    if (!slot.target) return 'Click anywhere on shot to place target';
    if (slot.target.kind === 'plane') {
      if (slot.target.depthChecked) return `3D Plane (${slot.target.inliers || 0} pts · depth verified)`;
      return `3D Plane (${slot.target.inliers || 0} pts)`;
    }
    return slot.target.depthMeasured ? 'Placed (depth measured)' : 'Depth target placed';
  }

  function hitTestGizmo(clientX, clientY) {
    const slot = activeSlot();
    if (!slot.track || !state.solve || !OtAttach) return null;
    const fr = OtAttach.sample(slot.track, state.curFrame);
    if (!fr || fr.cx == null) return null;
    const canvas = $('view');
    const r = canvas.getBoundingClientRect();
    const pxScale = canvas.width / Math.max(1, r.width);
    const mx = ((clientX - r.left) / Math.max(1, r.width)) * canvas.width;
    const my = ((clientY - r.top) / Math.max(1, r.height)) * canvas.height;
    const cPt = solveToCanvasCoords(fr.cx, fr.cy);
    const cam = state.solve.cams[state.curFrame];

    // Corner scale handles (always active & high priority)
    let cornerQuad = null;
    if (fr.corners && fr.corners.every(Boolean)) {
      cornerQuad = fr.corners.map((c) => solveToCanvasCoords(c[0], c[1]));
      for (let ci = 0; ci < 4; ci++) {
        const kPt = cornerQuad[ci];
        if (Math.hypot(mx - kPt[0], my - kPt[1]) < 15 * pxScale) {
          return { mode: 'corner', idx: ci, cPt, cornerPt: kPt };
        }
      }
    }

    const gR = gizmoRadiusWorld(fr);

    if (state.gizmo === 'rot' && cam) {
      const b = slot.track.basis;
      const rings = [
        { rotIdx: 0, vecA: b.v, vecB: b.n, label: 'Tilt X' },
        { rotIdx: 1, vecA: b.u, vecB: b.n, label: 'Tilt Y' },
        { rotIdx: 2, vecA: b.u, vecB: b.v, label: 'Spin Z' },
      ];
      let bestRing = null;
      let bestD = 10 * pxScale;
      for (const rg of rings) {
        const poly = ringPoints2D(slot.track.worldOrigin, rg.vecA, rg.vecB, gR, cam);
        for (let i = 0; i < poly.length; i++) {
          const p0 = poly[i];
          const p1 = poly[(i + 1) % poly.length];
          const d = distToSeg2D(mx, my, p0[0], p0[1], p1[0], p1[1]);
          if (d < bestD) {
            bestD = d;
            bestRing = { mode: 'rotRing', rotIdx: rg.rotIdx, label: rg.label, cPt, tan2d: [p1[0] - p0[0], p1[1] - p0[1]] };
          }
        }
      }
      if (bestRing) return bestRing;
    } else if (state.gizmo === 'move' && cam) {
      const mb = slot.track.moveBasis || slot.track.basis;
      const distCen = Math.hypot(mx - cPt[0], my - cPt[1]);
      if (distCen < 12 * pxScale) {
        return { mode: 'move', cPt };
      }
      const axisLen = gR * 1.15;
      const axes = [
        { axis: 'x', vec: mb.u },
        { axis: 'y', vec: mb.v },
        { axis: 'z', vec: mb.n },
      ];
      let bestAxis = null;
      let bestD = 12 * pxScale;
      for (const a of axes) {
        const tipW = [
          slot.track.worldOrigin[0] + a.vec[0] * axisLen,
          slot.track.worldOrigin[1] + a.vec[1] * axisLen,
          slot.track.worldOrigin[2] + a.vec[2] * axisLen,
        ];
        const pr = OtAttach.projectCam(cam, tipW, state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
        if (!pr) continue;
        const tPt = solveToCanvasCoords(pr.u, pr.v);
        const dir2d = [tPt[0] - cPt[0], tPt[1] - cPt[1]];
        const dirLen = Math.hypot(dir2d[0], dir2d[1]);
        const dTip = Math.hypot(mx - tPt[0], my - tPt[1]);
        const dSeg = distToSeg2D(mx, my, cPt[0], cPt[1], tPt[0], tPt[1]);
        const d = Math.min(dTip * 0.75, dSeg);
        if (d < bestD) {
          bestD = d;
          bestAxis = {
            mode: 'axis',
            axis: a.axis,
            dir2d,
            worldPerPx: axisLen / Math.max(8, dirLen),
          };
        }
      }
      if (bestAxis) return bestAxis;
    }

    if (Math.hypot(mx - cPt[0], my - cPt[1]) < 18 * pxScale) {
      return { mode: state.gizmo === 'free' ? 'freePlane' : 'move', cPt };
    }
    if (cornerQuad && (state.gizmo === 'free' || state.gizmo === 'move') && pointInQuad2D(mx, my, cornerQuad)) {
      return { mode: state.gizmo === 'free' ? 'freePlane' : 'move', cPt };
    }
    return null;
  }

  function drawCanvas() {
    // Restoring gizmo and surface preferences can request a redraw before a solve.
    if (!state.solve || state.screen !== 'screenPlace') return;
    const canvas = $('view');
    if (!canvas) return;
    let renderFrame = state.requestedFrame;
    let img = loadPreviewImage(renderFrame);
    if (!img || !img.complete || !img.naturalWidth) {
      // During rapid scrubbing, render the closest decoded neighbor instead of
      // clearing the canvas or waiting on every intermediate JPEG decode.
      img = null;
      for (let delta = 1; delta <= 3 && !img; delta++) {
        for (const candidate of [state.requestedFrame - delta, state.requestedFrame + delta]) {
          if (candidate < 0 || candidate >= state.solve.frames) continue;
          const ready = loadPreviewImage(candidate);
          if (ready && ready.complete && ready.naturalWidth) { img = ready; renderFrame = candidate; break; }
        }
      }
      if (!img) return;
    }
    // Keep the last rendered frame and its overlays visible until the new frame decodes.
    state.curFrame = renderFrame;
    const ctx = canvas.getContext('2d');
    const W = canvas.width;
    const H = canvas.height;
    ctx.clearRect(0, 0, W, H);
    ctx.fillStyle = '#050609';
    ctx.fillRect(0, 0, W, H);

    ctx.save();
    ctx.translate(state.panX, state.panY);
    ctx.scale(state.zoom, state.zoom);

    ctx.drawImage(img, 0, 0, W, H);

    if (state.solve && OtAttach) {
      const sx = W / state.solve.width;
      const sy = H / state.solve.height;
      const cam = state.solve.cams[state.curFrame];

      // 3D points overlay (filter active span on current frame)
      if ($('showPts') && $('showPts').checked && cam && state.solve.points) {
        for (let i = 0; i < state.solve.points.length; i++) {
          const pt = state.solve.points[i];
          if (pt.a != null && pt.b != null && (state.curFrame < pt.a || state.curFrame > pt.b)) continue;
          const p3 = pt.p || pt.X;
          if (!p3) continue;
          const pr = OtAttach.projectCam(cam, p3, state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
          if (!pr) continue;
          const x = pr.u * sx, y = pr.v * sy;
          const selected = state.pickedPts.includes(pt.id);
          ctx.strokeStyle = selected ? '#38bdf8' : 'rgba(52, 211, 153, 0.85)';
          ctx.lineWidth = (selected ? 2 : 1.2) / state.zoom;
          const s = (selected ? 5 : 3) / state.zoom;
          ctx.beginPath();
          ctx.moveTo(x - s, y); ctx.lineTo(x + s, y);
          ctx.moveTo(x, y - s); ctx.lineTo(x, y + s);
          ctx.stroke();
        }
      }

      // Hover support dots
      if (state.method === 'auto' && !state.drag && !state.ignMode && state.hoverTarget && state.hoverTarget.ptsUsed) {
        ctx.fillStyle = '#38bdf8';
        state.hoverTarget.ptsUsed.forEach((sp) => {
          ctx.beginPath();
          ctx.arc(sp.u * sx, sp.v * sy, 3.2 / state.zoom, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // Ignore polygons
      state.ign.forEach((ig) => {
        if (!ig.poly || ig.poly.length < 2) return;
        if (ig.scope === 'frame' && ig.frame !== state.curFrame) return;
        ctx.fillStyle = 'rgba(251, 113, 133, 0.24)';
        ctx.strokeStyle = '#fb7185';
        ctx.lineWidth = 1.6 / state.zoom;
        ctx.beginPath();
        ig.poly.forEach(([px, py], i) => {
          if (i === 0) ctx.moveTo(px * sx, py * sy);
          else ctx.lineTo(px * sx, py * sy);
        });
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      });

      // Active lasso surface / ignore-area drawing
      if (state.poly && state.poly.length > 0) {
        ctx.strokeStyle = state.ignMode ? '#fb7185' : '#fbbf24';
        ctx.fillStyle = state.ignMode ? 'rgba(251, 113, 133, 0.16)' : 'rgba(251, 191, 36, 0.14)';
        ctx.lineWidth = 1.8 / state.zoom;
        ctx.beginPath();
        state.poly.forEach(([px, py], i) => {
          if (i === 0) ctx.moveTo(px * sx, py * sy);
          else ctx.lineTo(px * sx, py * sy);
        });
        if (state.poly.length >= 3) ctx.closePath();
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = state.ignMode ? '#fb7185' : '#fbbf24';
        state.poly.forEach(([px, py]) => {
          ctx.beginPath();
          ctx.arc(px * sx, py * sy, 3.5 / state.zoom, 0, Math.PI * 2);
          ctx.fill();
        });
      }

      // Live hover surface preview in Auto mode
      if (state.method === 'auto' && !state.drag && !state.ignMode && state.hoverPreview) {
        const hp = state.hoverPreview;
        if (hp.corners && hp.corners.every(Boolean)) {
          ctx.save();
          ctx.setLineDash([4 / state.zoom, 3 / state.zoom]);
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.78)';
          ctx.fillStyle = 'rgba(56, 189, 248, 0.08)';
          ctx.lineWidth = 1.4 / state.zoom;
          ctx.beginPath();
          ctx.moveTo(hp.corners[0][0] * sx, hp.corners[0][1] * sy);
          ctx.lineTo(hp.corners[1][0] * sx, hp.corners[1][1] * sy);
          ctx.lineTo(hp.corners[2][0] * sx, hp.corners[2][1] * sy);
          ctx.lineTo(hp.corners[3][0] * sx, hp.corners[3][1] * sy);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
          ctx.restore();
        }
      }

      if (state.drawBox) {
        const [x0, y0, x1, y1] = state.drawBox;
        ctx.strokeStyle = '#fbbf24';
        ctx.fillStyle = 'rgba(251, 191, 36, 0.12)';
        ctx.lineWidth = 1.6 / state.zoom;
        ctx.fillRect(x0 * sx, y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy);
        ctx.strokeRect(x0 * sx, y0 * sy, (x1 - x0) * sx, (y1 - y0) * sy);
      }

      // Placed target boxes & 3D gizmos
      state.tracks.forEach((tr, tIdx) => {
        if (!tr.track) return;
        const fr = OtAttach.sample(tr.track, state.curFrame);
        if (!fr || !fr.corners) return;
        const isAct = tIdx === state.active;
        const pts = fr.corners.map((c) => (c ? [c[0] * sx, c[1] * sy] : null));
        if (pts.every(Boolean)) {
          ctx.strokeStyle = isAct ? '#38bdf8' : 'rgba(148, 163, 184, 0.52)';
          ctx.fillStyle = isAct ? 'rgba(56, 189, 248, 0.14)' : 'rgba(148, 163, 184, 0.07)';
          ctx.lineWidth = (isAct ? 2.1 : 1.2) / state.zoom;
          ctx.beginPath();
          ctx.moveTo(pts[0][0], pts[0][1]);
          ctx.lineTo(pts[1][0], pts[1][1]);
          ctx.lineTo(pts[2][0], pts[2][1]);
          ctx.lineTo(pts[3][0], pts[3][1]);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();

          if (isAct) {
            const hov = state.drag || state.hoverGiz;
            pts.forEach(([kx, ky], cIdx) => {
              const isHovCorner = hov && hov.mode === 'corner' && hov.idx === cIdx;
              const hs = (isHovCorner ? 10 : 7) / state.zoom;
              ctx.fillStyle = isHovCorner ? '#fde047' : '#ffffff';
              ctx.strokeStyle = isHovCorner ? '#07080c' : '#38bdf8';
              ctx.lineWidth = (isHovCorner ? 2.2 : 1.8) / state.zoom;
              ctx.fillRect(kx - hs * 0.5, ky - hs * 0.5, hs, hs);
              ctx.strokeRect(kx - hs * 0.5, ky - hs * 0.5, hs, hs);
            });
          }
        }

        if (isAct && cam && fr.cx != null) {
          const cx = fr.cx * sx, cy = fr.cy * sy;
          const gR = gizmoRadiusWorld(fr);
          const hov = state.drag || state.hoverGiz;

          if (state.gizmo === 'rot') {
            const b = tr.track.basis;
            const ringSpecs = [
              { a: b.v, b: b.n, color: '#f87171', idx: 0 },
              { a: b.u, b: b.n, color: '#4ade80', idx: 1 },
              { a: b.u, b: b.v, color: '#60a5fa', idx: 2 },
            ];
            ringSpecs.forEach((rs) => {
              const isHov = hov && hov.mode === 'rotRing' && hov.rotIdx === rs.idx;
              ctx.strokeStyle = isHov ? '#fde047' : rs.color;
              ctx.lineWidth = (isHov ? 3.4 : 2.0) / state.zoom;
              ctx.beginPath();
              let lx = null, ly = null;
              for (let s = 0; s <= 28; s++) {
                const ang = (s / 28) * Math.PI * 2;
                const ca = Math.cos(ang) * gR;
                const sa = Math.sin(ang) * gR;
                const wp = [
                  tr.track.worldOrigin[0] + rs.a[0] * ca + rs.b[0] * sa,
                  tr.track.worldOrigin[1] + rs.a[1] * ca + rs.b[1] * sa,
                  tr.track.worldOrigin[2] + rs.a[2] * ca + rs.b[2] * sa,
                ];
                const pr = OtAttach.projectCam(cam, wp, state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
                if (!pr) continue;
                const px = pr.u * sx, py = pr.v * sy;
                if (s === 0) ctx.moveTo(px, py);
                else ctx.lineTo(px, py);
                if (s === 4) { lx = px; ly = py; }
              }
              ctx.stroke();
              if (lx != null) {
                ctx.fillStyle = isHov ? '#fde047' : rs.color;
                ctx.beginPath();
                ctx.arc(lx, ly, (isHov ? 5 : 4) / state.zoom, 0, Math.PI * 2);
                ctx.fill();
              }
            });
          } else if (state.gizmo === 'move') {
            const mb = tr.track.moveBasis || tr.track.basis;
            const len = gR * 1.15;
            [
              { vec: mb.u, color: '#f87171', label: 'X', ax: 'x' },
              { vec: mb.v, color: '#4ade80', label: 'Y', ax: 'y' },
              { vec: mb.n, color: '#60a5fa', label: 'Z', ax: 'z' },
            ].forEach((a) => {
              const tipW = [
                tr.track.worldOrigin[0] + a.vec[0] * len,
                tr.track.worldOrigin[1] + a.vec[1] * len,
                tr.track.worldOrigin[2] + a.vec[2] * len,
              ];
              const pr = OtAttach.projectCam(cam, tipW, state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
              if (!pr) return;
              const tx = pr.u * sx, ty = pr.v * sy;
              const isHov = hov && hov.mode === 'axis' && hov.axis === a.ax;
              const col = isHov ? '#fde047' : a.color;
              ctx.strokeStyle = col;
              ctx.fillStyle = col;
              ctx.lineWidth = (isHov ? 4.2 : 2.6) / state.zoom;
              ctx.beginPath();
              ctx.moveTo(cx, cy);
              ctx.lineTo(tx, ty);
              ctx.stroke();

              const ang = Math.atan2(ty - cy, tx - cx);
              const ah = (isHov ? 10.5 : 8.5) / state.zoom;
              const tipX = tx + Math.cos(ang) * (ah * 0.35);
              const tipY = ty + Math.sin(ang) * (ah * 0.35);
              ctx.beginPath();
              ctx.moveTo(tipX, tipY);
              ctx.lineTo(tipX - ah * Math.cos(ang - 0.48), tipY - ah * Math.sin(ang - 0.48));
              ctx.lineTo(tipX - ah * Math.cos(ang + 0.48), tipY - ah * Math.sin(ang + 0.48));
              ctx.closePath();
              ctx.fill();

              const lx = tipX + Math.cos(ang) * (10 / state.zoom);
              const ly = tipY + Math.sin(ang) * (10 / state.zoom);
              ctx.font = `bold ${Math.max(10, Math.round(11 / state.zoom))}px sans-serif`;
              ctx.textAlign = 'center';
              ctx.textBaseline = 'middle';
              ctx.strokeStyle = 'rgba(7, 8, 12, 0.85)';
              ctx.lineWidth = 3 / state.zoom;
              ctx.strokeText(a.label, lx, ly);
              ctx.fillText(a.label, lx, ly);
            });
          }

          const isHovCen = hov && (hov.mode === 'move' || hov.mode === 'freePlane');
          ctx.fillStyle = isHovCen ? '#fde047' : '#ffffff';
          ctx.strokeStyle = '#07080c';
          ctx.lineWidth = 1.5 / state.zoom;
          ctx.beginPath();
          ctx.arc(cx, cy, (isHovCen ? 6 : 4.5) / state.zoom, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      });
    }

    ctx.restore();
    if ($('zoomPill')) $('zoomPill').textContent = `${Math.round(state.zoom * 100)}%`;
  }

  function updateButtons() {
    const slot = activeSlot();
    if ($('btnTrack')) $('btnTrack').disabled = !state.sel || state.busy;
    if ($('btnAttach')) $('btnAttach').disabled = !slot.track || !state.layer || state.busy;
    if ($('btnUndo')) $('btnUndo').disabled = state.busy || (!state.poly && state.undo.length === 0);
    if ($('btnRedo')) $('btnRedo').disabled = state.busy || state.redo.length === 0;
    if ($('btnResolve')) $('btnResolve').disabled = state.busy || !state.ignDirty || !state.solve;
    if ($('ignCount')) $('ignCount').textContent = String(state.ign.length);
  }

  function renderLayerSelector() {
    const sel = $('layerSel');
    if (!sel) return;
    const curKey = layerKey(state.layer);
    sel.innerHTML = '';
    const defOpt = document.createElement('option');
    defOpt.value = '';
    defOpt.textContent = state.layers.length ? 'Select overlay layer…' : 'No overlapping layers found';
    sel.appendChild(defOpt);

    state.layers.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = layerKey(l);
      opt.textContent = `V${l.track + 1} · ${l.name}`;
      sel.appendChild(opt);
    });
    if (curKey) sel.value = curKey;
  }

  async function refreshLayers() {
    if (!state.bg) return;
    try {
      const res = await evalHost(`OT_listLayers(${state.bg.track}, ${state.bg.clip})`, 8000);
      if (res && res.ok) {
        const nextLayers = (res.layers || []).sort((a, b) => b.track - a.track || a.startSec - b.startSec);
        const prevSig = state.layers.map((l) => `${layerKey(l)}:${l.track}:${l.clip}`).join('|');
        const nextSig = nextLayers.map((l) => `${layerKey(l)}:${l.track}:${l.clip}`).join('|');
        const prevCurKey = layerKey(state.layer);
        state.layers = nextLayers;

        let autoChosen = false;
        if (state.layer) {
          const matched = nextLayers.find((l) => layerKey(l) === prevCurKey);
          if (matched) {
            if (state.layer.nw) matched.nw = state.layer.nw;
            if (state.layer.nh) matched.nh = state.layer.nh;
            if (state.layer.info) matched.info = state.layer.info;
            state.layer = matched;
            activeSlot().layer = matched;
          } else {
            state.layer = null;
            activeSlot().layer = null;
          }
        }
        if (!state.layer) {
          const above = nextLayers.filter((l) => l.above);
          if (above.length) {
            await chooseLayer(above[0]);
            autoChosen = true;
          }
        }
        if (!autoChosen && (prevSig !== nextSig || prevCurKey !== layerKey(state.layer))) {
          renderLayerSelector();
          updateButtons();
        }
      }
    } catch (e) {
      log(`layers: ${e.message}`);
    }
  }

  const mediaDimCache = new Map();
  function loadMediaImageSize(mediaPath) {
    if (!mediaPath || !fs || !fs.existsSync(mediaPath)) return Promise.resolve(null);
    if (!/\.(png|jpe?g|gif|bmp|webp)$/i.test(mediaPath)) return Promise.resolve(null);
    if (mediaDimCache.has(mediaPath)) return Promise.resolve(mediaDimCache.get(mediaPath));
    return new Promise((resolve) => {
      const im = new Image();
      im.onload = () => {
        const dims = im.naturalWidth > 4 && im.naturalHeight > 4 ? [im.naturalWidth, im.naturalHeight] : null;
        if (dims) mediaDimCache.set(mediaPath, dims);
        resolve(dims);
      };
      im.onerror = () => resolve(null);
      im.src = 'file://' + encodeURI(mediaPath.replace(/\\/g, '/'));
    });
  }

  async function chooseLayer(layer) {
    const prevKey = layerKey(state.layer);
    const nextKey = layerKey(layer);
    if (nextKey !== prevKey) state.attachCache = null;
    state.layer = layer || null;
    activeSlot().layer = state.layer;
    if (!layer) {
      renderLayerSelector();
      updateButtons();
      return;
    }
    if (nextKey !== prevKey) activeSlot().kindAuto = true;
    try {
      const info = await evalHost(`OT_getLayerInfo(${layer.track}, ${layer.clip})`, 8000);
      if (info && info.ok) {
        if (!(info.nw > 4 && info.nh > 4) && info.mediaPath) {
          const dims = await loadMediaImageSize(info.mediaPath);
          if (dims) { info.nw = dims[0]; info.nh = dims[1]; }
        }
        layer.nw = info.nw;
        layer.nh = info.nh;
        layer.info = info;
        if (activeSlot().kindAuto !== false) {
          const detectedKind = info.kind === 'text' ? 'text' : 'graphic';
          const detectedMode = info.kind === 'text' ? 'stick' : 'plane';
          document.querySelectorAll('#kindSeg .seg').forEach((b) => {
            b.classList.toggle('active', b.dataset.k === detectedKind);
          });
          document.querySelectorAll('#modeSeg .seg').forEach((b) => {
            b.classList.toggle('active', b.dataset.mode === detectedMode);
          });
        }
        if (activeSlot().target) rebuildTrack(false, false);
      }
    } catch (e) {
      log(`layer info: ${e.message}`);
    }
    renderLayerSelector();
    updateButtons();
  }

  function cancelAnalysis() {
    const child = state.child;
    const wasResolving = !!state.resolving;
    const wasRetrack = !!state.retrack;
    state.child = null;
    state.busy = false;
    state.resolving = false;
    state.retrack = null;
    if (child) {
      try { child.kill('SIGTERM'); } catch (_) {}
      if (process.platform === 'win32' && child.pid) {
        try { cp.execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {}); } catch (_) {}
      }
    }
    log('3D camera tracking cancelled.');
    if ((wasResolving || wasRetrack) && state.solve) {
      showScreen('screenPlace');
      drawCanvas();
    } else {
      showScreen('screenIdle');
    }
    updateButtons();
  }

  function monitorAnalysis(child) {
    const start=Date.now();
    let updated = start, stage = 'Starting analysis';
    const tick = () => {
      if (state.child !== child) { clearInterval(timer); return; }
      $('wTime').textContent = Math.floor((Date.now()-start)/1000) + 's';
      const delay = Math.floor((Date.now()-updated)/1000);
      $('wEta').textContent = delay >= 30 ? 'No progress update for ' + delay + 's' : stage;
    };
    const timer = setInterval(tick, 1000);
    child.once('close', () => clearInterval(timer));
    tick();
    return msg => {
      if (state.child !== child) return;
      updated = Date.now();
      if (msg.stage === 'solve' || msg.stage === 'lens') {
        stage = msg.stage === 'lens' ? 'Lens correction' : 'Camera solve';
        $('wTitle').textContent = 'Solving 3D camera';
        $('wFrames').textContent = msg.msg || 'Reconstructing camera motion';
      } else if (msg.stage === 'done') {
        stage = 'Finishing';
        $('wFrames').textContent = 'Loading camera solution';
      } else if (msg.stage === 'track') {
        stage = 'Feature tracking';
        if (msg.frame > 2 && msg.frames > msg.frame) {
          const remaining = (updated-start) * (msg.frames-msg.frame) / (1000*msg.frame);
          stage = '~' + Math.ceil(remaining) + 's of frames left';
        }
        if (msg.frames) $('wFrames').textContent = msg.frame ? 'Frame '+msg.frame+' / '+msg.frames : msg.frames+' frames';
      }
      if (msg.pct != null) {
        setAnalysisProgress(Math.max(2,msg.pct));
        $('wPct').textContent = msg.pct+'%';
      }
      tick();
    };
  }

  function analysisStartFailed(error) {
    state.busy = false;
    state.child = null;
    state.retrack = null;
    showScreen('screenIdle');
    updateButtons();
    log('Could not start 3D analysis: ' + error.message);
    window.otMediaErrors.show('Could not start the 3D engine. Check the installation and available disk space, then retry.');
  }

  function runAnalyze() {
    return startAnalysis().catch(analysisStartFailed);
  }

  async function startAnalysis() {
    if (!state.sel || state.busy) return;
    if($('solver3').value==='colmap'&&!fs.existsSync(path.join(process.env.APPDATA,'openTracker','engines-v1','Scripts','python.exe'))){
      window.otMediaErrors.show('Run scripts/setup-engines.ps1 to install COLMAP first.');
      return;
    }
    const clip = state.sel;
    const issue = window.otMediaErrors.sourceIssue(clip);
    if (issue) {
      window.otMediaErrors.show(issue);
      return;
    }

    const quality = parseInt($('quality').value, 10) || 960;
    const solverName = $('solver3').value || 'builtin';
    const lens = solverName !== 'colmap' && $('lensSearch').checked;
    const srcStart = clip.srcInSec != null ? clip.srcInSec : (clip.inSec || 0);
    const cacheKey = `${clip.mediaPath}|${srcStart.toFixed(4)}|${(clip.durSec || 0).toFixed(4)}|${(clip.fps || 30).toFixed(3)}|${quality}|${lens ? 1 : 0}|${solverName}`;
    const forceRetrack = !!state.forceRetrack;
    state.forceRetrack = false;

    if (!state.retrack) {
      state.tracks = [newTargetSlot(0)];
      state.active = 0;
      state.undo = [];
      state.redo = [];
      state.ign = [];
      state.ignDirty = false;
      state.pickedPts = [];
      state.poly = null;
      state.hoverPreview = null;
      state.hoverTarget = null;
      state.hoverGiz = null;
      state.drag = null;
    }

    if (!forceRetrack && state.solveCache[cacheKey]) {
      const cached = state.solveCache[cacheKey];
      if (fs.existsSync(cached.solveFile) && fs.existsSync(cached.prevDir)) {
        try {
          const solve = JSON.parse(fs.readFileSync(cached.solveFile, 'utf8'));
          if (solve && solve.ok) {
            state.solveCacheKey = cacheKey;
            log(`Loaded cached 3D camera solve (${quality}p)`);
            if (state.retrack) {
              state.workDir = cached.workDir;
              state.prevDir = cached.prevDir;
              handleRetrackScale(solve);
            } else {
              enterPlaceScreen(clip, solve, cached.workDir, cached.prevDir, false);
            }
            return;
          }
        } catch (_) {}
      }
    }

    if (!workspaces) throw Error('Temporary tracking storage is unavailable. Reopen the panel and try again.');
    const workDir = workspaces.temporary();
    state.workDir = workDir;
    const solveFile = path.join(workDir, 'solve.json');
    const prevDir = path.join(workDir, 'prev');
    fs.rmSync(prevDir, { recursive: true, force: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(prevDir, { recursive: true });
    state.busy = true;
    state.bg = clip;
    state.workDir = workDir;
    state.prevDir = prevDir;
    state.solveCacheKey = cacheKey;
    showScreen('screenWork');
    $('wTitle').textContent = 'Analyzing footage';
    $('wFrames').textContent = clip.name;
    $('wPct').textContent = '0%';
    setAnalysisProgress(2);
    if ($('liveImg')) $('liveImg').hidden = true;
    if ($('liveWait')) $('liveWait').hidden = false;

    const args = [
      path.join(extRoot(), 'engine', 'cli.js'),
      'analyze',
      '--input', clip.mediaPath,
      '--start', String(srcStart),
      '--duration', String(clip.durSec || 0),
      '--fps', String(clip.fps || 30),
      '--width', String(quality),
      '--fov', '60',
      '--out', solveFile,
      '--previews', prevDir,
    ];
    if (lens && solverName !== 'colmap') args.push('--lens');

    log(`Spawning CLI analyze (${quality}p, lens=${lens})`);
    const external = solverName === 'colmap';
    const python=path.join(process.env.APPDATA,'openTracker','engines-v1','Scripts','python.exe');
    if(external){
      if(!fs.existsSync(python))throw Error('Install optional engines first.');
      args.splice(0,2,path.join(extRoot(),'engine','optional.py'),'camera');
    }
    const child = cp.spawn(external?python:resolveNodeBin(), args, {
      windowsHide: true,
      cwd: path.join(extRoot(), 'engine'),
    });
    state.child = child;
    const report = monitorAnalysis(child);
    child.once('error', (error) => {
      if (state.child === child) analysisStartFailed(error);
    });

    let buf = '';
    let lastJson = null;
    child.stdout.on('data', (chunk) => {
      if (state.child !== child) return;
      buf += chunk.toString('utf8');
      const lines = buf.split('\n');
      buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          lastJson = msg;
          if (msg.stage) {
            if (msg.stage === 'decode') $('wTitle').textContent = 'Decoding frames';
            if (msg.stage === 'track') {
              $('wTitle').textContent = 'Tracking 2D features';
              if (msg.frame && msg.pts) drawLivePreview(msg.frame, msg.pts);
            }
            report(msg);
          }
        } catch (_) {}
      }
    });

    let stderr = '';
    child.stderr.on('data', (d) => { stderr += d.toString('utf8'); });

    child.on('close', (code) => {
      if (state.child !== child) return;
      state.busy = false;
      state.child = null;
      if (code !== 0 || (lastJson && lastJson.ok === false)) {
        state.retrack = null;
        showScreen('screenIdle');
        const details = (lastJson && lastJson.error) || stderr.trim();
        window.otMediaErrors.show(external&&lastJson&&lastJson.error?lastJson.error:window.otMediaErrors.brief(details, 'Could not analyze the video. Try another clip.'));
        log(`Analyze failed: ${details || code}`);
        updateButtons();
        return;
      }
      try {
        const solve = JSON.parse(fs.readFileSync(solveFile, 'utf8'));
        if (!solve || !solve.ok) throw new Error((solve && solve.error) || 'Empty camera solve');
        if (state.solveCacheKey) {
          state.solveCache[state.solveCacheKey] = { workDir, prevDir, solveFile };
        }
        if (state.retrack) {
          handleRetrackScale(solve);
        } else {
          enterPlaceScreen(clip, solve, workDir, prevDir);
        }
      } catch (e) {
        showScreen('screenIdle');
        window.otMediaErrors.show(window.otMediaErrors.brief(e.message, 'Could not load the 3D tracking result.'));
        log(`Could not load tracking result: ${e.message}`);
      }
    });
  }

  function handleRetrackScale(solve) {
    const rt = state.retrack;
    state.retrack = null;
    const sx = solve.width / rt.oldW;
    const sy = solve.height / rt.oldH;
    state.tracks.forEach((tr) => {
      if (!tr.selState) return;
      if (tr.selState.method === 'points') {
        tr.selState = null; tr.target = null; tr.track = null;
        return;
      }
      if (tr.selState.click) tr.selState.click = [tr.selState.click[0] * sx, tr.selState.click[1] * sy];
      if (tr.selState.poly) tr.selState.poly = tr.selState.poly.map(([x, y]) => [x * sx, y * sy]);
      tr.selState.refFrame = Math.min(tr.selState.refFrame || 0, solve.frames - 1);
    });
    enterPlaceScreen(state.bg, solve, state.workDir, state.prevDir, true);
  }

  function renderSolveQuality(solve) {
    const panel = $('solveQuality3');
    panel.hidden = !solve;
    if (!solve) return;
    const {count, error, grade, metric, tip} = OtLogic.solveQuality(solve);
    const value = error === null ? '—' : (error > 0 && error < .005 ? '<0.01' : error.toFixed(2)) + ' px';
    $('solveError3').textContent = value;
    $('solveGrade3').textContent = grade;
    $('solvePoints3').textContent = solve.nodal ? 'Rotation only' :
      count.toLocaleString() + (count === 1 ? ' point' : ' points');
    $('solveTip3').hidden = !tip;
    $('solveTip3').textContent = tip;
    panel.title = error === null ? tip :
      metric + ' reprojection error at ' + solve.width + ' × ' + solve.height +
      ' tracking resolution. Lower is better. The rating is an estimate. Check placement across the shot.';
    log('Camera solve ' + grade + ' · ' + metric + ' ' + value + ' · ' + $('solvePoints3').textContent);
  }

  function enterPlaceScreen(clip, solve, workDir, prevDir, keepTargets = false) {
    state.bg = clip;
    state.solve = solve;
    state.workDir = workDir;
    state.prevDir = prevDir;
    state.imgCache = new Map();
    state.curFrame = state.requestedFrame = 0;
    state.hoverPreview = null;
    state.hoverTarget = null;
    state.hoverGiz = null;
    state.drag = null;
    state.poly = null;
    state.drawBox = null;
    state.attachCache = null;
    state.livePending = false;
    state.enteredPlaceAt = Date.now();
    const sw = Math.max(1, solve.width || 640);
    const sh = Math.max(1, solve.height || 360);
    const maxSide = 640;
    const scaleCanvas = Math.max(sw, sh) > maxSide ? maxSide / Math.max(sw, sh) : 1;
    const canvas = $('view');
    canvas.width = Math.max(2, Math.round(sw * scaleCanvas));
    canvas.height = Math.max(2, Math.round(sh * scaleCanvas));
    canvas.style.aspectRatio = `${sw} / ${sh}`;
    canvas.classList.toggle('is-portrait', sh > sw);
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    state.zoom = 1;
    state.panX = 0;
    state.panY = 0;

    $('frameRange').min = 0;
    $('frameRange').max = Math.max(0, solve.frames - 1);
    $('frameRange').value = 0;
    $('frameReadout').textContent = `1 / ${solve.frames}`;

    showScreen('screenPlace');
    renderTargetsBar();
    syncTargetToUI();
    refreshLayers();
    if (keepTargets && activeSlot().selState) applySelState(activeSlot().selState, false);
    else drawCanvas();
    updateButtons();
  }

  function loadImageBuffer(filePath) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth;
        c.height = img.naturalHeight;
        const ctx = c.getContext('2d');
        ctx.drawImage(img, 0, 0);
        resolve({ w: c.width, h: c.height, data: ctx.getImageData(0, 0, c.width, c.height).data });
      };
      img.onerror = reject;
      img.src = 'file:///' + filePath.replace(/\\/g, '/') + '?t=' + Date.now();
    });
  }

  async function waitForFile(basePath, ms = 2000) {
    const deadline = Date.now() + ms;
    const candidates = [basePath, basePath + '.png'];
    while (Date.now() < deadline) {
      for (const p of candidates) {
        if (fs.existsSync(p)) return p;
      }
      await new Promise((r) => setTimeout(r, 90));
    }
    return null;
  }

  async function measureLayerContent(layer) {
    if (!fs || !path || !state.workDir) return null;
    const lk = layerKey(layer);
    if (state.contentCache[lk]) return state.contentCache[lk];
    const pngBase = path.join(state.workDir, `layer-${layer.track}-${layer.clip}`);
    const sec = (layer.startSec || 0) + Math.min(0.5, Math.max(0.05, ((layer.endSec || 1) - (layer.startSec || 0)) * 0.5));
    let mutes = '';
    let oldPos = null;
    try {
      const snapRes = await evalHost(`OT_layerSnapshot(${layer.track}, ${layer.clip}, ${sec}, ${JSON.stringify(pngBase)}, "only")`, 20000);
      if (snapRes && snapRes.mutes) mutes = snapRes.mutes.join(',');
      if (snapRes && snapRes.oldPos) oldPos = snapRes.oldPos;
      const actualFile = await waitForFile(pngBase, 1800);
      await evalHost(`OT_layerSnapshotDone(${JSON.stringify(mutes)}, ${JSON.stringify(oldPos)})`, 8000);
      if (!actualFile) return null;
      const rgba = await loadImageBuffer(actualFile);
      try { fs.unlinkSync(actualFile); } catch (_) {}
      let x0 = rgba.w, y0 = rgba.h, x1 = -1, y1 = -1;
      for (let y = 0; y < rgba.h; y += 2) {
        for (let x = 0; x < rgba.w; x += 2) {
          if (rgba.data[(y * rgba.w + x) * 4 + 3] > 12) {
            if (x < x0) x0 = x;
            if (x > x1) x1 = x;
            if (y < y0) y0 = y;
            if (y > y1) y1 = y;
          }
        }
      }
      if (x1 > x0 + 4 && y1 > y0 + 4) {
        const box = [x0, y0, x1, y1];
        state.contentCache[lk] = box;
        return box;
      }
    } catch (e) {
      await evalHost('OT_restoreTracks()', 5000).catch(() => {});
      log(`measure content: ${e.message}`);
    }
    return null;
  }

  async function detectBgFraming() {
    const key = layerKey(state.bg);
    if (state.bgMap[key]) return state.bgMap[key];
    const identity = { ox: 0, oy: 0, sx: 1, sy: 1, id: true };
    if (!state.bg || !state.bg.seq || !state.solve) return identity;
    const seqRatio = state.bg.seq.w / Math.max(1, state.bg.seq.h);
    const srcRatio = state.solve.width / Math.max(1, state.solve.height);
    if (Math.abs(seqRatio - srcRatio) < 0.01) {
      state.bgMap[key] = identity;
      return identity;
    }
    if (srcRatio > seqRatio) {
      const sy = seqRatio / srcRatio;
      const oy = state.bg.seq.h * (1 - sy) * 0.5;
      const m = { ox: 0, oy, sx: 1, sy, id: false };
      state.bgMap[key] = m;
      return m;
    } else {
      const sx = srcRatio / seqRatio;
      const ox = state.bg.seq.w * (1 - sx) * 0.5;
      const m = { ox, oy: 0, sx, sy, id: false };
      state.bgMap[key] = m;
      return m;
    }
  }

  async function attachLayer(opts) {
    const isFast = !!(opts && opts.fast === true);
    const slot = activeSlot();
    if (!slot.track || !state.layer || state.busy || !OtLogic) return;
    state.busy = true;
    state.livePending = false;
    updateButtons();

    try {
      const layer = state.layer;
      const lk = layerKey(layer);
      const kind = document.querySelector('#kindSeg .seg.active')?.dataset.k || 'graphic';
      const mode = document.querySelector('#modeSeg .seg.active')?.dataset.mode || 'plane';
      const placeMode = $('placeMode').value || 'box';
      const timeBase = $('timeBase').value || 'source';
      const bgStart = state.bg.startSec || 0;
      const cached = state.attachCache;
      const canUseFast =
        isFast &&
        cached &&
        cached.lk === lk &&
        cached.kind === kind &&
        cached.mode === mode &&
        cached.placeMode === placeMode &&
        cached.timeBase === timeBase &&
        cached.bgStart === bgStart &&
        cached.frames === state.solve.frames;

      if (!canUseFast) {
        state.attachCache = null;
        delete state.contentCache[lk];
      }

      let hasCustomTransform = false;
      let info;
      let cInfo;
      let cleanMotion;
      let ovStart;
      let ovEnd;
      let ovIn;
      let refPos;
      let snapPath;
      let content = null;
      let framing;

      if (canUseFast) {
        hasCustomTransform = cached.hasCustomTransform;
        info = cached.info;
        cInfo = cached.cInfo;
        cleanMotion = cached.cleanMotion;
        ovStart = cached.ovStart;
        ovEnd = cached.ovEnd;
        ovIn = cached.ovIn;
        refPos = cached.refPos;
        snapPath = cached.snapPath;
        content = cached.content;
        framing = cached.framing;
      } else {
        // Neutralize earlier attach keys before re-measuring or computing keyframes
        const tState = await evalHost(`OT_tetherState(${layer.track}, ${layer.clip})`, 10000).catch(() => null);
        hasCustomTransform = !!(tState && tState.ok && tState.transformDirty);
        if (tState && tState.ok && tState.dirty) {
          state.snapN += 1;
          const preSnap = path.join(state.workDir, `presnap-${state.snapN}.json`);
          await evalHost(`OT_snapshot(${layer.track}, ${layer.clip}, ${JSON.stringify(preSnap)})`, 20000).catch(() => {});
          await evalHost(`OT_neutralize(${layer.track}, ${layer.clip})`, 25000);
        }

        [info, cInfo] = await Promise.all([
          evalHost(`OT_getLayerInfo(${layer.track}, ${layer.clip})`, 10000),
          evalHost(`OT_clipInfo(${layer.track}, ${layer.clip})`, 10000),
        ]);
        if (!info || !info.ok) throw new Error((info && info.error) || 'Failed to read layer properties.');
        if (info.mask) {
          throw new Error('This clip has an Opacity Mask. Nest the clip first, then attach the Nest.');
        }

        if (!(info.nw > 4 && info.nh > 4) && info.mediaPath) {
          const dims = await loadMediaImageSize(info.mediaPath);
          if (dims) {
            const sw0 = (info.seq && info.seq.w) || dims[0];
            const sh0 = (info.seq && info.seq.h) || dims[1];
            info.nw = dims[0];
            info.nh = dims[1];
            if (info.motion && info.motion.anchor) {
              info.motion.anchor = [
                (info.motion.anchor[0] / Math.max(1, sw0)) * dims[0],
                (info.motion.anchor[1] / Math.max(1, sh0)) * dims[1],
              ];
            }
          }
        }
        if (info.nw > 4) layer.nw = info.nw;
        if (info.nh > 4) layer.nh = info.nh;
        if (!state.origMotion[lk]) {
          state.origMotion[lk] = info.motion;
        }
        cleanMotion = state.origMotion[lk] || info.motion;

        const seqW0 = info.seq.w;
        const seqH0 = info.seq.h;
        const bgEnd = state.bg.endSec != null ? state.bg.endSec : bgStart + (state.solve.frames / (state.solve.fps || 30));
        const lStart = (cInfo && cInfo.ok ? cInfo.startSec : info.startSec) || 0;
        const lEnd = (cInfo && cInfo.ok ? cInfo.endSec : info.endSec) || bgEnd;
        const lIn = (cInfo && cInfo.ok ? cInfo.inSec : info.inSec) || 0;
        ovStart = Math.max(bgStart, lStart);
        ovEnd = Math.min(bgEnd, lEnd);
        ovIn = lIn + Math.max(0, ovStart - lStart);

        const fpsSolve = state.solve.fps || 30;
        const rawPos = typeof info.playhead === 'number' ? (info.playhead - bgStart) * fpsSolve : NaN;
        const clampedPos = Number.isFinite(rawPos) ? Math.max(0, Math.min(state.solve.frames - 1, rawPos)) : NaN;
        const frameAtPlayhead = Number.isFinite(clampedPos) ? slot.track.frames[Math.round(clampedPos)] : null;
        refPos =
          Number.isFinite(rawPos) &&
          rawPos >= -0.5 &&
          rawPos <= state.solve.frames - 0.5 &&
          frameAtPlayhead &&
          frameAtPlayhead.valid
            ? clampedPos
            : ((slot.target && slot.target.refFrame) || 0);

        // Snapshot clean clip state for Undo before OT_resetMotion alters Motion for plane measurement
        state.snapN += 1;
        snapPath = path.join(state.workDir, `snap-${state.snapN}.json`);
        await evalHost(`OT_snapshot(${layer.track}, ${layer.clip}, ${JSON.stringify(snapPath)})`, 15000);

        const hasCrop = !!(info.cropv && info.cropv.some((v) => v > 0.1));
        const useCachedClean = hasCustomTransform && Object.prototype.hasOwnProperty.call(state.cleanContent, lk);
        if (placeMode === 'box') {
          if (useCachedClean) {
            content = state.cleanContent[lk];
          } else if (mode === 'plane') {
            if (kind !== 'text' && info.kind === 'video') {
              if (hasCrop) {
                const [cl, ct, cr, cb] = info.cropv;
                content = [
                  (cl / 100) * seqW0,
                  (ct / 100) * seqH0,
                  (1 - cr / 100) * seqW0,
                  (1 - cb / 100) * seqH0,
                ];
              }
            } else {
              const lw = info.nw > 4 ? info.nw : seqW0;
              const lh = info.nh > 4 ? info.nh : seqH0;
              const curMo = info.motion || {};
              const moChanged =
                !curMo.pos ||
                Math.abs(curMo.pos[0] - seqW0 * 0.5) > 1 ||
                Math.abs(curMo.pos[1] - seqH0 * 0.5) > 1 ||
                Math.abs((curMo.scale != null ? curMo.scale : 100) - 100) > 0.2 ||
                Math.abs(curMo.rot || 0) > 0.1 ||
                !curMo.anchor ||
                Math.abs(curMo.anchor[0] - lw * 0.5) > 1 ||
                Math.abs(curMo.anchor[1] - lh * 0.5) > 1;
              if (moChanged) {
                await evalHost(`OT_resetMotion(${layer.track}, ${layer.clip}, ${seqW0}, ${seqH0}, ${info.nw || 0}, ${info.nh || 0})`, 10000);
              }
              content = await measureLayerContent({ ...layer, startSec: lStart, endSec: lEnd });
              if (content && kind !== 'text' && !hasCrop) {
                const xL = (seqW0 - lw) * 0.5;
                const yT = (seqH0 - lh) * 0.5;
                const touchesEdge = content[0] <= 2 || content[1] <= 2 || content[2] >= seqW0 - 3 || content[3] >= seqH0 - 3;
                const matchesLayerRect =
                  Math.abs(content[0] - Math.max(0, xL)) <= 8 &&
                  Math.abs(content[1] - Math.max(0, yT)) <= 8 &&
                  Math.abs(content[2] - Math.min(seqW0, xL + lw)) <= 8 &&
                  Math.abs(content[3] - Math.min(seqH0, yT + lh)) <= 8;
                if (matchesLayerRect || ((info.nw > seqW0 || info.nh > seqH0) && touchesEdge)) {
                  content = null;
                }
              }
            }
          } else if (kind === 'text' || info.kind !== 'video' || hasCrop) {
            content = await measureLayerContent({ ...layer, startSec: lStart, endSec: lEnd });
          }
          if (!useCachedClean) state.cleanContent[lk] = content;
        }

        framing = await detectBgFraming();
      }

      const seqW = info.seq.w;
      const seqH = info.seq.h;
      const seqFps = info.seq.fps || state.solve.fps || 30;
      const boxMotion = placeMode === 'box' ? info.motion : cleanMotion;
      const keyOpts = {
        seqW,
        seqH,
        nw: info.nw || 0,
        nh: info.nh || 0,
        seqFps,
        analysisFps: state.solve.fps || seqFps,
        bgStart,
        ovStart: ovEnd > ovStart ? ovStart : bgStart,
        ovEnd: ovEnd > ovStart ? ovEnd : bgStart + (state.solve.frames / (state.solve.fps || 30)),
        ovIn,
        refPos,
        timeBase,
        clipStartSec: bgStart,
        mediaOffsetSec: ovIn,
        motion: boxMotion,
        content,
        spin: slot.rot[2] || 0,
      };

      let result;
      let anchor = null;
      let c1 = null;
      let noteExtra = '';

      if (kind === 'text' && placeMode === 'box' && mode === 'stick') {
        result = OtLogic.makeTextKeys(slot.track, state.solve, keyOpts);
        anchor = result.anchor;
        if (result.clamped) noteExtra += ' Text scale capped at 5x.';
      } else if (mode === 'plane') {
        result =
          placeMode === 'keep'
            ? OtLogic.makePlaneKeysKeep(slot.track, state.solve, keyOpts)
            : OtLogic.makePlaneKeysBox(slot.track, state.solve, keyOpts);
        c1 = result.c1 || null;
        if (c1) noteExtra += ' 2-stage Corner Pin applied.';
        if (result.hidden) noteExtra += ` (${result.hidden} keys off-screen).`;
      } else {
        result =
          placeMode === 'keep'
            ? OtLogic.makePointKeysKeep(slot.track, state.solve, keyOpts)
            : OtLogic.makePointKeysBox(slot.track, state.solve, keyOpts);
        anchor = result.anchor;
      }

      let keys = result.keys;
      if (!framing.id) {
        const mapPair = (x, y) => [framing.ox + x * framing.sx, framing.oy + y * framing.sy];
        keys = keys.map((k) => {
          const nk = { ...k };
          if (nk.c) nk.c = nk.c.map((v, i) => (i % 2 === 0 ? framing.ox + v * framing.sx : framing.oy + v * framing.sy));
          if (nk.pos) nk.pos = mapPair(nk.pos[0], nk.pos[1]);
          if (typeof nk.scale === 'number') nk.scale *= framing.sx;
          return nk;
        });
        if (c1) c1 = c1.map((v, i) => (i % 2 === 0 ? framing.ox + v * framing.sx : framing.oy + v * framing.sy));
      }
      if (OtLogic.thinKeys) {
        keys = OtLogic.thinKeys(keys, isFast ? 0.35 : 0.2);
      }

      const lwLayer = info.nw > 4 ? info.nw : seqW;
      const lhLayer = info.nh > 4 ? info.nh : seqH;
      const rawTA = anchor
        ? anchor
        : content
          ? [0.5 * (content[0] + content[2]) - (seqW - lwLayer) * 0.5, 0.5 * (content[1] + content[3]) - (seqH - lhLayer) * 0.5]
          : [lwLayer * 0.5, lhLayer * 0.5];
      const transformAnchor = [
        Math.max(0, Math.min(lwLayer, Number.isFinite(rawTA[0]) ? rawTA[0] : lwLayer * 0.5)),
        Math.max(0, Math.min(lhLayer, Number.isFinite(rawTA[1]) ? rawTA[1] : lhLayer * 0.5)),
      ];

      const safeTransformOn = !!($('safeTransform') && $('safeTransform').checked);
      if (safeTransformOn && info.nw > 4 && info.nh > 4 && (Math.abs(info.nw - seqW) > 4 || Math.abs(info.nh - seqH) > 4)) {
        noteExtra += ' Safe Transform on a non-sequence-sized clip may pivot incorrectly in Premiere — Nest first or use Position, rotation & shadow.';
      }
      const payloadTag = canUseFast ? 'live' : `${state.snapN}`;
      const payloadPath = path.join(state.workDir, `payload-${payloadTag}.json`);
      fs.writeFileSync(
        payloadPath,
        JSON.stringify({
          track: layer.track,
          clip: layer.clip,
          mode,
          fast: !!canUseFast,
          keys,
          anchor,
          c1,
          safeTransform: safeTransformOn,
          transformAnchor,
          nw: info.nw || 0,
          nh: info.nh || 0,
          seq: { w: seqW, h: seqH },
          touchOpacity: !!($('hideBehindCam') && $('hideBehindCam').checked),
          opOwn: cleanMotion.opOwn !== false,
          opBase: cleanMotion.opBase != null ? cleanMotion.opBase : 100,
        })
      );

      const applyFn = mode === 'plane' ? 'OT_applyPlane' : 'OT_applyPoint';
      const applyRes = await evalHost(`${applyFn}(${JSON.stringify(payloadPath)})`, 120000);
      if (!applyRes || !applyRes.ok) throw new Error((applyRes && applyRes.error) || 'Failed applying keyframes.');
      if (applyRes.layer && applyRes.layer[0] > 4 && applyRes.layer[1] > 4) {
        layer.nw = applyRes.layer[0];
        layer.nh = applyRes.layer[1];
      }

      const shadowOn = $('shadowOn').checked;
      if (shadowOn || state.shadowed[lk]) {
        let sKeys = shadowOn
          ? OtLogic.makeShadowKeys(slot.track, state.solve, keyOpts, keys, {
              ground: $('shadowMode').value === 'ground',
              frac: 0.05,
            })
          : [];
        if (sKeys.length > 2 && OtLogic.thinKeys) {
          sKeys = OtLogic.thinKeys(sKeys, 0.35);
        }
        const shadowPath = path.join(state.workDir, 'shadow.json');
        fs.writeFileSync(
          shadowPath,
          JSON.stringify({
            track: layer.track,
            clip: layer.clip,
            shadow: { on: shadowOn, op: parseInt($('shadowOp').value, 10) || 55, soft: 25, keys: sKeys },
          })
        );
        await evalHost(`OT_applyShadow(${JSON.stringify(shadowPath)})`, 60000);
        state.shadowed[lk] = shadowOn;
      }

      state.attachCache = {
        lk,
        kind,
        mode,
        placeMode,
        timeBase,
        bgStart,
        frames: state.solve.frames,
        hasCustomTransform,
        info,
        cInfo,
        cleanMotion,
        ovStart,
        ovEnd,
        ovIn,
        refPos,
        snapPath,
        content,
        framing,
      };

      const undoItem = { k: 'att', track: layer.track, clip: layer.clip, name: layer.name, mode, snap: snapPath, payload: payloadPath };
      const topUndo = state.undo[state.undo.length - 1];
      if (canUseFast && topUndo && topUndo.k === 'att' && topUndo.track === layer.track && topUndo.clip === layer.clip && topUndo.mode === mode) {
        state.undo[state.undo.length - 1] = undoItem;
      } else {
        state.undo.push(undoItem);
        if (state.undo.length > 60) state.undo.shift();
      }
      state.redo = [];

      slot.attached = layer.name;
      renderTargetsBar();
      if (noteExtra && !canUseFast) log(`Attach note:${noteExtra}`);
    } catch (e) {
      state.attachCache = null;
      window.otMediaErrors.show(e.message);
      log(`Attach error: ${e.message}`);
    }
    state.busy = false;
    updateButtons();
    if (state.livePending) {
      state.livePending = false;
      scheduleLiveUpdate();
    }
  }

  function snapXform(slot) {
    return {
      off: slot.off.slice(),
      rot: slot.rot.slice(),
      size: slot.size,
      smooth: slot.smooth,
      stand: !!slot.stand,
    };
  }

  function xformEqual(a, b) {
    if (!a || !b) return false;
    return (
      Math.abs(a.off[0] - b.off[0]) < 1e-4 &&
      Math.abs(a.off[1] - b.off[1]) < 1e-4 &&
      Math.abs(a.off[2] - b.off[2]) < 1e-4 &&
      Math.abs(a.rot[0] - b.rot[0]) < 1e-4 &&
      Math.abs(a.rot[1] - b.rot[1]) < 1e-4 &&
      Math.abs(a.rot[2] - b.rot[2]) < 1e-4 &&
      Math.abs(a.size - b.size) < 1e-4 &&
      a.smooth === b.smooth &&
      !!a.stand === !!b.stand
    );
  }

  function pushXformUndo(before, slotIdx = state.active) {
    const slot = state.tracks[slotIdx];
    if (!slot || !before || xformEqual(before, snapXform(slot))) return;
    state.undo.push({ k: 'xform', slotIdx, xf: before });
    if (state.undo.length > 60) state.undo.shift();
    state.redo = [];
    updateButtons();
  }

  let xformUndoTimer = 0;
  let xformUndoBefore = null;
  function noteXformBeforeEdit() {
    if (!xformUndoBefore) {
      xformUndoBefore = { slotIdx: state.active, xf: snapXform(activeSlot()) };
    }
    clearTimeout(xformUndoTimer);
    xformUndoTimer = setTimeout(() => {
      if (xformUndoBefore) {
        pushXformUndo(xformUndoBefore.xf, xformUndoBefore.slotIdx);
        xformUndoBefore = null;
      }
    }, 450);
  }

  function flushPendingXformUndo() {
    if (xformUndoBefore) {
      clearTimeout(xformUndoTimer);
      pushXformUndo(xformUndoBefore.xf, xformUndoBefore.slotIdx);
      xformUndoBefore = null;
    }
  }

  function applyXform(slot, xf) {
    slot.off = xf.off.slice();
    slot.rot = xf.rot.slice();
    slot.size = xf.size;
    slot.smooth = xf.smooth;
    slot.stand = !!xf.stand;
    syncTargetToUI();
    rebuildTrack(false, true);
  }

  async function doUndo() {
    flushPendingXformUndo();
    if (state.poly && state.poly.length) {
      state.poly.pop();
      if (!state.poly.length) state.poly = null;
      updateButtons();
      drawCanvas();
      return;
    }
    if (!state.undo.length || state.busy) return;
    const item = state.undo.pop();
    if (item.k === 'xform') {
      state.active = item.slotIdx;
      const slot = activeSlot();
      state.redo.push({ k: 'xform', slotIdx: item.slotIdx, xf: snapXform(slot) });
      applyXform(slot, item.xf);
      renderTargetsBar();
      return;
    }
    if (item.k === 'att') {
      state.busy = true;
      updateButtons();
      try {
        await evalHost(`OT_restore(${JSON.stringify(item.snap)})`, 30000);
        state.redo.push(item);
        activeSlot().attached = null;
        state.attachCache = null;
        renderTargetsBar();
      } catch (e) {
        window.otMediaErrors.show(`Undo failed: ${e.message}`);
      }
      state.busy = false;
      updateButtons();
      return;
    }
    state.redo.push({ k: 'sel', slotIdx: item.slotIdx, selState: activeSlot().selState });
    state.active = item.slotIdx;
    applySelState(item.selState, false);
  }

  async function doRedo() {
    flushPendingXformUndo();
    if (!state.redo.length || state.busy) return;
    const item = state.redo.pop();
    if (item.k === 'xform') {
      state.active = item.slotIdx;
      const slot = activeSlot();
      state.undo.push({ k: 'xform', slotIdx: item.slotIdx, xf: snapXform(slot) });
      applyXform(slot, item.xf);
      renderTargetsBar();
      return;
    }
    if (item.k === 'att') {
      state.busy = true;
      updateButtons();
      try {
        const fn = item.mode === 'plane' ? 'OT_applyPlane' : 'OT_applyPoint';
        await evalHost(`${fn}(${JSON.stringify(item.payload)})`, 120000);
        state.undo.push(item);
        activeSlot().attached = item.name;
        renderTargetsBar();
      } catch (e) {
        window.otMediaErrors.show(`Redo failed: ${e.message}`);
      }
      state.busy = false;
      updateButtons();
      return;
    }
    state.undo.push({ k: 'sel', slotIdx: item.slotIdx, selState: activeSlot().selState });
    state.active = item.slotIdx;
    applySelState(item.selState, false);
  }

  function runResolveIgnore() {
    if (!state.solve || !state.ignDirty || state.busy) return;
    const tracksPrefix = state.solve.tracksPrefix;
    if (!tracksPrefix) return window.otMediaErrors.show('Use the built-in camera solver for exclusion masks.');
    const ignPath = path.join(state.workDir, 'ignore.json');
    const outPath = path.join(state.workDir, 'solve.json');
    fs.writeFileSync(ignPath, JSON.stringify(state.ign));

    state.busy = true;
    state.resolving = true;
    showScreen('screenWork');
    $('wTitle').textContent = 'Recalculating 3D camera';
    $('wFrames').textContent = `Ignoring ${state.ign.length} mask area(s)`;
    setAnalysisProgress(10);
    $('wPct').textContent = '10%';

    const ch = cp.spawn(
      resolveNodeBin(),
      [
        path.join(extRoot(), 'engine', 'cli.js'),
        'resolve',
        '--tracks', tracksPrefix,
        '--k1', String(state.solve.k1 || 0),
        '--ignore', ignPath,
        '--out', outPath,
      ],
      { windowsHide: true, cwd: path.join(extRoot(), 'engine') }
    );
    state.child = ch;
    const report = monitorAnalysis(ch);
    let pending = '', failure = '';
    ch.stderr.on('data', d => { failure = (failure+d).slice(-2048); });
    ch.on('error', e => { failure = e.message; });
    ch.stdout.on('data', d => {
      const lines = (pending + d).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        try {
          const msg = JSON.parse(line);
          if (msg.error) failure = msg.error;
          if (msg.stage) report(msg);
        } catch (_) {}
      }
    });
    ch.on('close', (code) => {
      if (state.child !== ch) return;
      state.busy = false;
      state.resolving = false;
      state.child = null;
      try {
        if (code !== 0) throw Error(failure || 'Camera re-solve failed.');
        const next = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        if (!next.ok) throw Error(next.error || 'No camera solution.');
        state.solve = next;
        state.ignDirty = false;
      } catch (e) {
        log('Camera re-solve failed: ' + e.message);
        window.otMediaErrors.show('Could not re-solve. Kept the previous camera.');
      }
      showScreen('screenPlace');
      if (activeSlot().selState) applySelState(activeSlot().selState, false);
      drawCanvas();
      updateButtons();
    });
  }

  function stepFrame(delta) {
    requestPreviewFrame(state.requestedFrame + delta);
  }

  function clampNumeric(el, v) {
    const mn = el.min !== '' ? parseFloat(el.min) : -Infinity;
    const mx = el.max !== '' ? parseFloat(el.max) : Infinity;
    return Math.max(mn, Math.min(mx, v));
  }

  function wireScrubNumeric(inputEl, onChange) {
    if (!inputEl) return;
    const step = parseFloat(inputEl.step) || 0.05;
    inputEl.onchange = () => {
      const next = clampNumeric(inputEl, parseFloat(inputEl.value) || 0);
      inputEl.value = next;
      onChange(next);
    };
    inputEl.oninput = () => onChange(clampNumeric(inputEl, parseFloat(inputEl.value) || 0));

    // Wheel-scroll adjustment directly over numeric box
    inputEl.addEventListener('wheel', (e) => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const mult = e.shiftKey ? 0.2 : (e.altKey ? 5 : 1);
      const decimals = step < 1 ? 2 : 0;
      const next = +clampNumeric(inputEl, (parseFloat(inputEl.value) || 0) + dir * step * mult).toFixed(decimals);
      inputEl.value = next;
      onChange(next);
    }, { passive: false });

    const lbl = inputEl.parentElement && inputEl.parentElement.querySelector('.ax');
    if (!lbl) return;
    lbl.onmousedown = (e) => {
      e.preventDefault();
      const startX = e.clientX;
      const startVal = parseFloat(inputEl.value) || 0;
      const decimals = step < 1 ? 2 : 0;
      const mv = (ev) => {
        const next = +clampNumeric(inputEl, startVal + (ev.clientX - startX) * step * 0.5).toFixed(decimals);
        inputEl.value = next;
        onChange(next);
      };
      const up = () => {
        window.removeEventListener('mousemove', mv);
        window.removeEventListener('mouseup', up);
      };
      window.addEventListener('mousemove', mv);
      window.addEventListener('mouseup', up);
    };
  }

  function setAnalysisProgress(percent) {
    if (!Number.isFinite(percent)) return;
    $('bar').style.transform = `scaleX(${Math.max(0, Math.min(100, percent)) / 100})`;
  }

  function wireUI() {
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const pressAnimations = new WeakMap();
    document.addEventListener('click', (event) => {
      const button = event.target.closest && event.target.closest('button');
      if (!button || button.disabled || reducedMotion.matches || !button.animate) return;
      const previous = pressAnimations.get(button);
      if (previous) previous.cancel();
      pressAnimations.set(button, button.animate(
        [{ transform: 'scale(.98)' }, { transform: 'scale(1)' }],
        { duration: 130, easing: 'cubic-bezier(.22,1,.36,1)' }
      ));
    }, true);
    const qualityCard = $('cardQuality');
    const compact = window.matchMedia('(max-height: 480px) and (max-width: 639px)');
    const fitQuality = () => { qualityCard.open = !compact.matches; };
    fitQuality();
    compact.addListener(fitQuality);
    window.addEventListener('resize', applyLayoutClass);

    document.querySelectorAll('#qPills .seg').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#qPills .seg').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        $('quality').value = btn.dataset.q;
        window.otPreferences.set('qPills', btn.dataset.q);
      };
    });

    document.querySelectorAll('#gizmoSeg .hud-btn').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#gizmoSeg .hud-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.gizmo = btn.dataset.giz;
        window.otPreferences.set('gizmoSeg', state.gizmo);
        drawCanvas();
      };
    });

    document.querySelectorAll('#methodPills .seg').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#methodPills .seg').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.method = btn.dataset.m;
        window.otPreferences.set('methodPills', state.method);
        $('methodHint').textContent = {
          auto: 'Click a flat surface in the preview.',
          poly: 'Hold the left mouse button and trace around the surface. Release to finish.',
          points: 'Click tracking points on the same surface.'
        }[state.method];
        state.poly = null;
        state.pickedPts = [];
        state.hoverPreview = null;
        state.hoverTarget = null;
        drawCanvas();
      };
    });

    document.querySelectorAll('#kindSeg .seg').forEach((btn) => {
      btn.onclick = () => {
        btn.parentElement.querySelectorAll('.seg').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        activeSlot().kindAuto = false;
        state.attachCache = null;
        const targetMode = btn.dataset.k === 'text' ? 'stick' : 'plane';
        document.querySelectorAll('#modeSeg .seg').forEach((m) => {
          m.classList.toggle('active', m.dataset.mode === targetMode);
        });
      };
    });

    document.querySelectorAll('#modeSeg .seg').forEach((btn) => {
      btn.onclick = () => {
        btn.parentElement.querySelectorAll('.seg').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.attachCache = null;
      };
    });

    $('btnTrack').onclick = () => runAnalyze();
    if ($('btnCancelWork')) $('btnCancelWork').onclick = cancelAnalysis;
    const forceClipRefresh = async () => {
      state.thumbKey = null;
      state.lastSelKey = null;
      await pollPremiere(true);
      if (state.screen === 'screenPlace') await refreshLayers();
    };
    if ($('btnRefreshClip')) $('btnRefreshClip').onclick = forceClipRefresh;
    $('btnBackIdle').onclick = () => {
      showScreen('screenIdle');
    };
    $('btnGuideBack').onclick = () => showScreen(state.prevScreen || 'screenIdle');

    $('frameRange').oninput = (e) => requestPreviewFrame(parseInt(e.target.value, 10) || 0);
    $('btnPrevFrame').onclick = () => stepFrame(-1);
    $('btnNextFrame').onclick = () => stepFrame(1);

    $('showPts').onchange = drawCanvas;
    $('zoomPill').onclick = () => { state.zoom = 1; state.panX = 0; state.panY = 0; drawCanvas(); };
    $('btnZoomIn').onclick = () => { state.zoom = Math.min(6, state.zoom * 1.25); drawCanvas(); };
    $('btnZoomOut').onclick = () => {
      state.zoom = Math.max(1, state.zoom / 1.25);
      if (state.zoom <= 1.01) { state.zoom = 1; state.panX = 0; state.panY = 0; }
      drawCanvas();
    };

    wireScrubNumeric($('pxN'), (v) => { noteXformBeforeEdit(); activeSlot().off[0] = v; rebuildTrack(false, true); });
    wireScrubNumeric($('pyN'), (v) => { noteXformBeforeEdit(); activeSlot().off[1] = v; rebuildTrack(false, true); });
    wireScrubNumeric($('pzN'), (v) => { noteXformBeforeEdit(); activeSlot().off[2] = v; rebuildTrack(false, true); });
    wireScrubNumeric($('rxN'), (v) => { noteXformBeforeEdit(); activeSlot().rot[0] = v; rebuildTrack(false, true); });
    wireScrubNumeric($('ryN'), (v) => { noteXformBeforeEdit(); activeSlot().rot[1] = v; rebuildTrack(false, true); });
    wireScrubNumeric($('spinN'), (v) => { noteXformBeforeEdit(); activeSlot().rot[2] = v; rebuildTrack(false, true); });
    if ($('shadowOn')) $('shadowOn').addEventListener('change', scheduleLiveUpdate);
    if ($('shadowMode')) $('shadowMode').addEventListener('change', scheduleLiveUpdate);
    if ($('shadowOp')) $('shadowOp').addEventListener('change', scheduleLiveUpdate);

    $('size').oninput = (e) => {
      noteXformBeforeEdit();
      activeSlot().size = parseFloat(e.target.value) || 28;
      $('sizeN').value = Math.round(activeSlot().size);
      rebuildTrack(false, true);
    };
    $('sizeN').onchange = (e) => {
      noteXformBeforeEdit();
      const cap = 200;
      activeSlot().size = Math.max(4, Math.min(cap, parseFloat(e.target.value) || 28));
      $('size').value = activeSlot().size;
      rebuildTrack(false, true);
    };
    $('sizeN').addEventListener('wheel', (e) => {
      e.preventDefault();
      noteXformBeforeEdit();
      const cap = 200;
      const step = e.shiftKey ? 1 : 2;
      const next = Math.max(4, Math.min(cap, Math.round((activeSlot().size || 28) + (e.deltaY < 0 ? step : -step))));
      activeSlot().size = next;
      $('size').value = next;
      $('sizeN').value = next;
      rebuildTrack(false, true);
    }, { passive: false });
    $('smooth').oninput = (e) => {
      activeSlot().smooth = parseInt(e.target.value, 10) || 0;
      $('smoothv').textContent = activeSlot().smooth === 0 ? 'Off' : String(activeSlot().smooth);
      rebuildTrack(false, true);
    };
    $('standOnFloor').onchange = (e) => { activeSlot().stand = e.target.checked; rebuildTrack(false, true); };
    $('btnGoRef').onclick = () => {
      const slot = activeSlot();
      if (slot.target && state.solve) {
        requestPreviewFrame(slot.target.refFrame || 0);
      }
    };
    $('btnResetTune').onclick = () => {
      const slot = activeSlot();
      slot.off = [0, 0, 0];
      slot.rot = [0, 0, 0];
      slot.size = 28;
      slot.smooth = 1;
      syncTargetToUI();
      rebuildTrack(false, true);
    };

    $('btnSizeMax').onclick = () => {
      const slot = activeSlot();
      if (!slot.target || !state.solve || !OtAttach) return;
      const cap = 200;
      const maxSz = Math.min(cap, OtAttach.computeSizeMax(slot.target, state.solve, {
        dx: slot.off[0], dy: slot.off[1], dz: slot.off[2],
        rx: slot.rot[0], ry: slot.rot[1], spin: slot.rot[2],
        stand: slot.stand,
      }));
      slot.size = maxSz;
      syncTargetToUI();
      rebuildTrack(false, true);
    };

    $('btnIgnDraw').onclick = () => {
      state.ignMode = !state.ignMode;
      state.poly = null;
      $('btnIgnDraw').textContent = state.ignMode ? 'Double-click to finish mask' : 'Draw Ignore Area';
      drawCanvas();
    };
    $('btnIgnClear').onclick = () => {
      state.ign = [];
      state.ignDirty = true;
      updateButtons();
      drawCanvas();
    };
    $('btnResolve').onclick = runResolveIgnore;
    $('btnUndo').onclick = doUndo;
    $('btnRedo').onclick = doRedo;
    $('btnClearSel').onclick = () => {
      const slot = activeSlot();
      const hasGeom = !!(slot && slot.target) || !!(state.poly && state.poly.length) || !!(state.pickedPts && state.pickedPts.length);
      if (!hasGeom && state.tracks.length > 1) {
        removeTargetSlot(state.active);
        return;
      }
      state.poly = null;
      state.pickedPts = [];
      applySelState(null, true);
    };

    $('btnRefreshLayers').onclick = () => { state.cleanContent = {}; state.attachCache = null; refreshLayers(); };
    $('layerSel').addEventListener('mousedown', () => {
      if (state.screen === 'screenPlace' && !state.busy && !state.child) refreshLayers();
    });
    $('layerSel').onchange = () => {
      const val = $('layerSel').value;
      const l = state.layers.find((x) => layerKey(x) === val) || null;
      chooseLayer(l);
    };
    $('btnAttach').onclick = attachLayer;
    $('btnClear').onclick = async () => {
      if (!state.layer) return;
      try {
        const res = await evalHost(`OT_clear(${state.layer.track}, ${state.layer.clip})`, 20000);
        if (!res.ok) window.otMediaErrors.show(res.error);
        else {
          activeSlot().attached = null;
          state.attachCache = null;
          delete state.cleanContent[layerKey(state.layer)];
          renderTargetsBar();
        }
      } catch (error) {
        window.otMediaErrors.show(error.message);
      }
    };
    $('btnRestart').onclick = () => {
      state.solve = null;
      state.tracks = [newTargetSlot(0)];
      state.active = 0;
      state.ign = [];
      showScreen('screenIdle');
    };
    $('btnRetrack').onclick = () => {
      if (!state.bg || !state.solve) return;
      state.forceRetrack = true;
      state.retrack = { oldW: state.solve.width, oldH: state.solve.height };
      state.sel = state.bg;
      runAnalyze();
    };
    $('btnSelfTest').onclick = async () => {
      const rep = $('stReport');
      rep.hidden = false;
      rep.textContent = 'Running Premiere Pro self-test…';
      try {
        const sel = await evalHost('OT_getSelection()', 8000);
        if (!sel || !sel.ok || sel.none) throw new Error('Select a clip layer in Premiere Pro first.');
        const snap = path.join(state.workDir || os.tmpdir(), 'selftest-snap.json');
        const res = await evalHost(`OT_selfTest(${sel.track}, ${sel.clip}, ${JSON.stringify(snap)})`, 30000);
        rep.innerHTML = '';
        (res.lines || []).forEach((l) => {
          const d = document.createElement('div');
          d.className = l.ok ? 'ok' : 'bad';
          d.textContent = (l.ok ? 'OK · ' : 'FAIL · ') + l.t;
          rep.appendChild(d);
        });
      } catch (e) {
        rep.textContent = e.message;
      }
    };

    const copyLogs = () => {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(logs.join('\n')).catch(() => {});
      }
    };
    $('btnCopy').onclick = copyLogs;
    $('btnCopyGuide').onclick = copyLogs;

    // Keyboard shortcuts
    window.addEventListener('keydown', (e) => {
      if (state.screen !== 'screenPlace') return;
      const k = e.key.toLowerCase();
      const isMod = e.ctrlKey || e.metaKey;
      const isTextField = e.target && (e.target.tagName === 'SELECT' || (e.target.tagName === 'INPUT' && e.target.type !== 'range' && e.target.type !== 'number'));
      if (isMod && k === 'z' && !isTextField) {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
        return;
      }
      if (isMod && k === 'y' && !isTextField) {
        e.preventDefault();
        doRedo();
        return;
      }
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      if (k === 'w') {
        document.querySelector('#gizmoSeg [data-giz="move"]')?.click();
      } else if (k === 'e') {
        document.querySelector('#gizmoSeg [data-giz="rot"]')?.click();
      } else if (k === 'r') {
        document.querySelector('#gizmoSeg [data-giz="free"]')?.click();
      } else if (e.key === 'ArrowLeft') {
        stepFrame(-1);
      } else if (e.key === 'ArrowRight') {
        stepFrame(1);
      } else if (e.key === 'Escape' && state.poly) {
        state.poly = null;
        drawCanvas();
      } else if (e.key === 'Enter' && state.poly && state.poly.length >= 3) {
        const closed = state.poly.slice();
        state.poly = null;
        if (state.ignMode) {
          state.ign.push({ poly: closed, scope: $('ignScope').value, frame: state.curFrame });
          state.ignMode = false;
          state.ignDirty = true;
          $('btnIgnDraw').textContent = 'Draw Ignore Area';
        } else {
          applySelState({ method: 'poly', poly: closed, refFrame: state.curFrame });
        }
        drawCanvas();
      }
    });

    const canvas = $('view');
    canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = canvas.getBoundingClientRect();
      const mx = ((e.clientX - r.left) / Math.max(1, r.width)) * canvas.width;
      const my = ((e.clientY - r.top) / Math.max(1, r.height)) * canvas.height;
      const factor = e.deltaY < 0 ? 1.15 : 1 / 1.15;
      const nextZ = Math.max(1, Math.min(6, state.zoom * factor));
      state.panX = mx - ((mx - state.panX) * nextZ) / state.zoom;
      state.panY = my - ((my - state.panY) * nextZ) / state.zoom;
      if (nextZ === 1) { state.panX = 0; state.panY = 0; }
      state.zoom = nextZ;
      drawCanvas();
    });

    canvas.addEventListener('mousedown', (e) => {
      if (!state.solve || !OtAttach || state.busy || state.screen !== 'screenPlace') return;
      if (Date.now() - (state.enteredPlaceAt || 0) < 250) return;
      if (e.button === 1 || e.shiftKey) {
        state.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, px: state.panX, py: state.panY };
        return;
      }
      if (e.button !== 0) return;
      const pt = canvasToSolveCoords(e);
      if (state.ignMode) {
        state.poly = state.poly || [];
        state.poly.push(pt);
        updateButtons();
        drawCanvas();
        return;
      }
      const giz = hitTestGizmo(e.clientX, e.clientY);
      if (giz) {
        const slot = activeSlot();
        const r = canvas.getBoundingClientRect();
        const pxToCvX = canvas.width / Math.max(1, r.width);
        const pxToCvY = canvas.height / Math.max(1, r.height);
        let planeInv = null;
        if ((giz.mode === 'move' || giz.mode === 'freePlane') && slot.track && state.solve && state.solve.cams) {
          const cam = state.solve.cams[state.curFrame];
          const fr = OtAttach.sample(slot.track, state.curFrame);
          const mb = slot.track.moveBasis || slot.track.basis;
          if (cam && fr && fr.cx != null && mb) {
            const eps = Math.max(0.05, gizmoRadiusWorld(fr) * 0.25);
            const o = slot.track.worldOrigin;
            const c0 = solveToCanvasCoords(fr.cx, fr.cy);
            const prU = OtAttach.projectCam(cam, [o[0] + mb.u[0] * eps, o[1] + mb.u[1] * eps, o[2] + mb.u[2] * eps], state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
            const prV = OtAttach.projectCam(cam, [o[0] + mb.v[0] * eps, o[1] + mb.v[1] * eps, o[2] + mb.v[2] * eps], state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
            if (prU && prV) {
              const cu = solveToCanvasCoords(prU.u, prU.v);
              const cv = solveToCanvasCoords(prV.u, prV.v);
              const a11 = (cu[0] - c0[0]) / eps, a21 = (cu[1] - c0[1]) / eps;
              const a12 = (cv[0] - c0[0]) / eps, a22 = (cv[1] - c0[1]) / eps;
              const det = a11 * a22 - a12 * a21;
              if (Math.abs(det) > 1e-2) {
                planeInv = [a22 / det, -a12 / det, -a21 / det, a11 / det];
              }
            }
          }
        }
        state.drag = {
          ...giz,
          sx: e.clientX,
          sy: e.clientY,
          smx: (e.clientX - r.left) * pxToCvX,
          smy: (e.clientY - r.top) * pxToCvY,
          pxToCvX,
          pxToCvY,
          planeInv,
          off0: slot.off.slice(),
          rot0: slot.rot.slice(),
          size0: slot.size,
        };
        return;
      }

      if (state.method === 'poly') {
        state.poly = [pt];
        state.drag = { mode: 'lasso', lastPt: pt };
        updateButtons();
        drawCanvas();
      } else if (state.method === 'points') {
        handlePointPick(pt);
      } else {
        applySelState({ method: 'auto', click: pt, refFrame: state.curFrame });
      }
    });

    canvas.addEventListener('dblclick', () => {
      if (state.ignMode && state.poly && state.poly.length >= 3) {
        state.ign.push({ poly: state.poly.slice(), scope: $('ignScope').value, frame: state.curFrame });
        state.poly = null;
        state.ignMode = false;
        state.ignDirty = true;
        $('btnIgnDraw').textContent = 'Draw Ignore Area';
        updateButtons();
        drawCanvas();
      } else if (state.method === 'poly' && state.poly && state.poly.length >= 3) {
        const closed = state.poly.slice();
        state.poly = null;
        applySelState({ method: 'poly', poly: closed, refFrame: state.curFrame });
      }
    });

    canvas.addEventListener('mouseleave', () => {
      if (state.hoverPreview || state.hoverTarget || state.hoverGiz) {
        state.hoverPreview = null;
        state.hoverTarget = null;
        state.hoverGiz = null;
        if ($('stSurfaceTxt')) $('stSurfaceTxt').textContent = surfaceHintDefault();
        drawCanvas();
      }
      canvas.style.cursor = 'default';
    });

    window.addEventListener('mousemove', (e) => {
      if (!state.drag) {
        if (state.screen === 'screenPlace' && state.solve && OtAttach && e.target === canvas) {
          const prevKey = state.hoverGiz ? `${state.hoverGiz.mode}:${state.hoverGiz.idx ?? state.hoverGiz.rotIdx ?? state.hoverGiz.axis ?? ''}` : '';
          state.hoverGiz = !state.ignMode ? hitTestGizmo(e.clientX, e.clientY) : null;
          updateCanvasCursor(canvas);
          const nextKey = state.hoverGiz ? `${state.hoverGiz.mode}:${state.hoverGiz.idx ?? state.hoverGiz.rotIdx ?? state.hoverGiz.axis ?? ''}` : '';

          if ($('stSurfaceTxt')) {
            if (state.hoverGiz) {
              const g = state.hoverGiz;
              $('stSurfaceTxt').textContent =
                g.mode === 'rotRing' ? `Drag to rotate ${g.label}` :
                g.mode === 'corner' ? 'Drag corner to scale box' :
                g.mode === 'axis' ? `Drag along ${g.axis.toUpperCase()} axis` :
                'Drag to move target';
            } else {
              $('stSurfaceTxt').textContent = surfaceHintDefault();
            }
          }

          if (state.method === 'auto' && !state.ignMode && !state.hoverGiz) {
            const pt = canvasToSolveCoords(e);
            const tgt = OtAttach.pickTarget(state.solve, pt[0], pt[1], state.curFrame, { method: 'auto', ptUse: state.ptUse });
            const tr = tgt ? OtAttach.buildTrack(tgt, state.solve, { size: activeSlot().size }) : null;
            state.hoverTarget = tgt;
            state.hoverPreview = tr ? OtAttach.sample(tr, state.curFrame) : null;
            drawCanvas();
          } else if (prevKey !== nextKey || state.hoverPreview) {
            state.hoverPreview = null;
            state.hoverTarget = null;
            drawCanvas();
          }
        }
        return;
      }
      updateCanvasCursor(canvas);
      if (state.drag.mode === 'pan') {
        state.panX = state.drag.px + (e.clientX - state.drag.sx);
        state.panY = state.drag.py + (e.clientY - state.drag.sy);
        drawCanvas();
      } else if (state.drag.mode === 'lasso') {
        const pt = canvasToSolveCoords(e);
        const last = state.drag.lastPt;
        if (Math.hypot(pt[0] - last[0], pt[1] - last[1]) >= 3 / Math.max(1, state.zoom)) {
          state.poly.push(pt);
          state.drag.lastPt = pt;
          drawCanvas();
        }
      } else if (state.drag.mode === 'move' || state.drag.mode === 'freePlane') {
        const slot = activeSlot();
        let doffX = (e.clientX - state.drag.sx) * 0.012;
        let doffY = (e.clientY - state.drag.sy) * 0.012;
        if (state.drag.planeInv) {
          const dxCv = (e.clientX - state.drag.sx) * (state.drag.pxToCvX || 1);
          const dyCv = (e.clientY - state.drag.sy) * (state.drag.pxToCvY || 1);
          const [i00, i01, i10, i11] = state.drag.planeInv;
          doffX = i00 * dxCv + i01 * dyCv;
          doffY = i10 * dxCv + i11 * dyCv;
          const maxStep = 6;
          const mag = Math.hypot(doffX, doffY);
          if (mag > maxStep) {
            doffX = (doffX / mag) * maxStep;
            doffY = (doffY / mag) * maxStep;
          }
        }
        slot.off[0] = Math.max(-8, Math.min(8, state.drag.off0[0] + doffX));
        slot.off[1] = Math.max(-8, Math.min(8, state.drag.off0[1] + doffY));
        syncTargetToUI();
        rebuildTrack(false, false);
      } else if (state.drag.mode === 'rotRing') {
        const slot = activeSlot();
        const ri = state.drag.rotIdx;
        const dx = e.clientX - state.drag.sx;
        const dy = e.clientY - state.drag.sy;
        let delta = (ri === 0 ? -dy : dx) * 0.75;
        if (ri === 2 && state.drag.cPt) {
          const r = canvas.getBoundingClientRect();
          const curMx = (e.clientX - r.left) * (state.drag.pxToCvX || 1);
          const curMy = (e.clientY - r.top) * (state.drag.pxToCvY || 1);
          const rad0 = Math.hypot(state.drag.smx - state.drag.cPt[0], state.drag.smy - state.drag.cPt[1]);
          if (rad0 > 6) {
            const a0 = Math.atan2(state.drag.smy - state.drag.cPt[1], state.drag.smx - state.drag.cPt[0]);
            const a1 = Math.atan2(curMy - state.drag.cPt[1], curMx - state.drag.cPt[0]);
            let dAng = ((a1 - a0) * 180) / Math.PI;
            while (dAng > 180) dAng -= 360;
            while (dAng < -180) dAng += 360;
            delta = dAng;
          }
        } else if (state.drag.tan2d) {
          const [tx, ty] = state.drag.tan2d;
          const tl = Math.hypot(tx, ty);
          if (tl > 1) delta = ((dx * tx + dy * ty) / tl) * 0.85;
        }
        let nextAng = Math.round(state.drag.rot0[ri] + delta);
        while (nextAng > 180) nextAng -= 360;
        while (nextAng < -180) nextAng += 360;
        slot.rot[ri] = nextAng;
        syncTargetToUI();
        rebuildTrack(false, false);
      } else if (state.drag.mode === 'corner') {
        const cPt = state.drag.cPt;
        const r = canvas.getBoundingClientRect();
        const mx = ((e.clientX - r.left) / Math.max(1, r.width)) * canvas.width;
        const my = ((e.clientY - r.top) / Math.max(1, r.height)) * canvas.height;
        const d0 = Math.max(8, Math.hypot(state.drag.cornerPt[0] - cPt[0], state.drag.cornerPt[1] - cPt[1]));
        const d1 = Math.max(6, Math.hypot(mx - cPt[0], my - cPt[1]));
        const cap = 200;
        const slot = activeSlot();
        slot.size = Math.max(4, Math.min(cap, Math.round(state.drag.size0 * (d1 / d0))));
        syncTargetToUI();
        rebuildTrack(false, false);
      } else if (state.drag.mode === 'axis') {
        const dxCv = (e.clientX - state.drag.sx) * (state.drag.pxToCvX || 1);
        const dyCv = (e.clientY - state.drag.sy) * (state.drag.pxToCvY || 1);
        const dir = state.drag.dir2d;
        const len = Math.max(1, Math.hypot(dir[0], dir[1]));
        const projPx = (dxCv * dir[0] + dyCv * dir[1]) / len;
        const delta = projPx * (state.drag.worldPerPx || 0.015);
        const slot = activeSlot();
        const ai = state.drag.axis === 'x' ? 0 : state.drag.axis === 'y' ? 1 : 2;
        slot.off[ai] = Math.max(-8, Math.min(8, state.drag.off0[ai] + delta));
        syncTargetToUI();
        rebuildTrack(false, false);
      }
    });

    window.addEventListener('mouseup', () => {
      if (!state.drag) return;
      if (state.drag.mode === 'lasso') {
        const closed = state.poly && state.poly.length >= 3 ? state.poly.slice() : null;
        state.poly = null;
        state.drag = null;
        if (closed) applySelState({ method: 'poly', poly: closed, refFrame: state.curFrame });
        drawCanvas();
        return;
      }
      const drag = state.drag;
      const wasPan = drag.mode === 'pan';
      state.drag = null;
      state.hoverGiz = null;
      if (!wasPan && drag.off0 && drag.rot0) {
        const slot = activeSlot();
        pushXformUndo({
          off: drag.off0,
          rot: drag.rot0,
          size: drag.size0,
          smooth: slot.smooth,
          stand: !!slot.stand,
        });
      }
      updateCanvasCursor($('view'));
      drawCanvas();
      if (!wasPan) scheduleLiveUpdate();
    });
  }

  function handlePointPick(clickPt) {
    if (!state.solve || !state.solve.points || !OtAttach) return;
    const cam = state.solve.cams[state.curFrame];
    if (!cam) return;
    const near = [];
    state.solve.points.forEach((pt) => {
      if (pt.a != null && pt.b != null && (state.curFrame < pt.a || state.curFrame > pt.b)) return;
      const p3 = pt.p || pt.X;
      if (!p3) return;
      const pr = OtAttach.projectCam(cam, p3, state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
      if (pr) near.push({ id: pt.id, d: Math.hypot(pr.u - clickPt[0], pr.v - clickPt[1]) });
    });
    near.sort((a, b) => a.d - b.d);
    if (!near.length) return;

    const id = near[0].id;
    const i = state.pickedPts.indexOf(id);
    if (i >= 0) state.pickedPts.splice(i, 1);
    else state.pickedPts.push(id);
    applySelState({
      method: 'points',
      ptUse: state.ptUse,
      pointIds: state.pickedPts.slice(),
      refFrame: state.curFrame,
    });
  }

  function loadIdlePreview(sel) {
    if (!sel || !sel.mediaPath || !fs || !path) return;
    const clipKey = `${sel.mediaPath}|${sel.inSec}|${sel.durSec}`;
    if (state.thumbKey === clipKey) return;
    if (state.thumbDir && workspaces) workspaces.release(state.thumbDir);
    state.thumbKey = clipKey;
    state.thumbDir = workspaces ? workspaces.temporary() : null;
    if (!state.thumbDir) {
      window.otMediaErrors.show('Temporary preview storage is unavailable. Reopen the panel and try again.');
      return;
    }
    $('idleThumb').hidden = true;
    $('idleEmpty').hidden = false;
    const thumbFile = path.join(state.thumbDir, 'thumbnail.jpg');
    const srcStart = sel.srcInSec != null ? sel.srcInSec : (sel.inSec || 0);
    cp.execFile(
      resolveNodeBin(),
      [path.join(extRoot(), 'engine', 'cli.js'), 'thumb', '--input', sel.mediaPath, '--start', String(srcStart), '--out', thumbFile],
      { windowsHide: true, cwd: path.join(extRoot(), 'engine') },
      (err) => {
        if (state.thumbKey !== clipKey) return;
        if (err || !fs.existsSync(thumbFile)) {
          workspaces.release(state.thumbDir);
          state.thumbDir = null;
          if (state.screen === 'screenIdle' && !state.busy) {
            window.otMediaErrors.show('Preview unavailable. Check that the source file is online and FFmpeg is installed, then click Load Clip.');
          }
          log('Preview failed: ' + (err ? err.message : 'No thumbnail created'));
          return;
        }
        if (state.thumbKey === clipKey) {
          $('idleThumb').src = 'file:///' + thumbFile.replace(/\\/g, '/');
          $('idleThumb').hidden = false;
          $('idleEmpty').hidden = true;
        }
      }
    );
  }

  async function pollPremiere(forceLoad = false) {
    if (state.screen === 'screen2' || state.screen === 'screenWork' || state.busy || state.child) return;
    if (!forceLoad && state.polling) return;
    state.polling = true;
    try {
      const sel = await evalHost(`OT_getSelection(${forceLoad ? 'true' : 'false'})`, 5000);
      state.hostOk = true;

      if (state.screen === 'screenIdle') {
        if (sel && sel.ok && !sel.none) {
          state.sel = sel;
          $('clipTrackBadge').textContent = `V${sel.track + 1}`;
          $('clipTrackBadge').hidden = false;
          $('bgName').parentElement.hidden = false;
          $('bgName').textContent = sel.name;
          $('bgMeta').textContent = `${sel.durSec.toFixed(1)}s · ${sel.fps.toFixed(2)} fps` + (sel.fromPlayhead ? ' · At playhead' : '');
          loadIdlePreview(sel);
        } else {
          state.sel = null;
          if (state.thumbDir && workspaces) workspaces.release(state.thumbDir);
          state.thumbDir = null;
          state.thumbKey = null;
          $('clipTrackBadge').hidden = true;
          $('idleThumb').hidden = true;
          $('idleEmpty').hidden = false;
          $('bgName').parentElement.hidden = true;
          $('bgMeta').textContent = 'Click a clip on Premiere timeline or move playhead over one and press Load Clip';
        }
        updateButtons();
      } else if (state.screen === 'screenPlace' && sel && sel.ok && !sel.none) {
        const isBg = state.bg && sel.track === state.bg.track && sel.clip === state.bg.clip;
        if (!isBg) {
          const sk = layerKey(sel);
          if (forceLoad || sk !== state.lastSelKey) {
            state.lastSelKey = sk;
            const matchIdx = state.tracks.findIndex((tr) => tr.layer && layerKey(tr.layer) === sk);
            if (matchIdx >= 0) {
              selectTargetSlot(matchIdx);
            } else {
              if (!state.layers.some((l) => layerKey(l) === sk)) {
                await refreshLayers();
              }
              const listed = state.layers.find((l) => layerKey(l) === sk) || sel;
              await chooseLayer(listed);
            }
          }
        } else if (forceLoad) {
          state.sel = sel;
          showScreen('screenIdle');
          $('bgName').parentElement.hidden = false;
          $('bgName').textContent = sel.name;
          $('bgMeta').textContent = `${sel.durSec.toFixed(1)}s · ${sel.fps.toFixed(2)} fps`;
          loadIdlePreview(sel);
          updateButtons();
        }
      } else if (forceLoad && sel && sel.none) {
        window.otMediaErrors.show('Select a video clip in the Premiere timeline.');
      }
    } catch (error) {
      if (state.hostOk || forceLoad) log('Selection failed: ' + error.message);
      state.hostOk = false;
      if (forceLoad && state.screen === 'screenIdle') {
        window.otMediaErrors.show('Could not load the selection. Open a sequence and select a video clip.');
      }
    } finally {
      state.polling = false;
    }
  }

  function installExtensionGuards() {
    // Disable Chromium right-click menu (Back/Forward/Print/View source) everywhere
    const blockContext = (e) => {
      e.preventDefault();
      e.stopPropagation();
      return false;
    };
    window.addEventListener('contextmenu', blockContext, true);
    document.addEventListener('contextmenu', blockContext, true);

    // Block dragging/dropping external files, text, HTML, or URLs into the panel
    const blockDragDrop = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.dataTransfer) {
        try {
          e.dataTransfer.effectAllowed = 'none';
          e.dataTransfer.dropEffect = 'none';
        } catch (_) {}
      }
      return false;
    };
    ['dragenter', 'dragover', 'drop', 'dragstart'].forEach((evt) => {
      window.addEventListener(evt, blockDragDrop, true);
      document.addEventListener(evt, blockDragDrop, true);
    });

    // Block browser print / view-source / save / open / history navigation shortcuts
    window.addEventListener('keydown', (e) => {
      const k = (e.key || '').toLowerCase();
      if ((e.ctrlKey || e.metaKey) && (k === 'u' || k === 'p' || k === 's' || k === 'o' || k === 'r')) {
        e.preventDefault();
        e.stopPropagation();
      } else if (e.key === 'F5' || (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight'))) {
        e.preventDefault();
        e.stopPropagation();
      }
    }, true);
  }

  async function boot() {
    installExtensionGuards();
    wireUI();
    const prefs = window.otPreferences;
    prefs.bindFields(['lensSearch', 'showPts', 'liveUpd', 'safeTransform', 'shadowOn', 'shadowMode', 'shadowOp',
      'ignScope', 'placeMode', 'timeBase', 'hideBehindCam']);
    for (const [id, key] of Object.entries({
      qPills: 'q', gizmoSeg: 'giz', methodPills: 'm',
    })) {
      const saved = prefs.get(id);
      const button = Array.from($(id).querySelectorAll('button')).find((b) => b.dataset[key] === saved);
      if (button && typeof button.onclick === 'function') {
        try { button.onclick(); }
        catch (error) { log('Could not restore ' + id + ': ' + error.message); }
      }
    }
    try {
      tracker2Panel = window.initTracker2D({nodeReq,fs, path, os, cp, evalHost, extRoot, resolveNodeBin, log});
    } catch (error) {
      log('Tracker 2D initialization failed: ' + error.message);
      window.otMediaErrors.show('Tracker 2D could not start. Reopen the panel to retry.');
      $('load2').disabled = true;
    }
    if (prefs.get('trackerMode') === '2d') $('mode2').click();
    applyLayoutClass();
    if (OtTour) OtTour.init();
    log('openTracker CEP panel initialized.');
    try {
      const ping = await evalHost('OT_ping()', 3000);
      if (ping && ping.ok) {
        log(`Connected to Premiere Pro ${ping.appVersion || ''}`);
      }
    } catch (_) {
      log('Premiere host not connected (standalone preview).');
    }
    window.otCanReload = () => !state.busy && !state.child && !state.sel && !state.bg &&
      (state.screen === 'screenIdle' || state.screen === 'screen2') &&
      (!tracker2Panel || !tracker2Panel.hasWork());
    // Only offer the optional camera solver if the local environment exists.
    if(fs && path && process.env.APPDATA)
      $('solverOptions3').hidden=!fs.existsSync(path.join(process.env.APPDATA,'openTracker','engines-v1','Scripts','python.exe'));
    $('solver3').onchange=()=>{
      $('solverOptions3').querySelector('summary').textContent=$('solver3').value==='colmap'?'Solver options · COLMAP':'Solver options';
      $('lensSearch').disabled=$('solver3').value==='colmap';
    };
  }

  window.addEventListener('beforeunload', () => {
    if (state.child) { try { state.child.kill(); } catch (_) {} }
    if (workspaces) workspaces.close(resolveNodeBin());
  });

  document.addEventListener('DOMContentLoaded', boot);
})();
