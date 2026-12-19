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

  function clampCorner(val, limit = 7500) {
    if (!Number.isFinite(val)) return 0;
    return Math.max(-limit, Math.min(limit, val));
  }

  function cornersOk(flat, w, h, maxMult = 6) {
    const mx = Math.min(7500, Math.max(w, h) * maxMult);
    const cx = w * 0.5, cy = h * 0.5;
    for (let i = 0; i < 8; i++) {
      const cen = i % 2 === 0 ? cx : cy;
      if (!Number.isFinite(flat[i]) || Math.abs(flat[i] - cen) > mx) return false;
    }
    return true;
  }

  function isOffScreenFlat(c, w, h) {
    const xs = [c[0], c[2], c[4], c[6]];
    const ys = [c[1], c[3], c[5], c[7]];
    return Math.max(...xs) < -20 || Math.min(...xs) > w + 20 || Math.max(...ys) < -20 || Math.min(...ys) > h + 20;
  }

  function clampOffScreenQuad(c, w, h) {
    const pts = [[c[0], c[1]], [c[2], c[3]], [c[4], c[5]], [c[6], c[7]]];
    const cx = (c[0] + c[2] + c[4] + c[6]) * 0.25;
    const cy = (c[1] + c[3] + c[5] + c[7]) * 0.25;
    const rad = Math.max(1, ...pts.map(([x, y]) => Math.hypot(x - cx, y - cy)));
    const scale = Math.min(1, (0.3 * Math.max(w, h)) / rad);
    const rel = pts.map(([x, y]) => [(x - cx) * scale, (y - cy) * scale]);
    const rx = Math.max(...rel.map((p) => Math.abs(p[0])));
    const ry = Math.max(...rel.map((p) => Math.abs(p[1])));
    let dx = cx - w * 0.5;
    let dy = cy - h * 0.5;
    const dl = Math.hypot(dx, dy);
    if (dl < 1) { dx = 1; dy = 0; } else { dx /= dl; dy /= dl; }
    const tx = (w * 0.5 + rx + 120) / Math.max(1e-6, Math.abs(dx));
    const ty = (h * 0.5 + ry + 120) / Math.max(1e-6, Math.abs(dy));
    const t = Math.min(tx, ty);
    const nx = w * 0.5 + dx * t;
    const ny = h * 0.5 + dy * t;
    return [
      nx + rel[0][0], ny + rel[0][1],
      nx + rel[1][0], ny + rel[1][1],
      nx + rel[2][0], ny + rel[2][1],
      nx + rel[3][0], ny + rel[3][1],
    ];
  }

  function fillOrClampFlatKeys(keys, w, h, hideArr = null, seqFps = 30, keyEvery = 1, refIdx = 0) {
    const valid = [];
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].c && cornersOk(keys[i].c, w, h, 8) && !(hideArr && hideArr[i])) valid.push(i);
    }
    if (!valid.length) return { keys, hidden: keys.length };

    const hideMask = keys.map((k, idx) => (hideArr ? !!hideArr[idx] : !(k.c && cornersOk(k.c, w, h, 8))));
    // Prune isolated visible islands (< 0.4s) that do not span the reference frame
    const minIsland = Math.max(6, Math.round((0.4 * seqFps) / Math.max(1, keyEvery)));
    const savedMask = hideMask.slice();
    for (let i = 0; i < keys.length; ) {
      if (hideMask[i]) { i++; continue; }
      let j = i;
      while (j < keys.length && !hideMask[j]) j++;
      if (j - i < minIsland && (i > 0 || j < keys.length) && !(refIdx >= i && refIdx < j)) {
        for (let k = i; k < j; k++) hideMask[k] = true;
      }
      i = j;
    }
    if (hideMask.every(Boolean)) {
      for (let i = 0; i < keys.length; i++) hideMask[i] = savedMask[i];
    }

    const baseCs = keys.map((k, idx) => (!hideMask[idx] && k.c ? k.c.slice() : null));
    const halfDiag = Math.hypot(w, h) * 0.5;
    let hidden = 0;

    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (!hideMask[i] && k.c && cornersOk(k.c, w, h, 8)) {
        const clamped = isOffScreenFlat(k.c, w, h) ? clampOffScreenQuad(k.c, w, h) : k.c;
        k.c = clamped.map((v) => clampCorner(v));
        k.op = k.hide ? 0 : 100;
        k.hide = !!k.hide;
        continue;
      }
      hidden++;
      let p = -1, n = -1;
      for (let j = i - 1; j >= 0; j--) if (baseCs[j]) { p = j; break; }
      for (let j = i + 1; j < keys.length; j++) if (baseCs[j]) { n = j; break; }

      if (p >= 0 && n >= 0) {
        const a = (i - p) / (n - p);
        k.c = baseCs[p].map((v, idx) => clampCorner(v + (baseCs[n][idx] - v) * a));
      } else {
        // Off-screen smooth exponential sweep out of frame (Tether 3D parity)
        const srcIdx = p >= 0 ? p : n;
        const dt = Math.abs(i - srcIdx);
        const srcC = baseCs[srcIdx];
        const cx0 = (srcC[0] + srcC[2] + srcC[4] + srcC[6]) * 0.25;
        const cy0 = (srcC[1] + srcC[3] + srcC[5] + srcC[7]) * 0.25;
        const rad = Math.max(
          Math.hypot(srcC[0] - cx0, srcC[1] - cy0),
          Math.hypot(srcC[2] - cx0, srcC[3] - cy0),
          Math.hypot(srcC[4] - cx0, srcC[5] - cy0),
          Math.hypot(srcC[6] - cx0, srcC[7] - cy0)
        );
        const nbrIdx = srcIdx + (i > srcIdx ? -1 : 1);
        let vx = 0, vy = 0;
        if (nbrIdx >= 0 && nbrIdx < keys.length && baseCs[nbrIdx]) {
          const nc = baseCs[nbrIdx];
          const ncx = (nc[0] + nc[2] + nc[4] + nc[6]) * 0.25;
          const ncy = (nc[1] + nc[3] + nc[5] + nc[7]) * 0.25;
          vx = cx0 - ncx;
          vy = cy0 - ncy;
        }
        let ux = cx0 - w * 0.5;
        let uy = cy0 - h * 0.5;
        const uLen = Math.hypot(ux, uy);
        if (uLen < 1) { ux = 0; uy = 1; } else { ux /= uLen; uy /= uLen; }
        const vLen = Math.hypot(vx, vy);
        let dx = ux, dy = uy;
        if (vLen > 0.5) {
          const mix = Math.min(1, vLen / 25);
          dx = (1 - mix) * ux + mix * (vx / vLen);
          dy = (1 - mix) * uy + mix * (vy / vLen);
          const dl = Math.hypot(dx, dy) || 1;
          dx /= dl; dy /= dl;
        }
        const needDist = Math.max(0, halfDiag + rad + 160 - Math.min(uLen, (cx0 - w * 0.5) * dx + (cy0 - h * 0.5) * dy));
        const step0 = Math.max(vLen, needDist / 30, 6);
        let dist = 0;
        for (let s = 1; s <= dt; s++) dist += step0 * Math.pow(1.22, s);
        dist = Math.min(dist, needDist + 200);
        k.c = srcC.map((v, idx) => clampCorner(v + (idx % 2 === 0 ? dx : dy) * dist));
      }
      k.op = 0;
      k.hide = true;
    }
    return { keys, hidden };
  }

  function quadOk(q, w, h, maxEdge = null) {
    if (!q || q.length !== 4 || q.some((p) => !p || !Number.isFinite(p[0]) || !Number.isFinite(p[1]))) return false;
    const edgeLim = maxEdge || Math.max(w, h) * 2.5;
    let signSum = 0;
    let area2 = 0;
    const lens = new Array(4);
    for (let i = 0; i < 4; i++) {
      const a = q[i], b = q[(i + 1) % 4], c = q[(i + 2) % 4];
      const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > edgeLim) return false;
      lens[i] = len + 1e-6;
      signSum += Math.sign((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]));
      area2 += a[0] * b[1] - b[0] * a[1];
    }
    if (Math.abs(signSum) !== 4 || Math.abs(area2) * 0.5 >= 6 * w * h) return false;
    const ratio = Math.max(lens[0] / lens[2], lens[2] / lens[0], lens[1] / lens[3], lens[3] / lens[1]);
    return ratio < 4.5 && q.every((p) => Math.abs(p[0] - w * 0.5) < 3000 && Math.abs(p[1] - h * 0.5) < 3000);
  }

  function projectCamFloat(solve, frameFloat, pt3) {
    const cams = solve && solve.cams;
    if (!cams || !cams.length) return null;
    const f0 = Math.max(0, Math.min(cams.length - 1, Math.floor(frameFloat)));
    const f1 = Math.min(cams.length - 1, f0 + 1);
    const a = frameFloat - f0;
    const projOne = (cam) => {
      if (!cam) return null;
      const rx = cam.R[0] * pt3[0] + cam.R[1] * pt3[1] + cam.R[2] * pt3[2] + cam.t[0];
      const ry = cam.R[3] * pt3[0] + cam.R[4] * pt3[1] + cam.R[5] * pt3[2] + cam.t[1];
      const rz = cam.R[6] * pt3[0] + cam.R[7] * pt3[1] + cam.R[8] * pt3[2] + cam.t[2];
      if (rz <= 1e-6) return null;
      return [solve.cx + solve.f * (rx / rz), solve.cy + solve.f * (ry / rz), rz];
    };
    if (a > 1e-4 && f1 !== f0 && cams[f0] && cams[f1]) {
      const p0 = projOne(cams[f0]);
      const p1 = projOne(cams[f1]);
      if (p0 && p1) {
        return [p0[0] + (p1[0] - p0[0]) * a, p0[1] + (p1[1] - p0[1]) * a, p0[2] + (p1[2] - p0[2]) * a];
      }
    }
    return projOne(cams[Math.round(Math.max(0, Math.min(cams.length - 1, frameFloat)))]);
  }

  function clipBoxAtFrame(track, solve, frameFloat, sx, sy, seqW, seqH, refZ, maxEdge) {
    if (!track.C3 || !solve || !solve.cams) return null;
    const camPts = track.C3.map((pt) => projectCamFloat(solve, frameFloat, pt));
    if (camPts.some((p) => !p)) return null;
    const zs = camPts.map((p) => p[2]);
    if (zs.some((z) => z < 0.15 * refZ) || Math.max(...zs) > 4 * Math.min(...zs)) return { horizonBehind: true };
    const threshFracs = [0.03, 0.08, 0.15, 0.3, 0.5];
    for (let ti = 0; ti < threshFracs.length; ti++) {
      const minZ = threshFracs[ti] * refZ;
      const clipped = [];
      let fail = false;
      for (let i = 0; i < 4; i++) {
        if (zs[i] >= minZ) {
          clipped.push([camPts[i][0] * sx, camPts[i][1] * sy]);
          continue;
        }
        let bestNbr = -1;
        for (const nb of [(i + 1) % 4, (i + 3) % 4]) {
          if (zs[nb] >= minZ && (bestNbr < 0 || zs[nb] > zs[bestNbr])) bestNbr = nb;
        }
        if (bestNbr < 0) { fail = true; break; }
        const alpha = (minZ - zs[i]) / (zs[bestNbr] - zs[i]);
        const pMid = track.C3[i].map((v, c) => v + (track.C3[bestNbr][c] - v) * alpha);
        const prMid = projectCamFloat(solve, frameFloat, pMid);
        if (!prMid) { fail = true; break; }
        clipped.push([prMid[0] * sx, prMid[1] * sy]);
      }
      if (!fail && quadOk(clipped, seqW, seqH, maxEdge)) {
        return { quad: clipped };
      }
    }
    return null;
  }

  function makePlaneKeysBox(track, solve, opts = {}) {
    const seqW = opts.seqW || solve.width;
    const seqH = opts.seqH || solve.height;
    const sx = seqW / solve.width;
    const sy = seqH / solve.height;
    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);

    const lw = opts.nw > 4 ? opts.nw : seqW;
    const lh = opts.nh > 4 ? opts.nh : seqH;
    const xL = (seqW - lw) * 0.5;
    const yT = (seqH - lh) * 0.5;
    const fullLayerQuad = [
      [xL, yT],
      [xL + lw, yT],
      [xL + lw, yT + lh],
      [xL, yT + lh],
    ];

    let subQuad = null;
    if (opts.content) {
      const [cx0, cy0, cx1, cy1] = opts.content;
      const bw = Math.max(1, cx1 - cx0);
      const bh = Math.max(1, cy1 - cy0);
      const visL = Math.max(0, xL);
      const visT = Math.max(0, yT);
      const visR = Math.min(seqW, xL + lw);
      const visB = Math.min(seqH, yT + lh);
      const sameAsLayer =
        Math.abs(cx0 - visL) <= 8 &&
        Math.abs(cy0 - visT) <= 8 &&
        Math.abs(cx1 - visR) <= 8 &&
        Math.abs(cy1 - visB) <= 8;
      if (!sameAsLayer && bw >= 2 && bh >= 2) {
        subQuad = [[cx0, cy0], [cx1, cy0], [cx1, cy1], [cx0, cy1]];
      }
    }

    const refIdx = Math.max(0, Math.min(track.frames.length - 1, opts.refPos != null ? Math.round(opts.refPos) : (track.refFrame || 0)));
    const camRef = solve && solve.cams ? solve.cams[refIdx] : null;
    const refZ = (track.Cc && camRef && projectCamFloat(solve, refIdx, track.Cc))
      ? projectCamFloat(solve, refIdx, track.Cc)[2]
      : (track.frames[refIdx] && track.frames[refIdx].z) || 10;
    const refCorners = track.frames[refIdx] && track.frames[refIdx].corners;
    const refEdge = (refCorners && refCorners.every(Boolean))
      ? Math.max(...[0, 1, 2, 3].map((i) => Math.hypot((refCorners[i][0] - refCorners[(i + 1) % 4][0]) * sx, (refCorners[i][1] - refCorners[(i + 1) % 4][1]) * sy)))
      : 0;
    const maxEdge = Math.min(1.2 * Math.max(seqW, seqH), Math.max(1.2 * Math.min(seqW, seqH), 2.2 * refEdge));

    let refSchedIdx = 0;
    let bestSD = Infinity;
    for (let i = 0; i < sched.length; i++) {
      const d = Math.abs(sched[i].frameFloat - refIdx);
      if (d < bestSD) { bestSD = d; refSchedIdx = i; }
    }

    const raw = sched.map((s) => {
      if (track.C3 && solve.cams) {
        const clipped = clipBoxAtFrame(track, solve, s.frameFloat, sx, sy, seqW, seqH, refZ, maxEdge);
        if (clipped && clipped.quad) {
          const q = clipped.quad;
          return {
            t: s.tClip,
            c: [q[0][0], q[0][1], q[1][0], q[1][1], q[2][0], q[2][1], q[3][0], q[3][1]],
            op: 100,
            hide: false,
          };
        }
        return { t: s.tClip, c: null, op: 0, hide: true };
      }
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

    const out = fillOrClampFlatKeys(raw, seqW, seqH, null, opts.seqFps || solve.fps || 30, opts.keyEvery || 1, refSchedIdx);
    if (!subQuad) {
      return { keys: out.keys, hidden: out.hidden, c1: null };
    }

    // Try 1-stage Corner Pin first (Tether 3D parity: avoids blowing small content up into huge Stage-1 buffers)
    const spanOk = (pts, limCenter = 7500, limSpan = 12000) => {
      if (!pts || pts.length !== 4 || pts.some((m) => !m || !Number.isFinite(m[0]) || !Number.isFinite(m[1]))) return false;
      const xs = pts.map((p) => p[0]);
      const ys = pts.map((p) => p[1]);
      return (
        Math.max(...xs) - Math.min(...xs) < limSpan &&
        Math.max(...ys) - Math.min(...ys) < limSpan &&
        pts.every((m) => Math.abs(m[0] - seqW * 0.5) < limCenter && Math.abs(m[1] - seqH * 0.5) < limCenter)
      );
    };

    const convexOk = (pts) => {
      let s = 0;
      for (let i = 0; i < 4; i++) {
        const a = pts[i], b = pts[(i + 1) % 4], c = pts[(i + 2) % 4];
        s += Math.sign((b[0] - a[0]) * (c[1] - b[1]) - (b[1] - a[1]) * (c[0] - b[0]));
      }
      return Math.abs(s) === 4;
    };

    let visibleCount = 0;
    let failCount = 0;
    const singleRaw = out.keys.map((k) => {
      if (k.hide || !k.c) return { t: k.t, c: null, op: 0, hide: true };
      visibleCount++;
      const dst = [
        [k.c[0], k.c[1]],
        [k.c[2], k.c[3]],
        [k.c[4], k.c[5]],
        [k.c[6], k.c[7]],
      ];
      const H = homography(subQuad, dst);
      if (!H) { failCount++; return { t: k.t, c: null, op: 0, hide: true }; }
      const mapped3 = fullLayerQuad.map(([px, py]) => hApply(H, px, py));
      if (mapped3.some((m) => !m || m[2] <= 0.02)) {
        failCount++;
        return { t: k.t, c: null, op: 0, hide: true };
      }
      const pts = mapped3.map((m) => [m[0], m[1]]);
      if (!convexOk(pts) || !spanOk(pts, 7500, 12000)) {
        failCount++;
        return { t: k.t, c: null, op: 0, hide: true };
      }
      return {
        t: k.t,
        c: [pts[0][0], pts[0][1], pts[1][0], pts[1][1], pts[2][0], pts[2][1], pts[3][0], pts[3][1]],
        op: k.op,
        hide: false,
      };
    });

    if (visibleCount > 0 && failCount <= Math.max(1, visibleCount * 0.03)) {
      const oneOut = fillOrClampFlatKeys(singleRaw, seqW, seqH, null, opts.seqFps || solve.fps || 30, opts.keyEvery || 1, refSchedIdx);
      return { keys: oneOut.keys, hidden: oneOut.hidden, c1: null };
    }

    let c1 = null;
    const H1 = homography(subQuad, fullLayerQuad);
    if (H1) {
      const mapped3 = fullLayerQuad.map(([px, py]) => hApply(H1, px, py));
      const pts = mapped3.map((m) => [m[0], m[1]]);
      if (mapped3.every((m) => m && m[2] > 0.02) && spanOk(pts, 7000, 12000)) {
        c1 = [pts[0][0], pts[0][1], pts[1][0], pts[1][1], pts[2][0], pts[2][1], pts[3][0], pts[3][1]];
      }
    }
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
    let refSchedIdx = 0;
    let bestSD = Infinity;
    for (let i = 0; i < sched.length; i++) {
      const d = Math.abs(sched[i].frameFloat - refIdx);
      if (d < bestSD) { bestSD = d; refSchedIdx = i; }
    }

    let failCount = 0;
    let boxCount = 0;
    const raw = sched.map((s) => {
      const fr = sampleTrackAt(track, s.frameFloat);
      if (!fr || !fr.corners || fr.corners.some((c) => !c || c[2] <= 1e-3)) {
        return { t: s.tClip, c: null, op: 0 };
      }
      boxCount++;
      const curQuad = fr.corners.map((c) => [c[0] * sx, c[1] * sy]);
      const H = homography(unitQuad, curQuad);
      if (!H) { failCount++; return { t: s.tClip, c: null, op: 0 }; }
      const mapped = boxCoords.map((b) => hApply(H, b[0], b[1]));
      if (mapped.some((m) => !m || m[2] <= 0.02) || !quadOk(mapped, seqW, seqH, Math.max(seqW, seqH) * 6)) {
        failCount++;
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

    if (boxCount > 0 && failCount > Math.max(1, boxCount * 0.03)) {
      const c1 = [
        dstRef[0][0], dstRef[0][1],
        dstRef[1][0], dstRef[1][1],
        dstRef[2][0], dstRef[2][1],
        dstRef[3][0], dstRef[3][1],
      ];
      const keysBox = makePlaneKeysBox(track, solve, { ...opts, content: null });
      return { keys: keysBox.keys, hidden: keysBox.hidden, c1 };
    }

    const out = fillOrClampFlatKeys(raw, seqW, seqH, null, opts.seqFps || solve.fps || 30, opts.keyEvery || 1, refSchedIdx);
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
    const motion = opts.motion || {};
    const moScale = Math.max(1e-3, (motion.scale != null ? motion.scale : 100) / 100);
    const moRot = motion.rot || 0;
    const moPos = motion.pos || [seqW * 0.5, seqH * 0.5];
    const lw = opts.nw > 4 ? opts.nw : seqW;
    const lh = opts.nh > 4 ? opts.nh : seqH;
    const moAnchor = motion.anchor || [lw * 0.5, lh * 0.5];

    let baseScale = 100;
    if (refCorners && refCorners[0] && refCorners[1]) {
      const boxPxW = Math.hypot(
        (refCorners[1][0] - refCorners[0][0]) * sx,
        (refCorners[1][1] - refCorners[0][1]) * sy
      );
      let unscaledW = lw;
      if (opts.content) {
        const clippedToSeq =
          opts.nw > 4 &&
          opts.content[0] <= 2 &&
          opts.content[2] >= seqW - 3 &&
          moScale >= 0.99 &&
          Math.abs(moRot) < 1;
        unscaledW = clippedToSeq ? opts.nw : Math.max(1, (opts.content[2] - opts.content[0]) / moScale);
      }
      baseScale = (boxPxW / unscaledW) * 100;
    }

    let anchor = [lw * 0.5, lh * 0.5];
    if (opts.content) {
      const cx = 0.5 * (opts.content[0] + opts.content[2]);
      const cy = 0.5 * (opts.content[1] + opts.content[3]);
      const dx = cx - moPos[0];
      const dy = cy - moPos[1];
      const rad = (-moRot * Math.PI) / 180;
      const cosR = Math.cos(rad);
      const sinR = Math.sin(rad);
      anchor = [
        moAnchor[0] + (dx * cosR - dy * sinR) / moScale,
        moAnchor[1] + (dx * sinR + dy * cosR) / moScale,
      ];
    }

    const refScaleFactor = (refFr.scale || 100) / 100;
    const refRot = refFr.rot || 0;
    const baseRot = moRot;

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
        rot: baseRot + dRot + (opts.spin || 0),
        op: fr && fr.valid ? 100 : 0,
      };
    });

    return { keys, anchor: motion.anchor || [seqW * 0.5, seqH * 0.5] };
  }

  function makeTextKeys(track, solve, opts = {}) {
    const res = makePointKeysBox(track, solve, opts);
    const seqW = opts.seqW || solve.width;
    const seqH = opts.seqH || solve.height;
    const sx = seqW / solve.width;
    const sy = seqH / solve.height;
    const targetF = opts.refPos != null ? opts.refPos : (track.refFrame || 0);
    const sched = keySchedule(track.frames.length, solve.fps || 30, opts);

    let refIdx = 0;
    let bestDiff = Infinity;
    for (let i = 0; i < sched.length; i++) {
      const d = Math.abs(sched[i].frameFloat - targetF);
      if (d < bestDiff) { bestDiff = d; refIdx = i; }
    }

    // Track 3D up-vector angular roll around Cc when 3D geometry + camera poses are available
    if (track.Cc && solve && solve.cams) {
      const refFrInt = Math.max(0, Math.min(solve.cams.length - 1, Math.round(targetF)));
      const camRef = solve.cams[refFrInt];
      const prCenter0 = camRef ? projectCamFloat(solve, refFrInt, track.Cc) : null;
      if (camRef && prCenter0 && prCenter0[2] > 0) {
        const camUp = [-camRef.R[3], -camRef.R[4], -camRef.R[5]];
        const stepUp = prCenter0[2] * 0.05;
        const ptUp = [
          track.Cc[0] + camUp[0] * stepUp,
          track.Cc[1] + camUp[1] * stepUp,
          track.Cc[2] + camUp[2] * stepUp,
        ];
        const prUp0 = projectCamFloat(solve, refFrInt, ptUp);
        const angleUp = (a, b) => (Math.atan2(b[0] - a[0], -(b[1] - a[1])) * 180) / Math.PI;
        const baseRot3 = prUp0 ? angleUp(prCenter0, prUp0) : 0;
        const baseMotionRot = (opts.motion && opts.motion.rot) || 0;
        const baseSpin = opts.spin || 0;

        let prevRot = null;
        for (let i = 0; i < sched.length && i < res.keys.length; i++) {
          const ff = sched[i].frameFloat;
          const prC = projectCamFloat(solve, ff, track.Cc);
          const prU = projectCamFloat(solve, ff, ptUp);
          if (prC && prU && prC[2] > 0.02 * prCenter0[2] && prU[2] > 0) {
            let dRot = angleUp(prC, prU) - baseRot3;
            while (dRot > 180) dRot -= 360;
            while (dRot < -180) dRot += 360;
            let r = baseMotionRot + baseSpin + dRot;
            if (prevRot != null) {
              while (r - prevRot > 180) r -= 360;
              while (r - prevRot < -180) r += 360;
            }
            prevRot = r;
            res.keys[i].pos = [prC[0] * sx, prC[1] * sy];
            res.keys[i].rot = r;
          }
        }
      }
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
    const camRef = solve && solve.cams ? solve.cams[refIdx] : null;
    const prRefC = (track.Cc && camRef) ? projectCamFloat(solve, refIdx, track.Cc) : null;
    const refZ = (prRefC && prRefC[2] > 0) ? prRefC[2] : (refFr.z || 10);
    const gravStep = Math.max(1e-6, refZ * 0.05);
    const ptDown = (track.Cc && camRef)
      ? [track.Cc[0] + camRef.R[3] * gravStep, track.Cc[1] + camRef.R[4] * gravStep, track.Cc[2] + camRef.R[5] * gravStep]
      : null;

    let lastDir = 135;
    let lastDist = Math.max(4, seqW * frac * 0.35);

    return sched.map((s, idx) => {
      const fr = sampleTrackAt(track, s.frameFloat);
      const scRel = ((fr && fr.scale) || 100) / 100 / Math.max(1e-4, refScale);
      let dir = lastDir;
      let dist = Math.max(4, seqW * frac * 0.35 * scRel);

      if (track.Cc && ptDown && solve.cams) {
        const prC = projectCamFloat(solve, s.frameFloat, track.Cc);
        const prD = projectCamFloat(solve, s.frameFloat, ptDown);
        if (prC && prD && prC[2] > 0.05 * refZ && prD[2] > 0) {
          const dx = (prD[0] - prC[0]) * sx;
          const dy = (prD[1] - prC[1]) * sy;
          dir = ground && Math.hypot(dx, dy) > 1e-4 ? (Math.atan2(dx, -dy) * 180) / Math.PI : 135;
          const zSc = refZ / prC[2];
          dist = Math.min(400, Math.max(4, seqW * frac * 0.35 * zSc));
          lastDir = dir;
          lastDist = dist;
        }
      } else if (ground && fr && fr.corners && fr.corners[3] && fr.corners[0]) {
        const dx = (fr.corners[3][0] - fr.corners[0][0]) * sx;
        const dy = (fr.corners[3][1] - fr.corners[0][1]) * sy;
        if (Math.hypot(dx, dy) > 1e-3) {
          dir = (Math.atan2(dx, -dy) * 180) / Math.PI;
        }
      } else if (fr && fr.rot) {
        dir = 135 + fr.rot;
      }

      const pk = planeKeys && planeKeys[idx];
      if (pk && typeof pk.scale === 'number') {
        dist = dist / Math.max(0.05, pk.scale / 100);
        dir -= pk.rot || 0;
      }
      dir = ((dir % 360) + 360) % 360;

      return {
        t: s.tClip,
        dir,
        dist: Math.max(0, Math.min(2000, dist)),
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

  function _keyVisTag(k) {
    if (!k) return 'V';
    if (k.hide) return 'H';
    if (k.op != null && k.op <= 0) return 'Z';
    return 'V';
  }

  function _keyInterpErr(a, b, m, tol) {
    const dt = b.t - a.t;
    const u = dt > 1e-9 ? (m.t - a.t) / dt : 0;
    let worst = 0;
    if (a.c && b.c && m.c) {
      const n = Math.min(a.c.length, b.c.length, m.c.length);
      for (let j = 0; j + 1 < n; j += 2) {
        const dx = (a.c[j] + (b.c[j] - a.c[j]) * u) - m.c[j];
        const dy = (a.c[j + 1] + (b.c[j + 1] - a.c[j + 1]) * u) - m.c[j + 1];
        const d = Math.hypot(dx, dy);
        if (d > worst) worst = d;
      }
    }
    if (a.pos && b.pos && m.pos) {
      const dx = (a.pos[0] + (b.pos[0] - a.pos[0]) * u) - m.pos[0];
      const dy = (a.pos[1] + (b.pos[1] - a.pos[1]) * u) - m.pos[1];
      const d = Math.hypot(dx, dy);
      if (d > worst) worst = d;
    }
    if (a.scale != null && b.scale != null && m.scale != null) {
      const sErr = Math.abs((a.scale + (b.scale - a.scale) * u) - m.scale) * 2;
      if (sErr > worst) worst = sErr;
    }
    if (a.rot != null && b.rot != null && m.rot != null) {
      const rErr = Math.abs((a.rot + (b.rot - a.rot) * u) - m.rot) * 2.5;
      if (rErr > worst) worst = rErr;
    }
    const aOp = a.op != null ? a.op : 100;
    const bOp = b.op != null ? b.op : 100;
    const mOp = m.op != null ? m.op : 100;
    const opErr = Math.abs((aOp + (bOp - aOp) * u) - mOp);
    if (opErr > Math.max(0.25, tol)) {
      const normOp = opErr * (tol / Math.max(0.25, tol));
      if (normOp > worst) worst = normOp;
    }
    return worst;
  }

  /**
   * Error-bounded RDP keyframe thinning that preserves visibility cuts,
   * endpoints, and exact Premiere linear interpolation within `maxErr` px.
   */
  function thinKeys(keys, maxErr = 0.25) {
    if (!Array.isArray(keys) || keys.length <= 2 || !(maxErr > 0)) {
      return Array.isArray(keys) ? keys.slice() : [];
    }
    const n = keys.length;
    const keep = new Uint8Array(n);
    keep[0] = 1;
    keep[n - 1] = 1;

    let segStart = 0;
    while (segStart < n) {
      const tag = _keyVisTag(keys[segStart]);
      let segEnd = segStart;
      while (segEnd + 1 < n && _keyVisTag(keys[segEnd + 1]) === tag) {
        segEnd += 1;
      }
      keep[segStart] = 1;
      keep[segEnd] = 1;
      if (segEnd - segStart > 1) {
        const stack = [[segStart, segEnd]];
        while (stack.length > 0) {
          const pair = stack.pop();
          const s = pair[0];
          const e = pair[1];
          if (e - s <= 1) continue;
          const ks = keys[s];
          const ke = keys[e];
          let maxD = 0;
          let idx = -1;
          for (let i = s + 1; i < e; i++) {
            const d = _keyInterpErr(ks, ke, keys[i], maxErr);
            if (d > maxD) {
              maxD = d;
              idx = i;
            }
          }
          if (idx >= 0 && maxD > maxErr) {
            keep[idx] = 1;
            stack.push([s, idx], [idx, e]);
          }
        }
      }
      segStart = segEnd + 1;
    }

    const out = [];
    for (let i = 0; i < n; i++) {
      if (keep[i]) out.push(keys[i]);
    }
    return out;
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
    thinKeys,
  };
});
