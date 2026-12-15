(function (root, factory) {
  const exp = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exp;
  }
  if (root) root.OtLogic = exp;
  if (typeof window !== 'undefined') window.OtLogic = exp;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  /**
   * Build list of { tSeq, tClip, frameFloat } covering [ovStart, ovEnd) (or raw track frames fallback).
   */
  function keySchedule(nFrames, fps, opts = {}) {
    const analysisFps = opts.analysisFps || fps || 30;
    const seqFps = opts.seqFps || analysisFps;
    const bgStart = opts.bgStart != null ? opts.bgStart : 0;

    if (opts.ovStart != null && opts.ovEnd != null && opts.ovEnd > opts.ovStart) {
      const ovStart = opts.ovStart;
      const ovEnd = opts.ovEnd;
      const ovIn = opts.ovIn != null ? opts.ovIn : 0;
      const totalSeqFrames = Math.round((ovEnd - ovStart) * seqFps);
      const step = opts.keyEvery || (totalSeqFrames > 1500 ? 4 : totalSeqFrames > 600 ? 2 : 1);
      const dt = step / seqFps;
      const out = [];
      for (let sec = 0; sec < ovEnd - ovStart - 1e-9; sec += dt) {
        const tSeq = ovStart + sec;
        const tClip = (opts.timeBase === 'clip' ? 0 : ovIn) + sec;
        const frameFloat = Math.max(0, Math.min(nFrames - 1, (tSeq - bgStart) * analysisFps));
        out.push({ tSeq, tClip, frameFloat });
      }
      const lastSeq = Math.max(ovStart, ovEnd - 1 / seqFps);
      const lastClip = (opts.timeBase === 'clip' ? 0 : ovIn) + (lastSeq - ovStart);
      if (!out.length || lastClip - out[out.length - 1].tClip > 1e-5) {
        out.push({
          tSeq: lastSeq,
          tClip: lastClip,
          frameFloat: Math.max(0, Math.min(nFrames - 1, (lastSeq - bgStart) * analysisFps)),
        });
      }
      return out;
    }

    const out = new Array(nFrames);
    for (let i = 0; i < nFrames; i++) {
      const tClip = (opts.timeBase === 'clip' ? 0 : (opts.ovIn || 0)) + i / analysisFps;
      out[i] = { tSeq: bgStart + i / analysisFps, tClip, frameFloat: i };
    }
    return out;
  }

  function keyTimes(nFrames, fps, opts = {}) {
    return keySchedule(nFrames, fps, opts).map((k) => k.tClip);
  }

  function sampleTrackAt(track, fFloat) {
    const frames = track.frames;
    if (!frames || !frames.length) return null;
    const f = Math.max(0, Math.min(frames.length - 1, fFloat));
    const i0 = Math.floor(f);
    const i1 = Math.min(frames.length - 1, i0 + 1);
    const a = f - i0;
    const A = frames[i0];
    const B = frames[i1];
    if (a < 1e-4 || i0 === i1) return A;

    let corners = A.corners;
    if (A.corners && B.corners && A.corners.every(Boolean) && B.corners.every(Boolean)) {
      corners = [0, 1, 2, 3].map((ci) => [
        A.corners[ci][0] + (B.corners[ci][0] - A.corners[ci][0]) * a,
        A.corners[ci][1] + (B.corners[ci][1] - A.corners[ci][1]) * a,
        A.corners[ci][2] + (B.corners[ci][2] - A.corners[ci][2]) * a,
      ]);
    }

    return {
      frame: f,
      valid: A.valid && B.valid,
      cx: A.cx != null && B.cx != null ? A.cx + (B.cx - A.cx) * a : A.cx,
      cy: A.cy != null && B.cy != null ? A.cy + (B.cy - A.cy) * a : A.cy,
      z: A.z != null && B.z != null ? A.z + (B.z - A.z) * a : A.z,
      scale: A.scale != null && B.scale != null ? A.scale + (B.scale - A.scale) * a : A.scale,
      rot: A.rot != null && B.rot != null ? A.rot + (B.rot - A.rot) * a : A.rot,
      corners,
    };
  }

  function homography(src, dst) {
    const A = new Float64Array(64);
    const b = new Float64Array(8);
    for (let i = 0; i < 4; i++) {
      const x = src[i][0], y = src[i][1];
      const u = dst[i][0], v = dst[i][1];
      const r0 = i * 2;
      const r1 = i * 2 + 1;
      A[r0 * 8 + 0] = x; A[r0 * 8 + 1] = y; A[r0 * 8 + 2] = 1;
      A[r0 * 8 + 6] = -u * x; A[r0 * 8 + 7] = -u * y;
      b[r0] = u;

      A[r1 * 8 + 3] = x; A[r1 * 8 + 4] = y; A[r1 * 8 + 5] = 1;
      A[r1 * 8 + 6] = -v * x; A[r1 * 8 + 7] = -v * y;
      b[r1] = v;
    }

    for (let k = 0; k < 8; k++) {
      let piv = k, mx = Math.abs(A[k * 8 + k]);
      for (let i = k + 1; i < 8; i++) {
        const av = Math.abs(A[i * 8 + k]);
        if (av > mx) { mx = av; piv = i; }
      }
      if (mx < 1e-12) return null;
      if (piv !== k) {
        for (let j = k; j < 8; j++) {
          const t = A[k * 8 + j]; A[k * 8 + j] = A[piv * 8 + j]; A[piv * 8 + j] = t;
        }
        const tb = b[k]; b[k] = b[piv]; b[piv] = tb;
      }
      const inv = 1 / A[k * 8 + k];
      for (let i = k + 1; i < 8; i++) {
        const f = A[i * 8 + k] * inv;
        for (let j = k + 1; j < 8; j++) A[i * 8 + j] -= f * A[k * 8 + j];
        b[i] -= f * b[k];
      }
    }
    const h = new Array(9);
    for (let i = 7; i >= 0; i--) {
      let s = b[i];
      for (let j = i + 1; j < 8; j++) s -= A[i * 8 + j] * h[j];
      h[i] = s / A[i * 8 + i];
    }
    h[8] = 1;
    return h;
  }

  function hApply(H, x, y) {
    const w = H[6] * x + H[7] * y + H[8];
    if (Math.abs(w) < 1e-9) return null;
    return [(H[0] * x + H[1] * y + H[2]) / w, (H[3] * x + H[4] * y + H[5]) / w, w];
  }

  function clampCorner(val, limit = 14500) {
    if (!Number.isFinite(val)) return 0;
    return Math.max(-limit, Math.min(limit, val));
  }

  function cornersOk(flat, w, h, maxMult = 6) {
    const mx = Math.max(w, h) * maxMult;
    for (let i = 0; i < 8; i++) {
      if (!Number.isFinite(flat[i]) || Math.abs(flat[i]) > mx) return false;
    }
    return true;
  }

  function fillOrClampFlatKeys(keys, w, h) {
    const valid = [];
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].c && cornersOk(keys[i].c, w, h, 8)) valid.push(i);
    }
    if (!valid.length) return { keys, hidden: keys.length };

    let hidden = 0;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (k.c && cornersOk(k.c, w, h, 8)) {
        k.c = k.c.map((v) => clampCorner(v));
        k.op = k.hide ? 0 : 100;
        continue;
      }
      hidden++;
      let p = -1, n = -1;
      for (let j = i - 1; j >= 0; j--) if (keys[j].c && cornersOk(keys[j].c, w, h, 8)) { p = j; break; }
      for (let j = i + 1; j < keys.length; j++) if (keys[j].c && cornersOk(keys[j].c, w, h, 8)) { n = j; break; }
      if (p >= 0 && n >= 0) {
        const a = (i - p) / (n - p);
        k.c = keys[p].c.map((v, idx) => clampCorner(v + (keys[n].c[idx] - v) * a));
      } else {
        const src = keys[p >= 0 ? p : n];
        k.c = src.c.slice();
      }
      k.op = 0;
      k.hide = true;
    }
    return { keys, hidden };
  }

  function makePlaneKeysBox(track, solve, opts = {}) {
    const seqW = opts.seqW || solve.width;
    const seqH = opts.seqH || solve.height;
    const sx = seqW / solve.width;
    const sy = seqH / solve.height;
    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);

    const content = opts.content;
    let c1 = null;
    if (content) {
      const x0 = content[0], y0 = content[1], x1 = content[2], y1 = content[3];
      const bw = Math.max(1, x1 - x0);
      const bh = Math.max(1, y1 - y0);
      const fullQuad = [[0, 0], [seqW, 0], [seqW, seqH], [0, seqH]];
      const subQuad = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
      const H = homography(subQuad, fullQuad);
      if (H && (bw < seqW * 0.96 || bh < seqH * 0.96)) {
        const mapped = fullQuad.map(([px, py]) => hApply(H, px, py));
        if (mapped.every((m) => m && Math.abs(m[0]) < 14000 && Math.abs(m[1]) < 14000)) {
          c1 = [
            mapped[0][0], mapped[0][1],
            mapped[1][0], mapped[1][1],
            mapped[2][0], mapped[2][1],
            mapped[3][0], mapped[3][1],
          ];
        }
      }
    }

    const raw = sched.map((s) => {
      const fr = sampleTrackAt(track, s.frameFloat);
      const isBehind = !fr || !fr.valid;
      let c = null;
      if (fr && fr.corners && fr.corners.every((pt) => pt && pt[2] > 1e-3)) {
        c = [
          fr.corners[0][0] * sx, fr.corners[0][1] * sy,
          fr.corners[1][0] * sx, fr.corners[1][1] * sy,
          fr.corners[2][0] * sx, fr.corners[2][1] * sy,
          fr.corners[3][0] * sx, fr.corners[3][1] * sy,
        ];
      }
      return { t: s.tClip, c, op: isBehind ? 0 : 100, hide: isBehind };
    });

    const out = fillOrClampFlatKeys(raw, seqW, seqH);
    return { keys: out.keys, hidden: out.hidden, c1 };
  }

  function makePlaneKeysKeep(track, solve, opts = {}) {
    const seqW = opts.seqW || solve.width;
    const seqH = opts.seqH || solve.height;
    const sx = seqW / solve.width;
    const sy = seqH / solve.height;
    const refIdx = Math.max(0, Math.min(track.frames.length - 1, opts.refPos != null ? Math.round(opts.refPos) : (track.refFrame || 0)));
    const refCorners = track.frames[refIdx].corners;
    if (!refCorners || refCorners.some((c) => !c)) {
      return makePlaneKeysBox(track, solve, opts);
    }

    const dstRef = refCorners.map((c) => [c[0] * sx, c[1] * sy]);
    const layerQuad = opts.content
      ? [
          [opts.content[0], opts.content[1]],
          [opts.content[2], opts.content[1]],
          [opts.content[2], opts.content[3]],
          [opts.content[0], opts.content[3]],
        ]
      : [[0, 0], [seqW, 0], [seqW, seqH], [0, seqH]];
    const unitQuad = [[0, 0], [1, 0], [1, 1], [0, 1]];
    const Href = homography(dstRef, unitQuad);
    if (!Href) return makePlaneKeysBox(track, solve, opts);

    const boxCoords = layerQuad.map(([x, y]) => hApply(Href, x, y));
    const horizonRisk = boxCoords.some(
      (b) => !b || b[2] <= 0.08 || Math.abs(b[0]) > 4.5 || Math.abs(b[1]) > 4.5
    );

    if (horizonRisk) {
      const c1 = [
        dstRef[0][0], dstRef[0][1],
        dstRef[1][0], dstRef[1][1],
        dstRef[2][0], dstRef[2][1],
        dstRef[3][0], dstRef[3][1],
      ];
      const keysBox = makePlaneKeysBox(track, solve, { ...opts, content: null });
      return { keys: keysBox.keys, hidden: keysBox.hidden, c1 };
    }

    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);
    const raw = sched.map((s) => {
      const fr = sampleTrackAt(track, s.frameFloat);
      if (!fr || !fr.corners || fr.corners.some((c) => !c || c[2] <= 1e-3)) {
        return { t: s.tClip, c: null, op: 0 };
      }
      const curQuad = fr.corners.map((c) => [c[0] * sx, c[1] * sy]);
      const H = homography(unitQuad, curQuad);
      if (!H) return { t: s.tClip, c: null, op: 0 };
      const mapped = boxCoords.map((b) => hApply(H, b[0], b[1]));
      if (mapped.some((m) => !m || m[2] <= 0.02)) {
        return { t: s.tClip, c: null, op: 0 };
      }
      return {
        t: s.tClip,
        c: [
          mapped[0][0], mapped[0][1],
          mapped[1][0], mapped[1][1],
          mapped[2][0], mapped[2][1],
          mapped[3][0], mapped[3][1],
        ],
        op: 100,
      };
    });

    const out = fillOrClampFlatKeys(raw, seqW, seqH);
    return { keys: out.keys, hidden: out.hidden, c1: null };
  }

  function makePointKeysBox(track, solve, opts = {}) {
    const seqW = opts.seqW || solve.width;
    const seqH = opts.seqH || solve.height;
    const sx = seqW / solve.width;
    const sy = seqH / solve.height;
    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);

    const refIdx = Math.max(0, Math.min(track.frames.length - 1, track.refFrame || 0));
    const refFr = track.frames[refIdx];
    const refCorners = refFr.corners;
    let baseScale = 100;
    if (refCorners && refCorners[0] && refCorners[1]) {
      const boxPxW = Math.hypot(
        (refCorners[1][0] - refCorners[0][0]) * sx,
        (refCorners[1][1] - refCorners[0][1]) * sy
      );
      const contentW = opts.content ? Math.max(1, opts.content[2] - opts.content[0]) : seqW;
      baseScale = (boxPxW / contentW) * 100;
    }

    const anchor = opts.content
      ? [0.5 * (opts.content[0] + opts.content[2]), 0.5 * (opts.content[1] + opts.content[3])]
      : [seqW * 0.5, seqH * 0.5];

    const refScaleFactor = (refFr.scale || 100) / 100;
    const refRot = refFr.rot || 0;
    const baseRot = (opts.motion && opts.motion.rot) || 0;

    const keys = sched.map((s) => {
      const fr = sampleTrackAt(track, s.frameFloat);
      const scRel = ((fr && fr.scale) || 100) / 100 / Math.max(1e-4, refScaleFactor);
      const scale = Math.max(1, Math.min(1000, baseScale * scRel));
      const rot = baseRot + (((fr && fr.rot) || 0) - refRot) + (opts.spin || 0);
      const px = (fr && fr.cx != null ? fr.cx : solve.cx) * sx;
      const py = (fr && fr.cy != null ? fr.cy : solve.cy) * sy;
      return {
        t: s.tClip,
        pos: [px, py],
        scale,
        rot,
        op: fr && fr.valid ? 100 : 0,
      };
    });

    return { keys, anchor };
  }

  function makePointKeysKeep(track, solve, opts = {}) {
    const seqW = opts.seqW || solve.width;
    const seqH = opts.seqH || solve.height;
    const sx = seqW / solve.width;
    const sy = seqH / solve.height;
    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);

    const motion = opts.motion || { pos: [seqW * 0.5, seqH * 0.5], scale: 100, rot: 0, anchor: [seqW * 0.5, seqH * 0.5] };
    const refIdx = Math.max(0, Math.min(track.frames.length - 1, track.refFrame || 0));
    const refFr = track.frames[refIdx];
    const refCx = (refFr.cx != null ? refFr.cx : solve.cx) * sx;
    const refCy = (refFr.cy != null ? refFr.cy : solve.cy) * sy;
    const offX = motion.pos[0] - refCx;
    const offY = motion.pos[1] - refCy;
    const baseScale = motion.scale || 100;
    const baseRot = motion.rot || 0;
    const refScaleFactor = (refFr.scale || 100) / 100;
    const refRot = refFr.rot || 0;

    const keys = sched.map((s) => {
      const fr = sampleTrackAt(track, s.frameFloat);
      const scRel = ((fr && fr.scale) || 100) / 100 / Math.max(1e-4, refScaleFactor);
      const dRot = ((fr && fr.rot) || 0) - refRot;
      const rad = (dRot * Math.PI) / 180;
      const rx = (offX * Math.cos(rad) - offY * Math.sin(rad)) * scRel;
      const ry = (offX * Math.sin(rad) + offY * Math.cos(rad)) * scRel;
      const cx = (fr && fr.cx != null ? fr.cx : solve.cx) * sx;
      const cy = (fr && fr.cy != null ? fr.cy : solve.cy) * sy;
      return {
        t: s.tClip,
        pos: [cx + rx, cy + ry],
        scale: Math.max(1, Math.min(1000, baseScale * scRel)),
        rot: baseRot + dRot,
        op: fr && fr.valid ? 100 : 0,
      };
    });

    return { keys, anchor: motion.anchor || [seqW * 0.5, seqH * 0.5] };
  }

  function makeTextKeys(track, solve, opts = {}) {
    const res = makePointKeysBox(track, solve, opts);
    const targetF = opts.refPos != null ? opts.refPos : (track.refFrame || 0);
    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);
    let refIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < sched.length; i++) {
      const d = Math.abs(sched[i].frameFloat - targetF);
      if (d < bestDiff) { bestDiff = d; refIdx = i; }
    }
    const baseScale = res.keys.length ? res.keys[Math.min(res.keys.length - 1, refIdx)].scale : 100;
    const cap = baseScale * 5;
    let clamped = false;
    res.keys.forEach((k) => {
      if (k.scale > cap) {
        k.scale = cap;
        clamped = true;
      }
    });
    return { ...res, clamped };
  }

  function makeShadowKeys(track, solve, opts = {}, planeKeys = [], shadowOpts = {}) {
    if (!track || !track.frames || !track.frames.length) return [];
    const seqW = opts.seqW || solve.width;
    const seqH = opts.seqH || solve.height;
    const sx = seqW / solve.width;
    const sy = seqH / solve.height;
    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);
    const frac = shadowOpts.frac != null ? shadowOpts.frac : 0.05;
    const ground = !!shadowOpts.ground;
    const refIdx = Math.max(0, Math.min(track.frames.length - 1, track.refFrame || 0));
    const refFr = track.frames[refIdx];
    const refScale = (refFr.scale || 100) / 100;

    return sched.map((s) => {
      const fr = sampleTrackAt(track, s.frameFloat);
      const scRel = ((fr && fr.scale) || 100) / 100 / Math.max(1e-4, refScale);
      let dir = 135;
      let dist = Math.max(4, seqW * frac * 0.35 * scRel);

      if (ground && fr && fr.corners && fr.corners[3] && fr.corners[0]) {
        const dx = (fr.corners[3][0] - fr.corners[0][0]) * sx;
        const dy = (fr.corners[3][1] - fr.corners[0][1]) * sy;
        if (Math.hypot(dx, dy) > 1e-3) {
          dir = (Math.atan2(dx, -dy) * 180) / Math.PI;
          if (dir < 0) dir += 360;
        }
      } else if (fr && fr.rot) {
        dir = (135 + fr.rot) % 360;
        if (dir < 0) dir += 360;
      }

      return {
        t: s.tClip,
        dir,
        dist: Math.max(0, Math.min(1000, dist)),
      };
    });
  }

  // Each exported native point stores RMS over its own observations.
  // Reconstruct the overall RMS without giving short tracks extra weight.
  function solveQuality(solve) {
    const points = solve && Array.isArray(solve.points) ? solve.points : [];
    const count = points.length;
    const missing = {count, error:null, grade:'Unavailable', metric:'', tip:'No measured reprojection error. Try re-tracking the clip.'};
    if (!solve || !solve.ok) return missing;
    if (solve.nodal) return {...missing, count:0, grade:'Depth unavailable',
      tip:'Try a shot where the camera moves sideways, not just pans.'};
    if (!count) return missing;
    let error, metric;
    if (solve.solver === 'colmap') {
      // COLMAP exports a mean across reconstructed points, not an RMS.
      error = solve.stats && solve.stats.rms;
      metric = 'Mean';
    } else {
      let squared = 0, observations = 0;
      for (const point of points) {
        if (!point || !Number.isFinite(point.err) || point.err < 0 ||
            !Number.isInteger(point.nObs) || point.nObs < 2) return missing;
        squared += point.err * point.err * point.nObs;
        observations += point.nObs;
      }
      error = Math.sqrt(squared / observations);
      metric = 'RMS';
    }
    if (!Number.isFinite(error) || error < 0) return missing;
    const grade = error < 0.5 ? 'Excellent' : error < 1 ? 'Good' : error <= 2 ? 'Fair' : 'Poor';
    const tip = error > 2 ? (solve.solver === 'colmap'
      ? 'Try a shorter section with clear, stationary details.'
      : 'Exclude moving objects and re-solve, or try a shorter shot.') : '';
    return {count, error, grade, metric, tip};
  }

  return {
    solveQuality,
    keySchedule,
    keyTimes,
    sampleTrackAt,
    homography,
    hApply,
    makePlaneKeysBox,
    makePlaneKeysKeep,
    makePointKeysBox,
    makePointKeysKeep,
    makeTextKeys,
    makeShadowKeys,
  };
});
