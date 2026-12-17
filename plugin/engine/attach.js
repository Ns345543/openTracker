(function (root, factory) {
  const exp = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exp;
  }
  if (root) root.OtAttach = exp;
  if (typeof window !== 'undefined') window.OtAttach = exp;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function add(a, b) { return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]; }
  function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
  function mul(a, s) { return [a[0] * s, a[1] * s, a[2] * s]; }
  function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
  function cross(a, b) {
    return [
      a[1] * b[2] - a[2] * b[1],
      a[2] * b[0] - a[0] * b[2],
      a[0] * b[1] - a[1] * b[0],
    ];
  }
  function norm(a) { return Math.hypot(a[0], a[1], a[2]); }
  function unit(a) {
    const n = norm(a);
    return n > 1e-12 ? [a[0] / n, a[1] / n, a[2] / n] : [0, 0, 1];
  }

  function matVec(R, v) {
    return [
      R[0] * v[0] + R[1] * v[1] + R[2] * v[2],
      R[3] * v[0] + R[4] * v[1] + R[5] * v[2],
      R[6] * v[0] + R[7] * v[1] + R[8] * v[2],
    ];
  }

  function matTVec(R, v) {
    return [
      R[0] * v[0] + R[3] * v[1] + R[6] * v[2],
      R[1] * v[0] + R[4] * v[1] + R[7] * v[2],
      R[2] * v[0] + R[5] * v[1] + R[8] * v[2],
    ];
  }

  function camCenter(cam) {
    return mul(matTVec(cam.R, cam.t), -1);
  }

  function rod(v, axis, angRad) {
    if (!angRad) return v.slice();
    const k = unit(axis);
    const c = Math.cos(angRad);
    const s = Math.sin(angRad);
    const kv = cross(k, v);
    const kd = dot(k, v) * (1 - c);
    return [
      v[0] * c + kv[0] * s + k[0] * kd,
      v[1] * c + kv[1] * s + k[1] * kd,
      v[2] * c + kv[2] * s + k[2] * kd,
    ];
  }

  function projectCam(cam, X, f, cx, cy, k1) {
    const px = cam.R[0] * X[0] + cam.R[1] * X[1] + cam.R[2] * X[2] + cam.t[0];
    const py = cam.R[3] * X[0] + cam.R[4] * X[1] + cam.R[5] * X[2] + cam.t[1];
    const pz = cam.R[6] * X[0] + cam.R[7] * X[1] + cam.R[8] * X[2] + cam.t[2];
    if (pz <= 1e-4) return null;
    const xn = px / pz;
    const yn = py / pz;
    const d = k1 ? 1 + k1 * (xn * xn + yn * yn) : 1;
    return {
      u: cx + f * xn * d,
      v: cy + f * yn * d,
      px,
      py,
      pz,
    };
  }

  function undistortScalar(xd, yd, k1) {
    if (!k1) return [xd, yd];
    let xn = xd, yn = yd;
    for (let i = 0; i < 4; i++) {
      const r2 = xn * xn + yn * yn;
      const d = 1 + k1 * r2;
      const fx = xn * d - xd, fy = yn * d - yd;
      const jxx = d + 2 * k1 * xn * xn, jxy = 2 * k1 * xn * yn, jyy = d + 2 * k1 * yn * yn;
      const det = jxx * jyy - jxy * jxy;
      if (Math.abs(det) < 1e-12) break;
      xn -= (jyy * fx - jxy * fy) / det;
      yn -= (-jxy * fx + jxx * fy) / det;
    }
    return [xn, yn];
  }

  function unprojectRay(cam, u, v, f, cx, cy, k1) {
    const [xn, yn] = undistortScalar((u - cx) / f, (v - cy) / f, k1);
    const dir = unit(matTVec(cam.R, [xn, yn, 1]));
    const orig = camCenter(cam);
    return { orig, dir };
  }

  function eigSmallest3(M) {
    const A = M.slice();
    const V = [1, 0, 0, 0, 1, 0, 0, 0, 1];
    for (let it = 0; it < 35; it++) {
      let p = 0, q = 1, mx = 0;
      for (let i = 0; i < 3; i++) {
        for (let j = i + 1; j < 3; j++) {
          const v = Math.abs(A[i * 3 + j]);
          if (v > mx) { mx = v; p = i; q = j; }
        }
      }
      if (mx < 1e-14) break;
      const app = A[p * 3 + p], aqq = A[q * 3 + q], apq = A[p * 3 + q];
      const tau = (aqq - app) / (2 * apq);
      const t = tau >= 0 ? 1 / (tau + Math.sqrt(1 + tau * tau)) : -1 / (-tau + Math.sqrt(1 + tau * tau));
      const c = 1 / Math.sqrt(1 + t * t), s = t * c;
      A[p * 3 + p] = app - t * apq;
      A[q * 3 + q] = aqq + t * apq;
      A[p * 3 + q] = A[q * 3 + p] = 0;
      for (let r = 0; r < 3; r++) {
        if (r !== p && r !== q) {
          const rp = A[r * 3 + p], rq = A[r * 3 + q];
          A[r * 3 + p] = A[p * 3 + r] = c * rp - s * rq;
          A[r * 3 + q] = A[q * 3 + r] = s * rp + c * rq;
        }
        const vp = V[r * 3 + p], vq = V[r * 3 + q];
        V[r * 3 + p] = c * vp - s * vq;
        V[r * 3 + q] = s * vp + c * vq;
      }
    }
    let minI = 0;
    if (A[4] < A[minI * 3 + minI]) minI = 1;
    if (A[8] < A[minI * 3 + minI]) minI = 2;
    return {
      normal: unit([V[minI], V[3 + minI], V[6 + minI]]),
      ev: [A[0], A[4], A[8]].sort((a, b) => a - b),
    };
  }

  /**
   * Distance-weighted PCA plane fit: returns { origin, normal, rms, ev }.
   */
  function fitPlane(pts, camPos, weights) {
    if (!pts.length) return null;
    let wSum = 0;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < pts.length; i++) {
      const w = weights ? weights[i] : 1;
      cx += w * pts[i][0];
      cy += w * pts[i][1];
      cz += w * pts[i][2];
      wSum += w;
    }
    if (wSum <= 1e-12) return null;
    const origin = [cx / wSum, cy / wSum, cz / wSum];

    const C = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let i = 0; i < pts.length; i++) {
      const w = weights ? weights[i] : 1;
      const dx = pts[i][0] - origin[0];
      const dy = pts[i][1] - origin[1];
      const dz = pts[i][2] - origin[2];
      C[0] += w * dx * dx; C[1] += w * dx * dy; C[2] += w * dx * dz;
      C[4] += w * dy * dy; C[5] += w * dy * dz;
      C[8] += w * dz * dz;
    }
    C[3] = C[1]; C[6] = C[2]; C[7] = C[5];

    const eig = eigSmallest3(C);
    let normal = eig.normal;
    if (camPos && dot(normal, sub(camPos, origin)) < 0) {
      normal = mul(normal, -1);
    }

    let errSq = 0;
    for (let i = 0; i < pts.length; i++) {
      const d = dot(sub(pts[i], origin), normal);
      errSq += d * d;
    }
    return {
      origin,
      normal,
      ev: eig.ev,
      rms: Math.sqrt(errSq / pts.length),
    };
  }

  /**
   * Weighted multi-scale RANSAC plane fitting with planarity eigenvalue checks
   * and 3-round IRLS refinement.
   */
  function robustPlane(pts, camPos, weights = null, items2d = null, imgW = 960) {
    const N = pts.length;
    if (N < 3) return null;

    const dists = pts.map((p) => norm(sub(p, camPos || [0, 0, 0]))).sort((a, b) => a - b);
    const medDist = dists[dists.length >> 1] || 10;

    let seed = 7919 + N;
    const rnd = () => {
      seed = (1664525 * seed + 1013904223) >>> 0;
      return seed / 4294967296;
    };

    const scales = [
      Math.max(0.015, medDist * 0.008),
      Math.max(0.025, medDist * 0.016),
      Math.max(0.045, medDist * 0.035),
    ];
    const trials = Math.min(500, Math.max(80, N * 6));
    const minArea2D = 0.0004 * imgW * imgW;

    let bestPlane = null;
    let bestTol = scales[1];
    let bestInliers = [];
    let bestWScore = -1;

    for (let s = 0; s < scales.length; s++) {
      const tol = scales[s];
      let scaleBestPlane = null;
      let scaleBestScore = -1;
      let scaleBestInl = [];
      for (let t = 0; t < trials; t++) {
        const i0 = Math.floor(rnd() * N);
        const i1 = Math.floor(rnd() * N);
        const i2 = Math.floor(rnd() * N);
        if (i0 === i1 || i1 === i2 || i0 === i2) continue;

        if (items2d && items2d[i0] && items2d[i1] && items2d[i2]) {
          const a = items2d[i0], b = items2d[i1], c = items2d[i2];
          const area2 = Math.abs((b.u - a.u) * (c.v - a.v) - (c.u - a.u) * (b.v - a.v)) * 0.5;
          if (area2 < minArea2D) continue;
        }

        const cr = cross(sub(pts[i1], pts[i0]), sub(pts[i2], pts[i0]));
        const area = norm(cr);
        if (area < 1e-6) continue;
        const n = mul(cr, 1 / area);
        const o = pts[i0];

        let wScore = 0;
        const inl = [];
        for (let k = 0; k < N; k++) {
          if (Math.abs(dot(sub(pts[k], o), n)) <= tol) {
            inl.push(k);
            wScore += weights ? weights[k] : 1;
          }
        }
        if (wScore > scaleBestScore || (wScore === scaleBestScore && inl.length > scaleBestInl.length)) {
          scaleBestScore = wScore;
          scaleBestInl = inl;
          scaleBestPlane = { origin: o, normal: n };
        }
      }
      if (scaleBestPlane && scaleBestInl.length >= Math.min(4, N)) {
        // Accept tightest scale that explains enough weighted support
        const totalW = weights ? weights.reduce((a, b) => a + b, 0) : N;
        bestPlane = scaleBestPlane;
        bestTol = tol;
        bestInliers = scaleBestInl;
        bestWScore = scaleBestScore;
        if (scaleBestScore >= totalW * 0.45 && scaleBestInl.length >= Math.min(6, N)) {
          break;
        }
      }
    }

    if (!bestPlane || bestInliers.length < Math.min(4, N)) {
      const fallback = fitPlane(pts, camPos, weights);
      if (!fallback) return null;
      return { ...fallback, inliers: N, weight: weights ? weights.reduce((a, b) => a + b, 0) : N };
    }

    // 3-pass IRLS weighted PCA refinement + planarity check
    let curPlane = fitPlane(bestInliers.map((idx) => pts[idx]), camPos, bestInliers.map((idx) => (weights ? weights[idx] : 1)));
    let curInliers = bestInliers;
    for (let pass = 0; pass < 3 && curPlane; pass++) {
      const nextInl = [];
      const nextPts = [];
      const nextW = [];
      for (let k = 0; k < N; k++) {
        const d = Math.abs(dot(sub(pts[k], curPlane.origin), curPlane.normal));
        if (d <= bestTol * 1.25) {
          nextInl.push(k);
          nextPts.push(pts[k]);
          const wBase = weights ? weights[k] : 1;
          nextW.push(wBase / (1 + (d / Math.max(1e-4, bestTol)) ** 2));
        }
      }
      if (nextInl.length < 4) break;
      const ref = fitPlane(nextPts, camPos, nextW);
      if (!ref) break;
      curPlane = ref;
      curInliers = nextInl;
    }

    const totalWeight = curInliers.reduce((acc, idx) => acc + (weights ? weights[idx] : 1), 0);
    return {
      ...curPlane,
      inliers: curInliers.length,
      inlierIdx: curInliers,
      weight: totalWeight,
      wScore: bestWScore,
    };
  }

  /**
   * Build right-handed surface basis [u, v, n] aligned to world-up and camera orientation.
   */
  function surfaceBasis(normal, camR, solveUp) {
    const camZ = [camR[6], camR[7], camR[8]]; // forward
    const camRight = [camR[0], camR[1], camR[2]];
    const camUp = [-camR[3], -camR[4], -camR[5]];
    const up = solveUp ? unit(solveUp) : [0, -1, 0]; // Y-down in ref camera -> -Y is world up

    let n = unit(normal);
    if (dot(n, camZ) > 0) n = mul(n, -1); // face toward camera

    const isHorizontal = Math.abs(dot(n, up)) > 0.55;
    let u, v;
    if (isHorizontal) {
      // Floor / tabletop plane: align u with camera right projected onto plane
      let projRight = sub(camRight, mul(n, dot(camRight, n)));
      if (norm(projRight) < 1e-4) {
        projRight = sub(camUp, mul(n, dot(camUp, n)));
      }
      u = unit(projRight);
      v = unit(cross(n, u));
      if (dot(v, camZ) > 0 && dot(v, camUp) > 0) {
        // Keep v pointing along screen-down (+Y cam) so UV aligns top->bottom
      }
      if (dot(v, camUp) > 0) v = mul(v, -1);
      u = unit(cross(v, n));
    } else {
      // Wall / vertical plane: align v with -up (screen down)
      let projDown = sub(mul(up, -1), mul(n, dot(mul(up, -1), n)));
      if (norm(projDown) < 1e-4) {
        projDown = sub(mul(camUp, -1), mul(n, dot(mul(camUp, -1), n)));
      }
      v = unit(projDown);
      u = unit(cross(v, n));
      if (dot(u, camRight) < 0) {
        u = mul(u, -1);
        v = unit(cross(n, u));
      }
    }

    return { u, v, n, stand: isHorizontal };
  }

  function tiltBasis(basis, rxDeg = 0, ryDeg = 0, spinDeg = 0) {
    const D2R = Math.PI / 180;
    let { u, v, n } = basis;
    if (rxDeg) {
      const a = rxDeg * D2R;
      v = rod(v, u, a);
      n = rod(n, u, a);
    }
    if (ryDeg) {
      const a = ryDeg * D2R;
      u = rod(u, v, a);
      n = rod(n, v, a);
    }
    if (spinDeg) {
      const a = spinDeg * D2R;
      u = rod(u, n, a);
      v = rod(v, n, a);
    }
    return { u: unit(u), v: unit(v), n: unit(n), stand: basis.stand };
  }

  function rayPlaneHit(orig, dir, planeOrig, planeNorm) {
    const denom = dot(dir, planeNorm);
    if (Math.abs(denom) < 1e-5) return null;
    const t = dot(sub(planeOrig, orig), planeNorm) / denom;
    if (t <= 0.1 || t > 500) return null;
    return add(orig, mul(dir, t));
  }

  function pointInPoly(x, y, poly) {
    let inside = false;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const xi = poly[i][0], yi = poly[i][1];
      const xj = poly[j][0], yj = poly[j][1];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi) {
        inside = !inside;
      }
    }
    return inside;
  }

  function getP(pt) {
    return pt ? (pt.p || pt.X) : null;
  }

  function isActiveOnFrame(pt, frame, maxErr) {
    if (!pt || !getP(pt)) return false;
    if (pt.a != null && pt.b != null && (frame < pt.a || frame > pt.b)) return false;
    if (maxErr != null && pt.err != null && pt.err > maxErr) return false;
    return true;
  }

  function hull2D(pts) {
    if (pts.length <= 3) return pts.slice();
    const s = pts.slice().sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    const cross2 = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    const lower = [];
    for (let i = 0; i < s.length; i++) {
      while (lower.length >= 2 && cross2(lower[lower.length - 2], lower[lower.length - 1], s[i]) <= 0) {
        lower.pop();
      }
      lower.push(s[i]);
    }
    const upper = [];
    for (let i = s.length - 1; i >= 0; i--) {
      while (upper.length >= 2 && cross2(upper[upper.length - 2], upper[upper.length - 1], s[i]) <= 0) {
        upper.pop();
      }
      upper.push(s[i]);
    }
    lower.pop();
    upper.pop();
    return lower.concat(upper);
  }

  function segDistSq(px, py, ax, ay, bx, by) {
    const dx = bx - ax, dy = by - ay;
    const l2 = dx * dx + dy * dy;
    if (l2 < 1e-12) return (px - ax) * (px - ax) + (py - ay) * (py - ay);
    const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / l2));
    const qx = ax + t * dx, qy = ay + t * dy;
    return (px - qx) * (px - qx) + (py - qy) * (py - qy);
  }

  function hullDistance(uvPts, px, py) {
    if (!uvPts.length) return 1e9;
    if (uvPts.length === 1) return Math.hypot(px - uvPts[0][0], py - uvPts[0][1]);
    if (uvPts.length === 2) return Math.sqrt(segDistSq(px, py, uvPts[0][0], uvPts[0][1], uvPts[1][0], uvPts[1][1]));
    const h = hull2D(uvPts);
    if (h.length >= 3 && pointInPoly(px, py, h)) return 0;
    let bestSq = Infinity;
    for (let i = 0; i < h.length; i++) {
      const a = h[i];
      const b = h[(i + 1) % h.length];
      const d2 = segDistSq(px, py, a[0], a[1], b[0], b[1]);
      if (d2 < bestSq) bestSq = d2;
    }
    return Math.sqrt(bestSq);
  }

  function bestSpread(items, k = 6) {
    if (items.length <= k) return items.slice();
    let cx = 0, cy = 0;
    for (let i = 0; i < items.length; i++) { cx += items[i].u; cy += items[i].v; }
    cx /= items.length; cy /= items.length;
    const chosen = [];
    const used = new Uint8Array(items.length);
    // Start from point closest to centroid
    let firstIdx = 0, firstD2 = Infinity;
    for (let i = 0; i < items.length; i++) {
      const d2 = (items[i].u - cx) ** 2 + (items[i].v - cy) ** 2;
      if (d2 < firstD2) { firstD2 = d2; firstIdx = i; }
    }
    chosen.push(items[firstIdx]);
    used[firstIdx] = 1;
    while (chosen.length < k) {
      let bestIdx = -1, bestMinD2 = -1;
      for (let i = 0; i < items.length; i++) {
        if (used[i]) continue;
        let minD2 = Infinity;
        for (let j = 0; j < chosen.length; j++) {
          const d2 = (items[i].u - chosen[j].u) ** 2 + (items[i].v - chosen[j].v) ** 2;
          if (d2 < minD2) minD2 = d2;
        }
        if (minD2 > bestMinD2) { bestMinD2 = minD2; bestIdx = i; }
      }
      if (bestIdx < 0) break;
      chosen.push(items[bestIdx]);
      used[bestIdx] = 1;
    }
    return chosen;
  }

  function visiblePointsNear(solve, x, y, frame, radiusPx, opts = {}) {
    const cam = solve.cams[frame];
    if (!cam) return [];
    const r2 = radiusPx * radiusPx;
    const pts = solve.points || [];
    const errLimit = opts.errLimit != null ? opts.errLimit : 1.2;

    const collect = (maxErr, ignoreSpan) => {
      const out = [];
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        const p = getP(pt);
        if (!p) continue;
        if (!ignoreSpan && !isActiveOnFrame(pt, frame, maxErr)) continue;
        if (ignoreSpan && maxErr != null && pt.err != null && pt.err > maxErr) continue;
        const pr = projectCam(cam, p, solve.f, solve.cx, solve.cy, solve.k1 || 0);
        if (!pr) continue;
        const d2 = (pr.u - x) * (pr.u - x) + (pr.v - y) * (pr.v - y);
        if (d2 <= r2) {
          const span = pt.a != null && pt.b != null ? (pt.b - pt.a + 1) : 120;
          const err = pt.err || 0;
          const ptQ = (Math.min(Math.max(1, span), 120) / 120) / (1 + 2.5 * err);
          out.push({ idx: i, id: pt.id, p, u: pr.u, v: pr.v, z: pr.pz, d2, err, ptQ });
        }
      }
      out.sort((a, b) => a.d2 - b.d2);
      return out;
    };

    let res = collect(errLimit, false);
    if (res.length < 4) res = collect(4.5, false);
    if (res.length < 3) res = collect(null, true);
    return res;
  }

  function pickBestLocalPlane(items, clickX, clickY, camPos, radiusPx = 160, imgW = 960, ray = null) {
    if (items.length < 4) return null;
    const sigma = Math.max(12, radiusPx * 0.6);
    const medZ = items.map((it) => it.z).sort((a, b) => a - b)[items.length >> 1] || 10;
    const maxRms = Math.max(0.05, medZ * 0.038);
    let pool = items.slice(0, 90);
    const totalW = pool.reduce((acc, it) => acc + Math.exp(-it.d2 / (2 * sigma * sigma)) * (it.ptQ || 1), 0);
    const cands = [];

    for (let peel = 0; peel < 3 && pool.length >= 4; peel++) {
      const weights = pool.map((it) => Math.exp(-it.d2 / (2 * sigma * sigma)) * (it.ptQ || 1));
      const plane = robustPlane(pool.map((it) => it.p), camPos, weights, pool, imgW);
      if (!plane || plane.inliers < (peel === 0 ? 4 : 3) || plane.rms > maxRms) break;
      if (plane.ev && plane.ev[2] > 1e-12 && plane.ev[1] < 0.015 * plane.ev[2]) {
        // Collinear strip — peel away and try next structure
        const dropSet = new Set(plane.inlierIdx || []);
        pool = pool.filter((_, idx) => !dropSet.has(idx));
        continue;
      }

      const inlIdxSet = new Set(plane.inlierIdx || []);
      const inlItems = [];
      const restItems = [];
      const tol = Math.max(0.025, medZ * 0.02);
      for (let i = 0; i < pool.length; i++) {
        const d = Math.abs(dot(sub(pool[i].p, plane.origin), plane.normal));
        if (inlIdxSet.has(i) || d <= tol) inlItems.push(pool[i]);
        else restItems.push(pool[i]);
      }
      if (inlItems.length < 4) break;

      let rayS = medZ;
      if (ray) {
        const denom = dot(plane.normal, ray.dir);
        if (Math.abs(denom) > 1e-6) {
          const hitS = dot(sub(plane.origin, ray.orig), plane.normal) / denom;
          if (hitS > 0.1) rayS = hitS;
        }
        // Reject extreme grazing angles
        if (Math.abs(dot(plane.normal, ray.dir)) < 0.08) {
          pool = restItems;
          continue;
        }
      }

      const hDist = hullDistance(inlItems.map((it) => [it.u, it.v]), clickX, clickY);
      const wSum = inlItems.reduce((acc, it) => acc + Math.exp(-it.d2 / (2 * sigma * sigma)) * (it.ptQ || 1), 0);
      cands.push({ plane, inlItems, hDist, weight: wSum, s: rayS });
      pool = restItems;
    }

    if (!cands.length) return null;
    const maxW = Math.max(...cands.map((c) => c.weight));
    if (totalW > 0 && maxW < 0.35 * totalW) return null;

    const strongInside = cands.filter((c) => c.weight >= 0.25 * maxW && c.hDist <= 0.1 * radiusPx);
    if (strongInside.length) {
      return strongInside.reduce((a, b) => (b.s < a.s ? b : a));
    }
    return cands.reduce((a, b) => {
      const sa = a.weight - 0.5 * (Math.max(0, a.hDist) / Math.max(1, radiusPx)) * maxW;
      const sb = b.weight - 0.5 * (Math.max(0, b.hDist) / Math.max(1, radiusPx)) * maxW;
      return sb > sa ? b : a;
    });
  }

  function targetAtDepth(solve, x, y, frame, z, opts = {}) {
    const cam = solve.cams[frame];
    if (!cam) return null;
    const depth = z > 0.2 ? z : 10;
    const [xn, yn] = undistortScalar((x - solve.cx) / solve.f, (y - solve.cy) / solve.f, solve.k1 || 0);
    const pCam = [xn * depth, yn * depth, depth];
    const origin = matTVec(cam.R, sub(pCam, cam.t));

    // If previous target is a confident non-weak plane whose depth at the click agrees within 35%, keep its 3D plane!
    const prev = opts.prevTarget;
    if (prev && prev.kind === 'plane' && !prev.weak) {
      const prevCamZ = matVec(cam.R, prev.origin)[2] + cam.t[2];
      if (prevCamZ > 0.2 && Math.abs(prevCamZ - depth) / depth < 0.35) {
        return {
          ...prev,
          depthChecked: true,
        };
      }
    }

    const camFwd = [cam.R[6], cam.R[7], cam.R[8]];
    const normal = mul(camFwd, -1);
    const basis = surfaceBasis(normal, cam.R, solve.up);
    return {
      kind: opts.kind || 'point',
      method: opts.method || 'auto',
      ptUse: opts.ptUse || 'auto',
      refFrame: frame,
      click: [x, y],
      origin,
      normal: basis.n,
      u: basis.u,
      v: basis.v,
      stand: false,
      z: depth,
      depthMeasured: opts.depthMeasured != null ? opts.depthMeasured : false,
      inliers: opts.inliers || 0,
      rms: opts.rms || 0,
      ptsUsed: opts.ptsUsed || [],
    };
  }

  function pickTarget(solve, x, y, frame, opts = {}) {
    const cam = solve.cams[frame];
    if (!cam) return null;
    const ptUse = opts.ptUse || 'auto';
    if (ptUse === 'one' || ptUse === 'point') {
      return pickNear(solve, x, y, frame, { ...opts, ptUse: 'one', method: opts.method || 'one' });
    }

    const cPos = camCenter(cam);
    const W = solve.width || 960;
    const ray = unprojectRay(cam, x, y, solve.f, solve.cx, solve.cy, solve.k1 || 0);
    const radii = (ptUse === 'area' || ptUse === 'best6')
      ? [0.22, 0.38, 0.55]
      : (ptUse === 'surface' || ptUse === 'best3')
        ? [0.10, 0.18, 0.28]
        : [0.06, 0.10, 0.16, 0.25];

    let near = [];
    let bestCand = null;
    for (let ri = 0; ri < radii.length; ri++) {
      const radiusPx = Math.max(36, W * radii[ri]);
      near = visiblePointsNear(solve, x, y, frame, radiusPx);
      if (near.length >= 6) {
        bestCand = pickBestLocalPlane(near, x, y, cPos, radiusPx, W, ray);
        if (bestCand && (bestCand.hDist <= W * 0.04 || bestCand.inlItems.length >= 8)) {
          break;
        }
      }
    }

    let weak = false;
    if (!bestCand && near.length >= 4) {
      const weights = near.slice(0, 80).map((it) => it.ptQ || 1);
      const plane = robustPlane(near.slice(0, 80).map((it) => it.p), cPos, weights, near.slice(0, 80), W);
      if (plane && plane.inliers >= 4 && (!plane.ev || plane.ev[2] <= 1e-12 || plane.ev[1] >= 0.004 * plane.ev[2])) {
        bestCand = { plane, inlItems: near.slice(0, Math.min(24, near.length)), hDist: 0 };
        weak = plane.inliers < 6;
      }
    }

    if (bestCand) {
      const plane = bestCand.plane;
      let hit = rayPlaneHit(ray.orig, ray.dir, plane.origin, plane.normal);
      if (!hit || norm(sub(hit, plane.origin)) > norm(sub(plane.origin, ray.orig)) * 2.5) {
        hit = plane.origin;
      }
      const basis = surfaceBasis(plane.normal, cam.R, solve.up);
      const zHit = matVec(cam.R, hit)[2] + cam.t[2];
      const usedSample = bestSpread(bestCand.inlItems, 8).map((it) => ({
        id: it.id, u: it.u, v: it.v, p: it.p,
      }));
      return {
        kind: 'plane',
        method: opts.method || 'auto',
        ptUse,
        weak,
        refFrame: frame,
        click: [x, y],
        origin: hit,
        normal: basis.n,
        u: basis.u,
        v: basis.v,
        stand: basis.stand,
        z: zHit > 0.2 ? zHit : 10,
        plane: { inliers: plane.inliers, rms: plane.rms },
        inliers: plane.inliers,
        rms: plane.rms,
        ptsUsed: usedSample,
      };
    }

    const kNear = near.slice(0, Math.min(12, near.length));
    const sigma = Math.max(kNear.length ? Math.sqrt(kNear[0].d2) * 2 : 20, W * 0.02);
    const weighted = kNear
      .map((it) => ({ z: it.z, w: Math.exp(-it.d2 / (2 * sigma * sigma)) / (0.5 + (it.err || 0)) }))
      .sort((a, b) => a.z - b.z);
    const wSum = weighted.reduce((acc, it) => acc + it.w, 0);
    let accW = 0;
    let medZ = weighted.length ? weighted[0].z : 10;
    for (let i = 0; i < weighted.length; i++) {
      accW += weighted[i].w;
      if (accW >= wSum * 0.5) {
        medZ = weighted[i].z;
        break;
      }
    }
    return targetAtDepth(solve, x, y, frame, medZ, {
      kind: 'point',
      method: opts.method || 'auto',
      ptUse,
      inliers: kNear.length,
      ptsUsed: kNear.slice(0, 6).map((it) => ({ id: it.id, u: it.u, v: it.v, p: it.p })),
    });
  }

  function pickNear(solve, x, y, frame, opts = {}) {
    const near = visiblePointsNear(solve, x, y, frame, Math.max(40, (solve.width || 960) * 0.14));
    if (!near.length) {
      return targetAtDepth(solve, x, y, frame, opts.z || 10, {
        kind: 'point',
        method: opts.method || 'one',
        ptUse: opts.ptUse || 'one',
      });
    }
    const n0 = near[0];
    return targetAtDepth(solve, x, y, frame, n0.z, {
      kind: 'point',
      method: opts.method || 'one',
      ptUse: opts.ptUse || 'one',
      inliers: 1,
      ptsUsed: [{ id: n0.id, u: n0.u, v: n0.v, p: n0.p }],
    });
  }

  function pickFromPolygon(solve, poly, frame) {
    const cam = solve.cams[frame];
    if (!cam || !poly || poly.length < 3) return null;
    const cPos = camCenter(cam);

    let cx = 0, cy = 0;
    for (let i = 0; i < poly.length; i++) {
      cx += poly[i][0];
      cy += poly[i][1];
    }
    cx /= poly.length;
    cy /= poly.length;

    const collectPoly = (ignoreSpan) => {
      const arr = [];
      const pts = solve.points || [];
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i];
        const p = getP(pt);
        if (!p) continue;
        if (!ignoreSpan && !isActiveOnFrame(pt, frame, 1.5)) continue;
        const pr = projectCam(cam, p, solve.f, solve.cx, solve.cy, solve.k1 || 0);
        if (pr && pointInPoly(pr.u, pr.v, poly)) {
          arr.push({ id: pt.id, p, u: pr.u, v: pr.v, z: pr.pz });
        }
      }
      return arr;
    };

    let inside = collectPoly(false);
    if (inside.length < 3) inside = collectPoly(true);
    if (inside.length < 3) return null;

    const plane = robustPlane(inside.map((it) => it.p), cPos);
    if (!plane || plane.inliers < 3) return null;
    const { orig, dir } = unprojectRay(cam, cx, cy, solve.f, solve.cx, solve.cy, solve.k1 || 0);
    let hit = rayPlaneHit(orig, dir, plane.origin, plane.normal);
    if (!hit) hit = plane.origin;
    const basis = surfaceBasis(plane.normal, cam.R, solve.up);
    const zHit = matVec(cam.R, hit)[2] + cam.t[2];

    return {
      kind: 'plane',
      method: 'poly',
      refFrame: frame,
      click: [cx, cy],
      poly: poly.slice(),
      origin: hit,
      normal: basis.n,
      u: basis.u,
      v: basis.v,
      stand: basis.stand,
      z: zHit > 0.2 ? zHit : 10,
      plane: { inliers: plane.inliers, rms: plane.rms },
      inliers: plane.inliers,
      rms: plane.rms,
      ptsUsed: bestSpread(inside, 10).map((it) => ({ id: it.id, u: it.u, v: it.v, p: it.p })),
    };
  }

  function pickFromPoints(solve, pointIdsOrIdx, frame, opts = {}) {
    const cam = solve.cams[frame];
    if (!cam) return null;
    const cPos = camCenter(cam);
    const byId = new Map();
    (solve.points || []).forEach((pt, idx) => byId.set(pt.id != null ? pt.id : idx, getP(pt)));

    const items = [];
    for (const id of pointIdsOrIdx) {
      let p = null;
      let resolvedId = id;
      if (Array.isArray(id)) {
        p = id;
        resolvedId = null;
      } else if (byId.has(id)) {
        p = byId.get(id);
      } else if (solve.points && solve.points[id]) {
        p = getP(solve.points[id]);
        resolvedId = solve.points[id].id != null ? solve.points[id].id : id;
      }
      if (p) {
        const pr = projectCam(cam, p, solve.f, solve.cx, solve.cy, solve.k1 || 0);
        items.push({ id: resolvedId, p, u: pr ? pr.u : solve.cx, v: pr ? pr.v : solve.cy });
      }
    }
    if (!items.length) return null;
    const pts3 = items.map((it) => it.p);

    const mean = pts3.reduce((acc, p) => add(acc, p), [0, 0, 0]).map((v) => v / pts3.length);
    const prMean = projectCam(cam, mean, solve.f, solve.cx, solve.cy, solve.k1 || 0);

    if (pts3.length >= 3) {
      const spreadItems = bestSpread(items, 12);
      const fit = fitPlane(spreadItems.map((it) => it.p), cPos);
      if (fit) {
        const basis = surfaceBasis(fit.normal, cam.R, solve.up);
        return {
          kind: 'plane',
          method: opts.method || 'points',
          refFrame: frame,
          click: prMean ? [prMean.u, prMean.v] : [solve.cx, solve.cy],
          origin: mean,
          normal: basis.n,
          u: basis.u,
          v: basis.v,
          stand: basis.stand,
          z: prMean ? prMean.pz : 10,
          plane: { inliers: pts3.length, rms: fit.rms },
          inliers: pts3.length,
          rms: fit.rms,
          ptsUsed: spreadItems.map((it) => ({ id: it.id, u: it.u, v: it.v, p: it.p })),
        };
      }
    }

    const z = prMean ? prMean.pz : 10;
    return targetAtDepth(
      solve,
      prMean ? prMean.u : solve.cx,
      prMean ? prMean.v : solve.cy,
      frame,
      z,
      {
        kind: 'point',
        method: opts.method || 'points',
        inliers: pts3.length,
        ptsUsed: items.map((it) => ({ id: it.id, u: it.u, v: it.v, p: it.p })),
      }
    );
  }

  function rotateLocal(target, rxDeg, ryDeg, spinDeg) {
    const basis = tiltBasis(
      { u: target.u, v: target.v, n: target.normal, stand: target.stand },
      rxDeg,
      ryDeg,
      spinDeg
    );
    return {
      ...target,
      u: basis.u,
      v: basis.v,
      normal: basis.n,
    };
  }

  function nudge(target, dx, dy, dz) {
    const shift = add(add(mul(target.u, dx), mul(target.v, dy)), mul(target.normal, dz));
    return {
      ...target,
      origin: add(target.origin, shift),
    };
  }

  /**
   * Project 3D target plane/box across all frames, interpolate short behind-camera gaps,
   * and apply temporal smoothing.
   */
  function buildTrack(target, solve, opts = {}) {
    if (!target || !solve || !solve.cams || !solve.cams.length) return null;
    const refFrame = Math.max(0, Math.min(solve.frames - 1, target.refFrame || 0));
    const camRef = solve.cams[refFrame];

    let curTarget = rotateLocal(
      nudge(target, opts.dx || 0, opts.dy || 0, opts.dz || 0),
      opts.rx || 0,
      opts.ry || 0,
      opts.spin || 0
    );

    const sizeFrac = (opts.size != null ? opts.size : 25) / 100;
    const aspect = opts.aspect && opts.aspect > 0 ? opts.aspect : 1.0;

    // Upright floor "stand" orientation when requested for 3D upright labels/boxes
    let boxU = curTarget.u;
    let boxV = curTarget.v;
    let boxN = curTarget.normal;
    if (opts.stand && curTarget.stand && curTarget.kind === 'plane') {
      const up = solve.up ? unit(solve.up) : [0, -1, 0];
      boxV = mul(up, -1); // screen down = +Y
      boxN = unit(cross(boxU, boxV));
      if (dot(boxN, sub(camCenter(camRef), curTarget.origin)) < 0) {
        boxN = mul(boxN, -1);
      }
      boxU = unit(cross(boxV, boxN));
    }

    const prRef = projectCam(camRef, curTarget.origin, solve.f, solve.cx, solve.cy, solve.k1 || 0);
    const refZ = prRef ? prRef.pz : curTarget.z || 10;
    // Compute world half-width so box matches sizeFrac of image width at refFrame
    const halfW = (sizeFrac * solve.width * refZ) / (2 * solve.f);
    const halfH = halfW * aspect;

    let worldOrigin = curTarget.origin;
    if (opts.stand && curTarget.stand && curTarget.kind === 'plane') {
      // Lift center by halfH along up so base sits on floor plane
      worldOrigin = add(curTarget.origin, mul(boxV, -halfH));
    }

    const worldCorners = [
      add(worldOrigin, add(mul(boxU, -halfW), mul(boxV, -halfH))), // UL
      add(worldOrigin, add(mul(boxU, halfW), mul(boxV, -halfH))),  // UR
      add(worldOrigin, add(mul(boxU, halfW), mul(boxV, halfH))),   // LR
      add(worldOrigin, add(mul(boxU, -halfW), mul(boxV, halfH))),  // LL
    ];

    const W = solve.width, H = solve.height;
    const rawFrames = [];
    let droppedCorners = 0;

    for (let fr = 0; fr < solve.frames; fr++) {
      const cam = solve.cams[fr];
      const prC = projectCam(cam, worldOrigin, solve.f, solve.cx, solve.cy, solve.k1 || 0);
      const prR = projectCam(
        cam,
        add(worldOrigin, mul(boxU, halfW)),
        solve.f,
        solve.cx,
        solve.cy,
        solve.k1 || 0
      );

      const corners = [];
      let allCornersFront = true;
      let onScreen = true;
      const minZ = Math.max(0.05 * refZ, 0.08);
      for (let c = 0; c < 4; c++) {
        const pr = projectCam(cam, worldCorners[c], solve.f, solve.cx, solve.cy, solve.k1 || 0);
        if (!pr || pr.pz < minZ) {
          allCornersFront = false;
          onScreen = false;
          // Ray-clip corner segment from worldOrigin to worldCorners[c] onto z = minZ in camera space
          const p0 = add(matVec(cam.R, worldOrigin), cam.t);
          const p1 = add(matVec(cam.R, worldCorners[c]), cam.t);
          const dz = p1[2] - p0[2];
          if (p0[2] > minZ && Math.abs(dz) > 1e-6) {
            const t = Math.max(0, Math.min(1, (minZ - p0[2]) / dz));
            const px = p0[0] + (p1[0] - p0[0]) * t;
            const py = p0[1] + (p1[1] - p0[1]) * t;
            const d = solve.k1 ? 1 + solve.k1 * ((px / minZ) ** 2 + (py / minZ) ** 2) : 1;
            corners.push([solve.cx + solve.f * (px / minZ) * d, solve.cy + solve.f * (py / minZ) * d, minZ]);
          } else {
            corners.push(null);
          }
        } else {
          corners.push([pr.u, pr.v, pr.pz]);
          if (pr.u < -W * 0.1 || pr.u > W * 1.1 || pr.v < -H * 0.1 || pr.v > H * 1.1) {
            onScreen = false;
          }
        }
      }
      if (!allCornersFront || !onScreen) droppedCorners++;

      let rot = 0;
      if (prC && prR) {
        rot = (Math.atan2(prR.v - prC.v, prR.u - prC.u) * 180) / Math.PI;
      }
      const scale = prC ? (refZ / prC.pz) * 100 : null;

      rawFrames.push({
        frame: fr,
        valid: !!prC,
        allCornersFront,
        onScreen,
        cx: prC ? prC.u : null,
        cy: prC ? prC.v : null,
        z: prC ? prC.pz : null,
        scale,
        rot,
        corners,
      });
    }

    // Fill gaps where center is behind camera via linear interpolation / edge hold
    const validIdx = rawFrames.map((f, i) => (f.valid ? i : -1)).filter((i) => i >= 0);
    if (validIdx.length > 0 && validIdx.length < rawFrames.length) {
      for (let fr = 0; fr < rawFrames.length; fr++) {
        if (rawFrames[fr].valid) continue;
        let prev = -1, next = -1;
        for (let j = fr - 1; j >= 0; j--) if (rawFrames[j].valid) { prev = j; break; }
        for (let j = fr + 1; j < rawFrames.length; j++) if (rawFrames[j].valid) { next = j; break; }
        if (prev >= 0 && next >= 0) {
          const a = (fr - prev) / (next - prev);
          const A = rawFrames[prev], B = rawFrames[next];
          rawFrames[fr].cx = A.cx + (B.cx - A.cx) * a;
          rawFrames[fr].cy = A.cy + (B.cy - A.cy) * a;
          rawFrames[fr].z = A.z + (B.z - A.z) * a;
          rawFrames[fr].scale = A.scale + (B.scale - A.scale) * a;
          rawFrames[fr].rot = A.rot + (B.rot - A.rot) * a;
        } else {
          const src = rawFrames[prev >= 0 ? prev : next];
          rawFrames[fr].cx = src.cx;
          rawFrames[fr].cy = src.cy;
          rawFrames[fr].z = src.z;
          rawFrames[fr].scale = src.scale;
          rawFrames[fr].rot = src.rot;
        }
      }
    }

    const track = {
      refFrame,
      aspect,
      halfW,
      halfH,
      worldOrigin,
      worldCorners,
      Cc: worldOrigin,
      C3: worldCorners,
      W3: halfW * 2,
      H3: halfH * 2,
      basis: { u: boxU, v: boxV, n: boxN, stand: curTarget.stand },
      moveBasis: { u: target.u, v: target.v, n: target.normal },
      target: curTarget,
      frames: rawFrames,
      dropoutRate: droppedCorners / Math.max(1, solve.frames),
    };

    if (opts.smooth && opts.smooth > 0) {
      return smooth(track, opts.smooth);
    }
    return track;
  }

  function smooth(track, radius) {
    if (!track || !track.frames || !track.frames.length || !radius) return track;
    const rad = Math.max(1, Math.min(12, Math.round(radius)));
    const F = track.frames.length;
    const sigma = rad * 0.6 + 0.5;
    const out = track.frames.map((fr) => ({
      ...fr,
      corners: fr.corners.map((c) => (c ? c.slice() : null)),
    }));

    for (let i = 0; i < F; i++) {
      let wCenter = 0, sx = 0, sy = 0, ss = 0, sSin = 0, sCos = 0;
      const cSum = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
      const cW = [0, 0, 0, 0];

      for (let k = -rad; k <= rad; k++) {
        const j = Math.max(0, Math.min(F - 1, i + k));
        const w = Math.exp(-(k * k) / (2 * sigma * sigma));
        const src = track.frames[j];
        if (src.cx != null && src.cy != null) {
          wCenter += w;
          sx += src.cx * w;
          sy += src.cy * w;
          ss += (src.scale || 100) * w;
          const r = ((src.rot || 0) * Math.PI) / 180;
          sSin += Math.sin(r) * w;
          sCos += Math.cos(r) * w;
        }
        for (let ci = 0; ci < 4; ci++) {
          const corner = src.corners[ci];
          if (corner) {
            cSum[ci][0] += corner[0] * w;
            cSum[ci][1] += corner[1] * w;
            cSum[ci][2] += corner[2] * w;
            cW[ci] += w;
          }
        }
      }

      if (wCenter > 0) {
        out[i].cx = sx / wCenter;
        out[i].cy = sy / wCenter;
        out[i].scale = ss / wCenter;
        out[i].rot = (Math.atan2(sSin, sCos) * 180) / Math.PI;
      }
      for (let ci = 0; ci < 4; ci++) {
        if (cW[ci] > 0 && out[i].corners[ci]) {
          out[i].corners[ci] = [
            cSum[ci][0] / cW[ci],
            cSum[ci][1] / cW[ci],
            cSum[ci][2] / cW[ci],
          ];
        }
      }
    }

    return { ...track, frames: out };
  }

  function sample(track, frame) {
    if (!track || !track.frames || !track.frames.length) return null;
    const idx = Math.max(0, Math.min(track.frames.length - 1, Math.round(frame)));
    return track.frames[idx];
  }

  /**
   * Compute largest safe box size (% of frame width) whose 4 corners stay in front of camera.
   */
  function computeSizeMax(target, solve, opts = {}) {
    if (!target || !solve) return 100;
    let lo = 10, hi = 180, best = 40;
    for (let it = 0; it < 10; it++) {
      const mid = (lo + hi) * 0.5;
      const tr = buildTrack(target, solve, { ...opts, size: mid, smooth: 0 });
      if (tr && tr.dropoutRate <= 0.05) {
        best = mid;
        lo = mid;
      } else {
        hi = mid;
      }
    }
    return Math.max(15, Math.min(180, Math.round(best)));
  }

  return {
    pickTarget,
    pickNear,
    pickFromPolygon,
    pickFromPoints,
    targetAtDepth,
    robustPlane,
    fitPlane,
    surfaceBasis,
    tiltBasis,
    rotateLocal,
    nudge,
    buildTrack,
    computeSizeMax,
    smooth,
    sample,
    projectCam,
    unprojectRay,
    hullDistance,
    bestSpread,
  };
});
