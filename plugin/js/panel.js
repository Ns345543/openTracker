(function () {
  'use strict';

  const nodeReq =
    (typeof window.cep_node === 'object' && window.cep_node && window.cep_node.require) ||
    (typeof window.require === 'function' ? window.require : null);

  const fs = nodeReq ? nodeReq('fs') : null;
  const path = nodeReq ? nodeReq('path') : null;
  const os = nodeReq ? nodeReq('os') : null;
  const crypto = nodeReq ? nodeReq('crypto') : null;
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

  function appDataCacheRoot() {
    if (!os || !path) return null;
    if (process.platform === 'win32') {
      return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'openTracker', 'cache');
    }
    if (process.platform === 'darwin') {
      return path.join(os.homedir(), 'Library', 'Caches', 'openTracker');
    }
    return path.join(os.homedir(), '.cache', 'openTracker');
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
    contentCache: {},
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
    skipAutoCacheKey: null,
    thumbKey: null,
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
        // Keep the view switch explicit in CEP's embedded Chromium, where
        // stale flex/layout state can otherwise leave a newly active screen hidden.
        el.style.display = active ? 'flex' : 'none';
      }
    });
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
      if (prefs) prefs.set('trackerMode', '2d');
      if (tracker2Panel) {
        try { tracker2Panel.pollSelection(); }
        catch (error) { log(`Tracker 2D selection check failed: ${error.message}`); }
      }
      return;
    }
    if (state.screen === 'screen2' && tracker2Panel && tracker2Panel.busy()) return;
    showScreen(last3DScreen);
    if (last3DScreen === 'screenPlace') schedulePreviewDraw();
    if (prefs) prefs.set('trackerMode', '3d');
  }, true);

  function pruneOldCache(cacheRoot) {
    if (!fs || !path || !cacheRoot || !fs.existsSync(cacheRoot)) return;
    const cutoff = Date.now() - 14 * 86400 * 1000;
    try {
      for (const entry of fs.readdirSync(cacheRoot)) {
        const full = path.join(cacheRoot, entry);
        const st = fs.statSync(full);
        if (st.isDirectory() && st.mtimeMs < cutoff) {
          fs.rmSync(full, { recursive: true, force: true });
        }
      }
    } catch (_) {}
  }

  function computeCacheDir(clip, width, lens) {
    const cacheRoot = appDataCacheRoot();
    if (!cacheRoot || !crypto || !fs) return null;
    fs.mkdirSync(cacheRoot, { recursive: true });
    pruneOldCache(cacheRoot);

    let size = 0, mtime = 0;
    try {
      const st = fs.statSync(clip.mediaPath);
      size = st.size;
      mtime = Math.round(st.mtimeMs);
    } catch (_) {}

    const raw = [
      clip.mediaPath,
      size,
      mtime,
      (clip.inSec || 0).toFixed(3),
      (clip.durSec || 0).toFixed(3),
      (clip.fps || 30).toFixed(3),
      width,
      lens ? 1 : 0,
      'v2',
    ].join('|');
    const hash = crypto.createHash('md5').update(raw).digest('hex').slice(0, 16);
    return path.join(cacheRoot, hash);
  }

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

  function drawLivePreview(frameNum, pts) {
    const cv = $('liveCv');
    const img = $('liveImg');
    const wait = $('liveWait');
    if (!cv) return;
    if (state.prevDir && fs && path) {
      const idx = Math.max(0, (frameNum || 1) - 1);
      const p = path.join(state.prevDir, `p${String(idx).padStart(5, '0')}.jpg`);
      if (fs.existsSync(p) && img) {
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
    for (let i = 0; i < pts.length; i++) {
      const x = pts[i][0] * cv.width;
      const y = pts[i][1] * cv.height;
      ctx.beginPath();
      ctx.moveTo(x - 4, y);
      ctx.lineTo(x + 4, y);
      ctx.moveTo(x, y - 4);
      ctx.lineTo(x, y + 4);
      ctx.stroke();
    }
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

  function renderTargetsBar() {
    const bar = $('targetsBar');
    if (!bar) return;
    bar.innerHTML = '';
    state.tracks.forEach((tr, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ttab' + (idx === state.active ? ' active' : '') + (tr.attached ? ' attached' : '');
      btn.textContent = tr.name;
      btn.onclick = () => selectTargetSlot(idx);
      bar.appendChild(btn);
    });
    if (state.tracks.length < 6) {
      const addBtn = document.createElement('button');
      addBtn.type = 'button';
      addBtn.className = 'ttab';
      addBtn.textContent = '+ Target';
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
        txt.textContent = `3D Plane (${slot.target.inliers || 0} pts)`;
      } else if (slot.target.depthMeasured) {
        txt.textContent = 'Placed (depth measured)';
      } else {
        txt.textContent = 'Depth target placed';
      }
    }
    updateButtons();
    drawCanvas();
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
        { kind: 'point', method: 'auto', depthMeasured: true }
      );
    } else if (selState.click) {
      tgt = OtAttach.pickTarget(state.solve, selState.click[0], selState.click[1], selState.refFrame, {
        method: selState.method,
        ptUse: state.ptUse,
      });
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
    if (selState.method === 'auto' && tgt && tgt.kind !== 'plane' && !selState.z && !selState.zTried) {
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
        canvas.style.cursor = angleResizeCursor(active.dir2d[0], active.dir2d[1]);
        return;
      }
      if (active.mode === 'move' || active.mode === 'freePlane') {
        canvas.style.cursor = 'move';
        return;
      }
    }
    canvas.style.cursor = state.ignMode || state.method === 'poly' ? 'crosshair' : 'default';
  }

  function surfaceHintDefault() {
    const slot = activeSlot();
    if (!slot.target) return 'Click anywhere on shot to place target';
    if (slot.target.kind === 'plane') return `3D Plane (${slot.target.inliers || 0} pts)`;
    return slot.target.depthMeasured ? 'Placed (depth measured)' : 'Depth target placed';
  }

  function hitTestGizmo(clientX, clientY) {
    const slot = activeSlot();
    if (!slot.track || !state.solve || !OtAttach) return null;
    const fr = OtAttach.sample(slot.track, state.curFrame);
    if (!fr || fr.cx == null) return null;
    const canvas = $('view');
    const r = canvas.getBoundingClientRect();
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
        if (Math.hypot(mx - kPt[0], my - kPt[1]) < 14) {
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
      for (const rg of rings) {
        const poly = ringPoints2D(slot.track.worldOrigin, rg.vecA, rg.vecB, gR, cam);
        for (let i = 0; i < poly.length; i++) {
          if (Math.hypot(mx - poly[i][0], my - poly[i][1]) < 11) {
            return { mode: 'rotRing', rotIdx: rg.rotIdx, label: rg.label, cPt };
          }
        }
      }
    } else if (state.gizmo === 'move' && cam) {
      const axes = [
        { axis: 'x', vec: slot.track.basis.u },
        { axis: 'y', vec: slot.track.basis.v },
        { axis: 'z', vec: slot.track.basis.n },
      ];
      for (const a of axes) {
        const tipW = [
          slot.track.worldOrigin[0] + a.vec[0] * gR,
          slot.track.worldOrigin[1] + a.vec[1] * gR,
          slot.track.worldOrigin[2] + a.vec[2] * gR,
        ];
        const pr = OtAttach.projectCam(cam, tipW, state.solve.f, state.solve.cx, state.solve.cy, state.solve.k1 || 0);
        if (!pr) continue;
        const tPt = solveToCanvasCoords(pr.u, pr.v);
        if (Math.hypot(mx - tPt[0], my - tPt[1]) < 16) {
          return { mode: 'axis', axis: a.axis, dir2d: [tPt[0] - cPt[0], tPt[1] - cPt[1]] };
        }
      }
    }

    if (Math.hypot(mx - cPt[0], my - cPt[1]) < 20) {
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
          } else {
            const scaleMul = state.gizmo === 'free' ? 0.52 : 1.0;
            const len = gR * scaleMul;
            [
              { vec: tr.track.basis.u, color: '#f87171', label: 'X', ax: 'x' },
              { vec: tr.track.basis.v, color: '#4ade80', label: 'Y', ax: 'y' },
              { vec: tr.track.basis.n, color: '#60a5fa', label: 'Z', ax: 'z' },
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
              ctx.strokeStyle = isHov ? '#fde047' : a.color;
              ctx.fillStyle = isHov ? '#fde047' : a.color;
              ctx.lineWidth = (isHov ? 3.4 : (state.gizmo === 'free' ? 1.6 : 2.2)) / state.zoom;
              ctx.beginPath();
              ctx.moveTo(cx, cy);
              ctx.lineTo(tx, ty);
              ctx.stroke();

              const ang = Math.atan2(ty - cy, tx - cx);
              const ah = (isHov ? 8.5 : (state.gizmo === 'free' ? 5 : 7)) / state.zoom;
              ctx.beginPath();
              ctx.moveTo(tx, ty);
              ctx.lineTo(tx - ah * Math.cos(ang - 0.45), ty - ah * Math.sin(ang - 0.45));
              ctx.lineTo(tx - ah * Math.cos(ang + 0.45), ty - ah * Math.sin(ang + 0.45));
              ctx.closePath();
              ctx.fill();

              if (state.gizmo === 'move') {
                ctx.font = `bold ${Math.max(9, Math.round(11 / state.zoom))}px sans-serif`;
                ctx.fillText(a.label, tx + 5 / state.zoom, ty + 3 / state.zoom);
              }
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
        state.layers = (res.layers || []).sort((a, b) => b.track - a.track || a.startSec - b.startSec);
        if (!state.layer) {
          const above = state.layers.filter((l) => l.above);
          if (above.length) await chooseLayer(above[0]);
        }
        renderLayerSelector();
        updateButtons();
      }
    } catch (e) {
      log(`layers: ${e.message}`);
    }
  }

  async function chooseLayer(layer) {
    state.layer = layer || null;
    activeSlot().layer = state.layer;
    if (!layer) {
      updateButtons();
      return;
    }
    try {
      const info = await evalHost(`OT_getLayerInfo(${layer.track}, ${layer.clip})`, 8000);
      if (info && info.ok) {
        layer.nw = info.nw;
        layer.nh = info.nh;
        layer.info = info;
        document.querySelectorAll('#kindSeg .seg').forEach((b) => {
          b.classList.toggle('active', b.dataset.k === (window.otPreferences.get('kindSeg') || info.kind));
        });
        document.querySelectorAll('#modeSeg .seg').forEach((b) => {
          const preferredMode = window.otPreferences.get('modeSeg');
          b.classList.toggle('active', b.dataset.mode === (preferredMode || (info.kind === 'text' ? 'stick' : 'plane')));
        });
        if (activeSlot().target) rebuildTrack(false, false);
      }
    } catch (e) {
      log(`layer info: ${e.message}`);
    }
    renderLayerSelector();
    updateButtons();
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

  function runAnalyze(forceRetrack = false) {
    return startAnalysis(forceRetrack).catch(analysisStartFailed);
  }

  async function startAnalysis(forceRetrack) {
    if (!state.sel || state.busy) return;
    const clip = state.sel;
    const issue = window.otMediaErrors.sourceIssue(clip);
    if (issue) {
      window.otMediaErrors.show(issue);
      return;
    }

    const quality = parseInt($('quality').value, 10) || 960;
    const lens = $('lensSearch').checked;
    const cacheDir = computeCacheDir(clip, quality, lens);
    const workDir = cacheDir || path.join(os.tmpdir(), 'opentracker-' + Date.now());
    const solveFile = path.join(workDir, 'solve.json');
    const prevDir = path.join(workDir, 'prev');

    if (!forceRetrack && cacheDir && fs.existsSync(solveFile) && fs.existsSync(prevDir)) {
      try {
        const cached = JSON.parse(fs.readFileSync(solveFile, 'utf8'));
        if (cached && cached.ok && cached.cams && cached.cams.length) {
          log(`Cache hit: ${workDir}`);
          enterPlaceScreen(clip, cached, workDir, prevDir);
          return;
        }
      } catch (_) {}
    }

    fs.mkdirSync(workDir, { recursive: true });
    state.busy = true;
    state.bg = clip;
    state.workDir = workDir;
    state.prevDir = prevDir;
    showScreen('screenWork');
    $('wTitle').textContent = 'Analyzing footage';
    $('wFrames').textContent = clip.name;
    $('wPct').textContent = '0%';
    setAnalysisProgress(2);
    if ($('liveImg')) $('liveImg').hidden = true;
    if ($('liveWait')) $('liveWait').hidden = false;

    const startTime = Date.now();
    const srcStart = clip.srcInSec != null ? clip.srcInSec : (clip.inSec || 0);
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
    if (lens) args.push('--lens');

    log(`Spawning CLI analyze (${quality}p, lens=${lens})`);
    const child = cp.spawn(resolveNodeBin(), args, {
      windowsHide: true,
      cwd: path.join(extRoot(), 'engine'),
    });
    state.child = child;
    child.once('error', (error) => {
      if (state.child === child) analysisStartFailed(error);
    });

    let buf = '';
    let lastJson = null;
    child.stdout.on('data', (chunk) => {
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
              drawLivePreview(msg.frame, msg.pts);
            }
            if (msg.stage === 'solve') $('wTitle').textContent = 'Solving 3D camera';
            if (msg.stage === 'lens') {
              $('wTitle').textContent = msg.msg || 'Optimizing camera solve';
              $('wFrames').textContent = 'Comparing camera solutions';
            }
            if (msg.pct != null) {
              setAnalysisProgress(Math.max(2, msg.pct));
              $('wPct').textContent = `${msg.pct}%`;
              const elapsed = (Date.now() - startTime) / 1000;
              $('wTime').textContent = `${elapsed.toFixed(0)}s`;
              if (msg.pct > 5) {
                const eta = Math.max(0, elapsed * ((100 - msg.pct) / msg.pct));
                $('wEta').textContent = `~${eta.toFixed(0)}s left`;
              }
            }
            if (msg.frames) {
              $('wFrames').textContent = msg.frame ? `Frame ${msg.frame} / ${msg.frames}` : `${msg.frames} frames`;
            }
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
      if (code !== 0 && (!lastJson || !lastJson.ok)) {
        showScreen('screenIdle');
        const details = (lastJson && lastJson.error) || stderr.trim();
        window.otMediaErrors.show(window.otMediaErrors.brief(details, 'Could not analyze the video. Try another clip.'));
        log(`Analyze failed: ${details || code}`);
        updateButtons();
        return;
      }
      try {
        const solve = JSON.parse(fs.readFileSync(solveFile, 'utf8'));
        if (!solve || !solve.ok) throw new Error((solve && solve.error) || 'Empty camera solve');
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
    enterPlaceScreen(state.bg, solve, state.workDir, state.prevDir);
  }

  function enterPlaceScreen(clip, solve, workDir, prevDir) {
    state.bg = clip;
    state.solve = solve;
    state.workDir = workDir;
    state.prevDir = prevDir;
    state.imgCache = new Map();
    state.curFrame = state.requestedFrame = 0;
    const canvas = $('view');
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
    if (activeSlot().selState) applySelState(activeSlot().selState, false);
    else drawCanvas();
    updateButtons();
    log(`Solve loaded: ${solve.frames} frames, ${solve.points ? solve.points.length : 0} pts, RMS ${(solve.stats?.rms || 0).toFixed(2)}px`);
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

  async function attachLayer() {
    const slot = activeSlot();
    if (!slot.track || !state.layer || state.busy || !OtLogic) return;
    state.busy = true;
    updateButtons();

    try {
      const layer = state.layer;
      const lk = layerKey(layer);

      // Neutralize earlier attach keys before re-measuring or computing keyframes
      const tState = await evalHost(`OT_tetherState(${layer.track}, ${layer.clip})`, 10000).catch(() => null);
      if (tState && tState.ok && tState.dirty) {
        state.snapN += 1;
        const preSnap = path.join(state.workDir, `presnap-${state.snapN}.json`);
        await evalHost(`OT_snapshot(${layer.track}, ${layer.clip}, ${JSON.stringify(preSnap)})`, 20000).catch(() => {});
        await evalHost(`OT_neutralize(${layer.track}, ${layer.clip})`, 25000);
      }

      const [info, cInfo] = await Promise.all([
        evalHost(`OT_getLayerInfo(${layer.track}, ${layer.clip})`, 10000),
        evalHost(`OT_clipInfo(${layer.track}, ${layer.clip})`, 10000),
      ]);
      if (!info || !info.ok) throw new Error((info && info.error) || 'Failed to read layer properties.');
      if (info.mask) {
        throw new Error('This clip has an Opacity Mask. Nest the clip first, then attach the Nest.');
      }

      if (!state.origMotion[lk]) {
        state.origMotion[lk] = info.motion;
      }
      const cleanMotion = state.origMotion[lk] || info.motion;

      const seqW = info.seq.w;
      const seqH = info.seq.h;
      const seqFps = info.seq.fps || state.solve.fps || 30;
      const kind = document.querySelector('#kindSeg .seg.active')?.dataset.k || 'graphic';
      const mode = document.querySelector('#modeSeg .seg.active')?.dataset.mode || 'plane';
      const placeMode = $('placeMode').value || 'box';
      const timeBase = $('timeBase').value || 'source';

      const bgStart = state.bg.startSec || 0;
      const bgEnd = state.bg.endSec != null ? state.bg.endSec : bgStart + (state.solve.frames / (state.solve.fps || 30));
      const lStart = (cInfo && cInfo.ok ? cInfo.startSec : info.startSec) || 0;
      const lEnd = (cInfo && cInfo.ok ? cInfo.endSec : info.endSec) || bgEnd;
      const lIn = (cInfo && cInfo.ok ? cInfo.inSec : info.inSec) || 0;
      const ovStart = Math.max(bgStart, lStart);
      const ovEnd = Math.min(bgEnd, lEnd);
      const ovIn = lIn + Math.max(0, ovStart - lStart);
      const refPos = typeof info.playhead === 'number'
        ? Math.max(0, Math.min(state.solve.frames - 1, (info.playhead - bgStart) * (state.solve.fps || 30)))
        : (slot.target.refFrame || 0);

      let content = null;
      if (kind === 'text' || (info.cropv && info.cropv.some((v) => v > 0))) {
        content = await measureLayerContent(layer);
      }

      const framing = await detectBgFraming();
      const keyOpts = {
        seqW,
        seqH,
        seqFps,
        analysisFps: state.solve.fps || seqFps,
        bgStart,
        ovStart: ovEnd > ovStart ? ovStart : bgStart,
        ovEnd: ovEnd > ovStart ? ovEnd : bgEnd,
        ovIn,
        refPos,
        timeBase,
        clipStartSec: bgStart,
        mediaOffsetSec: ovIn,
        motion: cleanMotion,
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
        keys = keys.map((k) => {
          const nk = { ...k };
          if (nk.c) nk.c = nk.c.map((v, i) => (i % 2 === 0 ? framing.ox + v * framing.sx : framing.oy + v * framing.sy));
          if (nk.pos) nk.pos = [framing.ox + nk.pos[0] * framing.sx, framing.oy + nk.pos[1] * framing.sy];
          if (typeof nk.scale === 'number') nk.scale *= framing.sx;
          return nk;
        });
      }

      state.snapN += 1;
      const snapPath = path.join(state.workDir, `snap-${state.snapN}.json`);
      await evalHost(`OT_snapshot(${layer.track}, ${layer.clip}, ${JSON.stringify(snapPath)})`, 15000);

      const payloadPath = path.join(state.workDir, `payload-${state.snapN}.json`);
      fs.writeFileSync(
        payloadPath,
        JSON.stringify({
          track: layer.track,
          clip: layer.clip,
          mode,
          keys,
          anchor,
          c1,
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

      const shadowOn = $('shadowOn').checked;
      if (shadowOn || state.shadowed[lk]) {
        const sKeys = shadowOn
          ? OtLogic.makeShadowKeys(slot.track, state.solve, keyOpts, keys, {
              ground: $('shadowMode').value === 'ground',
              frac: 0.05,
            })
          : [];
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

      state.undo.push({ k: 'att', track: layer.track, clip: layer.clip, name: layer.name, mode, snap: snapPath, payload: payloadPath });
      if (state.undo.length > 60) state.undo.shift();
      state.redo = [];

      slot.attached = layer.name;
      renderTargetsBar();
      if (noteExtra) log(`Attach note:${noteExtra}`);
    } catch (e) {
      window.otMediaErrors.show(e.message);
      log(`Attach error: ${e.message}`);
    }
    state.busy = false;
    updateButtons();
  }

  async function doUndo() {
    if (state.poly && state.poly.length) {
      state.poly.pop();
      if (!state.poly.length) state.poly = null;
      updateButtons();
      drawCanvas();
      return;
    }
    if (!state.undo.length || state.busy) return;
    const item = state.undo.pop();
    if (item.k === 'att') {
      state.busy = true;
      updateButtons();
      try {
        await evalHost(`OT_restore(${JSON.stringify(item.snap)})`, 30000);
        state.redo.push(item);
        activeSlot().attached = null;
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
    if (!state.redo.length || state.busy) return;
    const item = state.redo.pop();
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
    if (!tracksPrefix) return;
    const ignPath = path.join(state.workDir, 'ignore.json');
    const outPath = path.join(state.workDir, 'solve.json');
    fs.writeFileSync(ignPath, JSON.stringify(state.ign));

    state.busy = true;
    state.resolving = true;
    showScreen('screenWork');
    $('wTitle').textContent = 'Recalculating 3D camera';
    $('wFrames').textContent = `Ignoring ${state.ign.length} mask area(s)`;
    setAnalysisProgress(10);

    const ch = cp.spawn(
      resolveNodeBin(),
      [
        path.join(extRoot(), 'engine', 'cli.js'),
        'resolve',
        '--tracks', tracksPrefix,
        '--ignore', ignPath,
        '--out', outPath,
      ],
      { windowsHide: true, cwd: path.join(extRoot(), 'engine') }
    );
    state.child = ch;
    ch.stdout.on('data', (d) => {
      d.toString('utf8').split('\n').forEach((line) => {
        try {
          const m = JSON.parse(line);
          if (m.pct != null) {
            setAnalysisProgress(m.pct);
            $('wPct').textContent = `${m.pct}%`;
          }
        } catch (_) {}
      });
    });
    ch.on('close', (code) => {
      if (state.child !== ch) return;
      state.busy = false;
      state.resolving = false;
      state.child = null;
      if (code === 0 && fs.existsSync(outPath)) {
        state.solve = JSON.parse(fs.readFileSync(outPath, 'utf8'));
        state.ignDirty = false;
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
        $('qualityWidth').textContent = btn.textContent + ' · ' + btn.dataset.q + ' px';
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
        $('ptUseRow').hidden = state.method !== 'auto' && state.method !== 'points';
        drawCanvas();
      };
    });

    document.querySelectorAll('#ptUseRow .chip').forEach((btn) => {
      btn.onclick = () => {
        document.querySelectorAll('#ptUseRow .chip').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        state.ptUse = btn.dataset.pt;
        window.otPreferences.set('ptUseRow', state.ptUse);
        state.pickedPts = [];
        if (activeSlot().selState && state.method === 'auto') {
          applySelState(activeSlot().selState, false);
        }
        drawCanvas();
      };
    });

    document.querySelectorAll('#kindSeg .seg, #modeSeg .seg').forEach((btn) => {
      btn.onclick = () => {
        btn.parentElement.querySelectorAll('.seg').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        window.otPreferences.set(btn.parentElement.id, btn.dataset.k || btn.dataset.mode);
      };
    });

    $('btnTrack').onclick = () => runAnalyze(false);
    const forceClipRefresh = async () => {
      state.thumbKey = null;
      state.lastSelKey = null;
      await pollPremiere(true);
      if (state.screen === 'screenPlace') await refreshLayers();
    };
    if ($('btnRefreshClip')) $('btnRefreshClip').onclick = forceClipRefresh;
    if ($('btnReanalyse')) $('btnReanalyse').onclick = () => runAnalyze(true);
    $('btnCancel').onclick = () => {
      if (state.child) { try { state.child.kill(); } catch (_) {} }
      state.child = null;
      state.retrack = null;
      state.busy = false;
      showScreen(state.resolving ? 'screenPlace' : 'screenIdle');
      state.resolving = false;
      updateButtons();
    };
    $('btnBackIdle').onclick = () => {
      state.skipAutoCacheKey = state.bg ? `${state.bg.mediaPath}|${state.bg.inSec}|${state.bg.durSec}` : null;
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

    wireScrubNumeric($('pxN'), (v) => { activeSlot().off[0] = v; rebuildTrack(false, false); });
    wireScrubNumeric($('pyN'), (v) => { activeSlot().off[1] = v; rebuildTrack(false, false); });
    wireScrubNumeric($('pzN'), (v) => { activeSlot().off[2] = v; rebuildTrack(false, false); });
    wireScrubNumeric($('rxN'), (v) => { activeSlot().rot[0] = v; rebuildTrack(false, false); });
    wireScrubNumeric($('ryN'), (v) => { activeSlot().rot[1] = v; rebuildTrack(false, false); });
    wireScrubNumeric($('spinN'), (v) => { activeSlot().rot[2] = v; rebuildTrack(false, false); });

    $('size').oninput = (e) => {
      activeSlot().size = parseFloat(e.target.value) || 28;
      $('sizeN').value = Math.round(activeSlot().size);
      rebuildTrack(false, true);
    };
    $('sizeN').onchange = (e) => {
      const cap = $('sizeFree').checked ? 200 : 100;
      activeSlot().size = Math.max(4, Math.min(cap, parseFloat(e.target.value) || 28));
      $('size').value = activeSlot().size;
      rebuildTrack(false, true);
    };
    $('sizeN').addEventListener('wheel', (e) => {
      e.preventDefault();
      const cap = $('sizeFree').checked ? 200 : 100;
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

    $('sizeFree').onchange = (e) => { $('size').max = e.target.checked ? '200' : '100'; };
    $('btnSizeMax').onclick = () => {
      const slot = activeSlot();
      if (!slot.target || !state.solve || !OtAttach) return;
      const cap = $('sizeFree').checked ? 200 : 100;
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
      state.poly = null;
      state.pickedPts = [];
      applySelState(null, true);
    };

    $('btnRefreshLayers').onclick = refreshLayers;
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
      document.querySelector('#qPills [data-q="' + $('rtQuality').value + '"]').click();
      state.retrack = { oldW: state.solve.width, oldH: state.solve.height };
      state.sel = state.bg;
      runAnalyze(true);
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
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      if (state.screen !== 'screenPlace') return;
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === 'z') {
        e.preventDefault();
        if (e.shiftKey) doRedo();
        else doUndo();
      } else if ((e.ctrlKey || e.metaKey) && k === 'y') {
        e.preventDefault();
        doRedo();
      } else if (k === 'w') {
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
      if (!state.solve || !OtAttach) return;
      if (e.button === 1 || e.shiftKey) {
        state.drag = { mode: 'pan', sx: e.clientX, sy: e.clientY, px: state.panX, py: state.panY };
        return;
      }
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
        state.drag = { ...giz, sx: e.clientX, sy: e.clientY, off0: slot.off.slice(), rot0: slot.rot.slice(), size0: slot.size };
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
        const dx = (e.clientX - state.drag.sx) * 0.014;
        const dy = (e.clientY - state.drag.sy) * 0.014;
        const slot = activeSlot();
        slot.off[0] = Math.max(-8, Math.min(8, state.drag.off0[0] + dx));
        slot.off[1] = Math.max(-8, Math.min(8, state.drag.off0[1] + dy));
        syncTargetToUI();
        rebuildTrack(false, false);
      } else if (state.drag.mode === 'rotRing') {
        const delta = (e.clientX - state.drag.sx) * 0.6;
        const slot = activeSlot();
        const ri = state.drag.rotIdx;
        const lim = ri === 2 ? 180 : 90;
        slot.rot[ri] = Math.max(-lim, Math.min(lim, Math.round(state.drag.rot0[ri] + delta)));
        syncTargetToUI();
        rebuildTrack(false, false);
      } else if (state.drag.mode === 'corner') {
        const cPt = state.drag.cPt;
        const r = canvas.getBoundingClientRect();
        const mx = ((e.clientX - r.left) / Math.max(1, r.width)) * canvas.width;
        const my = ((e.clientY - r.top) / Math.max(1, r.height)) * canvas.height;
        const d0 = Math.max(8, Math.hypot(state.drag.cornerPt[0] - cPt[0], state.drag.cornerPt[1] - cPt[1]));
        const d1 = Math.max(6, Math.hypot(mx - cPt[0], my - cPt[1]));
        const cap = $('sizeFree').checked ? 200 : 100;
        const slot = activeSlot();
        slot.size = Math.max(4, Math.min(cap, Math.round(state.drag.size0 * (d1 / d0))));
        syncTargetToUI();
        rebuildTrack(false, false);
      } else if (state.drag.mode === 'axis') {
        const dx = e.clientX - state.drag.sx;
        const dy = e.clientY - state.drag.sy;
        const dir = state.drag.dir2d;
        const len = Math.max(1, Math.hypot(dir[0], dir[1]));
        const delta = ((dx * dir[0] + dy * dir[1]) / len) * 0.015;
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
      state.drag = null;
      state.hoverGiz = null;
      updateCanvasCursor($('view'));
      drawCanvas();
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

    if (state.ptUse === 'one') {
      state.pickedPts = [near[0].id];
    } else if (state.ptUse === 'surface') {
      state.pickedPts = near.slice(0, 6).map((x) => x.id);
    } else if (state.ptUse === 'area') {
      state.pickedPts = near.filter((x) => x.d < 140).slice(0, 18).map((x) => x.id);
      if (!state.pickedPts.length) state.pickedPts = [near[0].id];
    } else {
      const id = near[0].id;
      const i = state.pickedPts.indexOf(id);
      if (i >= 0) state.pickedPts.splice(i, 1);
      else state.pickedPts.push(id);
    }
    applySelState({
      method: 'points',
      ptUse: state.ptUse,
      pointIds: state.pickedPts.slice(),
      refFrame: state.curFrame,
    });
  }

  function loadIdlePreviewAndCache(sel) {
    if (!sel || !sel.mediaPath || !fs || !path) return;
    const quality = parseInt($('quality').value, 10) || 960;
    const lens = $('lensSearch').checked;
    const cacheDir = computeCacheDir(sel, quality, lens);
    const solveFile = cacheDir ? path.join(cacheDir, 'solve.json') : null;
    const prevDir = cacheDir ? path.join(cacheDir, 'prev') : null;
    const clipKey = `${sel.mediaPath}|${sel.inSec}|${sel.durSec}`;

    if (solveFile && prevDir && fs.existsSync(solveFile) && fs.existsSync(prevDir)) {
      $('cacheHint').hidden = false;
      if (state.skipAutoCacheKey !== clipKey) {
        try {
          const cached = JSON.parse(fs.readFileSync(solveFile, 'utf8'));
          if (cached && cached.ok && cached.cams && cached.cams.length) {
            enterPlaceScreen(sel, cached, cacheDir, prevDir);
            return;
          }
        } catch (_) {}
      }
      const p0 = path.join(prevDir, 'p00000.jpg');
      if (fs.existsSync(p0)) {
        $('idleThumb').src = 'file:///' + p0.replace(/\\/g, '/');
        $('idleThumb').hidden = false;
        $('idleEmpty').hidden = true;
        return;
      }
    } else {
      $('cacheHint').hidden = true;
    }

    if (state.thumbKey === clipKey) return;
    state.thumbKey = clipKey;
    $('idleThumb').hidden = true;
    $('idleEmpty').hidden = false;
    const thumbFile = path.join(os.tmpdir(), `ot-thumb-${Date.now()}.jpg`);
    const srcStart = sel.srcInSec != null ? sel.srcInSec : (sel.inSec || 0);
    cp.execFile(
      resolveNodeBin(),
      [path.join(extRoot(), 'engine', 'cli.js'), 'thumb', '--input', sel.mediaPath, '--start', String(srcStart), '--out', thumbFile],
      { windowsHide: true, cwd: path.join(extRoot(), 'engine') },
      (err) => {
        if (state.thumbKey !== clipKey) return;
        if (err || !fs.existsSync(thumbFile)) {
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
    if (state.screen === 'screen2') return;
    try {
      const sel = await evalHost(`OT_getSelection(${forceLoad ? 'true' : 'false'})`, 5000);
      state.hostOk = true;

      if (state.screen === 'screenIdle') {
        if (sel && sel.ok && !sel.none) {
          if (forceLoad) state.skipAutoCacheKey = null;
          state.sel = sel;
          $('clipTrackBadge').textContent = `V${sel.track + 1}`;
          $('clipTrackBadge').hidden = false;
          $('bgName').parentElement.hidden = false;
          $('bgName').textContent = sel.name;
          $('bgMeta').textContent = `${sel.durSec.toFixed(1)}s · ${sel.fps.toFixed(2)} fps` + (sel.fromPlayhead ? ' · At playhead' : '');
          loadIdlePreviewAndCache(sel);
        } else {
          state.sel = null;
          state.thumbKey = null;
          $('clipTrackBadge').hidden = true;
          $('idleThumb').hidden = true;
          $('idleEmpty').hidden = false;
          $('cacheHint').hidden = true;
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
              await chooseLayer(sel);
            }
          }
        } else if (forceLoad) {
          state.skipAutoCacheKey = `${sel.mediaPath}|${sel.inSec}|${sel.durSec}`;
          state.sel = sel;
          showScreen('screenIdle');
          $('bgName').parentElement.hidden = false;
          $('bgName').textContent = sel.name;
          $('bgMeta').textContent = `${sel.durSec.toFixed(1)}s · ${sel.fps.toFixed(2)} fps`;
          loadIdlePreviewAndCache(sel);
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
    prefs.bindFields(['lensSearch', 'showPts', 'shadowOn', 'shadowMode', 'shadowOp',
      'ignScope', 'placeMode', 'timeBase', 'sizeFree', 'hideBehindCam', 'rtQuality']);
    for (const [id, key] of Object.entries({
      qPills: 'q', gizmoSeg: 'giz', methodPills: 'm',
      ptUseRow: 'pt', kindSeg: 'k', modeSeg: 'mode',
    })) {
      const saved = prefs.get(id);
      const button = Array.from($(id).querySelectorAll('button')).find((b) => b.dataset[key] === saved);
      if (button && typeof button.onclick === 'function') {
        try { button.onclick(); }
        catch (error) { log('Could not restore ' + id + ': ' + error.message); }
      }
    }
    try {
      tracker2Panel = window.initTracker2D({fs, path, os, cp, evalHost, extRoot, resolveNodeBin, log});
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
    function pollActiveTracker() {
      if (state.screen === 'screen2') {
        if (tracker2Panel) tracker2Panel.pollSelection();
      }
      else pollPremiere();
    }
    pollActiveTracker();
    setInterval(pollActiveTracker, 700);
  }

  document.addEventListener('DOMContentLoaded', boot);
})();
