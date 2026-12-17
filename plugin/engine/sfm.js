'use strict';

const {
  eye3,
  add3,
  sub3,
  scale3,
  dot3,
  cross3,
  norm3,
  unit3,
  mat3Mul,
  mat3MulT,
  mat3TMul,
  mat3T,
  mat3Vec,
  mat3TVec,
  det3,
  expSO3,
  logSO3,
  eigSym,
  svd3,
  orthonormalize,
  solveDense,
} = require('./linalg');
const { bundleAdjust, undistortNorm, projectPoint } = require('./ba');

function rngSeeded(seed = 1337) {
  let s = seed >>> 0;
  return () => {
    s = (1664525 * s + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

function median(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

function getTrackPt(tr, frame) {
  const rel = frame - tr.start;
  if (rel < 0 || rel >= tr.len) return null;
  const idx = rel * 2;
  return [tr.pts[idx], tr.pts[idx + 1]];
}

function toBearing(u, v, f, cx, cy, k1) {
  const xd = (u - cx) / f;
  const yd = (v - cy) / f;
  const [xn, yn] = undistortNorm(xd, yd, k1);
  return [xn, yn, 1];
}

function triangulateTwoView(cam1, cam2, b1, b2) {
  const d1 = unit3(mat3TVec(cam1.R, b1));
  const d2 = unit3(mat3TVec(cam2.R, b2));
  const c1 = scale3(mat3TVec(cam1.R, cam1.t), -1);
  const c2 = scale3(mat3TVec(cam2.R, cam2.t), -1);

  const cosA = dot3(d1, d2);
  const denom = 1 - cosA * cosA;
  if (denom < 1e-7) return null;

  const w = sub3(c1, c2);
  const d1w = dot3(d1, w);
  const d2w = dot3(d2, w);

  const alpha = (cosA * d2w - d1w) / denom;
  const beta = (d2w - cosA * d1w) / denom;
  if (alpha <= 1e-4 || beta <= 1e-4) return null;

  const p1 = add3(c1, scale3(d1, alpha));
  const p2 = add3(c2, scale3(d2, beta));
  const X = scale3(add3(p1, p2), 0.5);

  const q1 = add3(mat3Vec(cam1.R, X), cam1.t);
  const q2 = add3(mat3Vec(cam2.R, X), cam2.t);
  if (q1[2] <= 1e-4 || q2[2] <= 1e-4) return null;

  const parallaxRad = Math.acos(Math.max(-1, Math.min(1, cosA)));
  return { X, parallaxRad };
}

function triangulateMulti(camList, uvList, f, cx, cy, k1) {
  if (camList.length < 2) return null;
  let bestInit = null;
  let maxPar = 0;
  for (let i = 0; i < camList.length; i++) {
    const b1 = toBearing(uvList[i][0], uvList[i][1], f, cx, cy, k1);
    for (let j = i + 1; j < camList.length; j++) {
      const b2 = toBearing(uvList[j][0], uvList[j][1], f, cx, cy, k1);
      const tri = triangulateTwoView(camList[i], camList[j], b1, b2);
      if (tri && tri.parallaxRad > maxPar) {
        maxPar = tri.parallaxRad;
        bestInit = tri.X;
      }
    }
  }
  if (!bestInit) return null;

  let X = bestInit;
  for (let it = 0; it < 4; it++) {
    const H = new Float64Array(9);
    const g = new Float64Array(3);
    let cost = 0;
    for (let i = 0; i < camList.length; i++) {
      const pr = projectPoint(camList[i], X, f, cx, cy, k1);
      if (!pr) return null;
      const du = pr.u - uvList[i][0];
      const dv = pr.v - uvList[i][1];
      cost += du * du + dv * dv;
      const invZ = 1 / pr.pz;
      const d = pr.d;
      const s00 = f * (d + 2 * k1 * pr.xn * pr.xn) * invZ;
      const s01 = f * (2 * k1 * pr.xn * pr.yn) * invZ;
      const s02 = -f * (d * pr.xn + 2 * k1 * pr.xn * (pr.xn * pr.xn + pr.yn * pr.yn)) * invZ;
      const s10 = s01;
      const s11 = f * (d + 2 * k1 * pr.yn * pr.yn) * invZ;
      const s12 = -f * (d * pr.yn + 2 * k1 * pr.yn * (pr.xn * pr.xn + pr.yn * pr.yn)) * invZ;
      const R = camList[i].R;
      const j00 = s00 * R[0] + s01 * R[3] + s02 * R[6];
      const j01 = s00 * R[1] + s01 * R[4] + s02 * R[7];
      const j02 = s00 * R[2] + s01 * R[5] + s02 * R[8];
      const j10 = s10 * R[0] + s11 * R[3] + s12 * R[6];
      const j11 = s10 * R[1] + s11 * R[4] + s12 * R[7];
      const j12 = s10 * R[2] + s11 * R[5] + s12 * R[8];

      g[0] += j00 * du + j10 * dv;
      g[1] += j01 * du + j11 * dv;
      g[2] += j02 * du + j12 * dv;
      H[0] += j00 * j00 + j10 * j10;
      H[1] += j00 * j01 + j10 * j11;
      H[2] += j00 * j02 + j10 * j12;
      H[4] += j01 * j01 + j11 * j11;
      H[5] += j01 * j02 + j11 * j12;
      H[8] += j02 * j02 + j12 * j12;
    }
    H[3] = H[1];
    H[6] = H[2];
    H[7] = H[5];
    H[0] += 1e-6;
    H[4] += 1e-6;
    H[8] += 1e-6;
    const dx = solveDense(H, [-g[0], -g[1], -g[2]], 3);
    if (!dx) break;
    X = [X[0] + dx[0], X[1] + dx[1], X[2] + dx[2]];
    if (dx[0] * dx[0] + dx[1] * dx[1] + dx[2] * dx[2] < 1e-10) break;
  }

  let sumSq = 0;
  for (let i = 0; i < camList.length; i++) {
    const pr = projectPoint(camList[i], X, f, cx, cy, k1);
    if (!pr || pr.pz <= 1e-4) return null;
    const du = pr.u - uvList[i][0];
    const dv = pr.v - uvList[i][1];
    sumSq += du * du + dv * dv;
  }
  return {
    X,
    rms: Math.sqrt(sumSq / camList.length),
    parallaxRad: maxPar,
  };
}

function normalizePts2D(pts) {
  let mx = 0, my = 0;
  for (let i = 0; i < pts.length; i++) {
    mx += pts[i][0];
    my += pts[i][1];
  }
  mx /= pts.length;
  my /= pts.length;
  let md = 0;
  for (let i = 0; i < pts.length; i++) {
    md += Math.hypot(pts[i][0] - mx, pts[i][1] - my);
  }
  md /= pts.length;
  const s = md > 1e-9 ? Math.SQRT2 / md : 1;
  const norm = pts.map(([x, y]) => [(x - mx) * s, (y - my) * s]);
  const T = [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1];
  return { norm, T };
}

function solve8Point(n1, T1, n2, T2, sampleIdx, weights = null) {
  const AtA = new Float64Array(81);
  for (let k = 0; k < sampleIdx.length; k++) {
    const idx = sampleIdx[k];
    const w = weights ? weights[k] : 1;
    if (!(w > 0)) continue;
    const x1 = n1[idx][0], y1 = n1[idx][1];
    const x2 = n2[idx][0], y2 = n2[idx][1];
    const r = [
      x2 * x1, x2 * y1, x2,
      y2 * x1, y2 * y1, y2,
      x1, y1, 1,
    ];
    for (let i = 0; i < 9; i++) {
      const ri = r[i] * w;
      for (let j = i; j < 9; j++) {
        AtA[i * 9 + j] += ri * r[j];
      }
    }
  }
  for (let i = 0; i < 9; i++) {
    for (let j = 0; j < i; j++) AtA[i * 9 + j] = AtA[j * 9 + i];
  }
  const { vecs } = eigSym(AtA, 9, 80);
  const Fn = vecs[8]; // smallest eigenvalue eigenvector
  // Unnormalize: F = T2^T * Fn * T1
  const F = mat3TMul(T2, mat3Mul(Fn, T1));
  const { U, S, V } = svd3(F);
  const sAvg = 0.5 * (S[0] + S[1]);
  if (sAvg < 1e-12) return null;
  // Project onto Essential manifold: diag(1, 1, 0)
  const diag = [1, 0, 0, 0, 1, 0, 0, 0, 0];
  return mat3MulT(mat3Mul(U, diag), V);
}

function decomposeE(E) {
  const { U, V } = svd3(E);
  let Uf = U;
  let Vf = V;
  if (det3(Uf) < 0) Uf = [U[0], U[1], -U[2], U[3], U[4], -U[5], U[6], U[7], -U[8]];
  if (det3(Vf) < 0) Vf = [V[0], V[1], -V[2], V[3], V[4], -V[5], V[6], V[7], -V[8]];

  const W = [0, -1, 0, 1, 0, 0, 0, 0, 1];
  const Wt = [0, 1, 0, -1, 0, 0, 0, 0, 1];
  const R1 = orthonormalize(mat3MulT(mat3Mul(Uf, W), Vf));
  const R2 = orthonormalize(mat3MulT(mat3Mul(Uf, Wt), Vf));
  const tPos = unit3([Uf[2], Uf[5], Uf[8]]);
  const tNeg = scale3(tPos, -1);

  return [
    { R: R1, t: tPos },
    { R: R1, t: tNeg },
    { R: R2, t: tPos },
    { R: R2, t: tNeg },
  ];
}

function sampsonScore(E, b1, b2, f, threshPx) {
  const threshSq = threshPx * threshPx;
  const fSq = f * f;
  const inliers = [];
  let sumErr = 0;

  for (let i = 0; i < b1.length; i++) {
    const p1 = b1[i], p2 = b2[i];
    const ex0 = E[0] * p1[0] + E[1] * p1[1] + E[2];
    const ex1 = E[3] * p1[0] + E[4] * p1[1] + E[5];
    const ex2 = E[6] * p1[0] + E[7] * p1[1] + E[8];

    const etx0 = E[0] * p2[0] + E[3] * p2[1] + E[6];
    const etx1 = E[1] * p2[0] + E[4] * p2[1] + E[7];

    const c = p2[0] * ex0 + p2[1] * ex1 + ex2;
    const denom = ex0 * ex0 + ex1 * ex1 + etx0 * etx0 + etx1 * etx1;
    const errSq = denom > 1e-18 ? (c * c * fSq) / denom : 1e9;
    if (errSq < threshSq) {
      inliers.push(i);
      sumErr += errSq;
    }
  }
  return { inliers, sumErr };
}

function estimateTwoViewE(uv1, uv2, f, cx, cy, k1, iters = 700, threshPx = 2.5) {
  const N = uv1.length;
  if (N < 16) return null;

  const b1 = new Array(N);
  const b2 = new Array(N);
  for (let i = 0; i < N; i++) {
    b1[i] = toBearing(uv1[i][0], uv1[i][1], f, cx, cy, k1);
    b2[i] = toBearing(uv2[i][0], uv2[i][1], f, cx, cy, k1);
  }
  const { norm: n1, T: T1 } = normalizePts2D(b1);
  const { norm: n2, T: T2 } = normalizePts2D(b2);

  const rand = rngSeeded(42 + N);
  let bestE = null;
  let bestInliers = [];
  let bestErr = Infinity;

  const sample = new Array(8);
  for (let it = 0; it < iters; it++) {
    for (let k = 0; k < 8; k++) {
      let idx;
      let dup = true;
      let guard = 0;
      while (dup && guard++ < 20) {
        idx = Math.floor(rand() * N);
        dup = false;
        for (let m = 0; m < k; m++) {
          if (sample[m] === idx) {
            dup = true;
            break;
          }
        }
      }
      sample[k] = idx;
    }
    const E = solve8Point(n1, T1, n2, T2, sample);
    if (!E) continue;
    const sc = sampsonScore(E, b1, b2, f, threshPx);
    if (
      sc.inliers.length > bestInliers.length ||
      (sc.inliers.length === bestInliers.length && sc.sumErr < bestErr)
    ) {
      bestInliers = sc.inliers;
      bestErr = sc.sumErr;
      bestE = E;
    }
  }
  if (!bestE || bestInliers.length < 12) return null;

  // 2-round IRLS Essential refit on inliers (matching Tether 3D essential8 refit)
  const fSq = f * f;
  for (let refit = 0; refit < 2; refit++) {
    if (bestInliers.length < 8) break;
    const weights = new Float64Array(bestInliers.length);
    for (let k = 0; k < bestInliers.length; k++) {
      const idx = bestInliers[k];
      const p1 = b1[idx], p2 = b2[idx];
      const ex0 = bestE[0] * p1[0] + bestE[1] * p1[1] + bestE[2];
      const ex1 = bestE[3] * p1[0] + bestE[4] * p1[1] + bestE[5];
      const ex2 = bestE[6] * p1[0] + bestE[7] * p1[1] + bestE[8];
      const etx0 = bestE[0] * p2[0] + bestE[3] * p2[1] + bestE[6];
      const etx1 = bestE[1] * p2[0] + bestE[4] * p2[1] + bestE[7];
      const c = p2[0] * ex0 + p2[1] * ex1 + ex2;
      const denom = ex0 * ex0 + ex1 * ex1 + etx0 * etx0 + etx1 * etx1;
      const err = denom > 1e-18 ? Math.sqrt((c * c * fSq) / denom) : threshPx;
      weights[k] = 1 / (1 + err / Math.max(0.5, threshPx * 0.5));
    }
    const Eref = solve8Point(n1, T1, n2, T2, bestInliers, weights);
    if (!Eref) break;
    const scRef = sampsonScore(Eref, b1, b2, f, threshPx);
    if (
      scRef.inliers.length > bestInliers.length ||
      (scRef.inliers.length >= bestInliers.length && scRef.sumErr < bestErr)
    ) {
      bestE = Eref;
      bestInliers = scRef.inliers;
      bestErr = scRef.sumErr;
    }
  }

  // Pick cheirality-consistent pose candidate
  const cam1 = { R: eye3(), t: [0, 0, 0] };
  const cands = decomposeE(bestE);
  let bestCand = null;
  let bestScore = -1;

  for (let c = 0; c < cands.length; c++) {
    const cam2 = cands[c];
    const pts = [];
    const parAngles = [];
    const inlIdx = [];
    for (let k = 0; k < bestInliers.length; k++) {
      const idx = bestInliers[k];
      const tri = triangulateTwoView(cam1, cam2, b1[idx], b2[idx]);
      if (!tri) continue;
      const pr1 = projectPoint(cam1, tri.X, f, cx, cy, k1);
      const pr2 = projectPoint(cam2, tri.X, f, cx, cy, k1);
      if (!pr1 || !pr2) continue;
      const e1 = Math.hypot(pr1.u - uv1[idx][0], pr1.v - uv1[idx][1]);
      const e2 = Math.hypot(pr2.u - uv2[idx][0], pr2.v - uv2[idx][1]);
      if (e1 < threshPx * 2 && e2 < threshPx * 2) {
        pts.push(tri.X);
        parAngles.push(tri.parallaxRad);
        inlIdx.push(idx);
      }
    }
    const medParDeg = (median(parAngles) * 180) / Math.PI;
    const score = inlIdx.length * Math.min(1.5, Math.max(0.05, medParDeg / 3.0));
    if (inlIdx.length >= 10 && score > bestScore) {
      bestScore = score;
      bestCand = {
        cam1,
        cam2,
        pts,
        inlIdx,
        medParDeg,
        score,
      };
    }
  }
  return bestCand;
}

/**
 * Pure-rotation Kabsch alignment fallback for nodal pans or near-zero baseline.
 */
function estimateRotationOnly(uv1, uv2, f, cx, cy, k1) {
  const N = uv1.length;
  if (N < 6) return null;
  const b1 = uv1.map(([u, v]) => unit3(toBearing(u, v, f, cx, cy, k1)));
  const b2 = uv2.map(([u, v]) => unit3(toBearing(u, v, f, cx, cy, k1)));
  // H = sum(b2 * b1^T) -> R * b1 ~ b2 => R = U * V^T
  const H = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < N; i++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        H[r * 3 + c] += b2[i][r] * b1[i][c];
      }
    }
  }
  const { U, V } = svd3(H);
  let R = mat3MulT(U, V);
  if (det3(R) < 0) {
    const Uf = [U[0], U[1], -U[2], U[3], U[4], -U[5], U[6], U[7], -U[8]];
    R = orthonormalize(mat3MulT(Uf, V));
  } else {
    R = orthonormalize(R);
  }
  return R;
}

/**
 * Iterative Huber-weighted Gauss-Newton PnP pose refinement + DLT RANSAC initializer.
 */
function resect(obs3D2D, camInit, f, cx, cy, k1, threshPx = 3.5) {
  const N = obs3D2D.length;
  if (N < 4) return null;

  function refineGN(initCam, hubers) {
    let R = initCam.R.slice();
    let t = initCam.t.slice();

    for (let h = 0; h < hubers.length; h++) {
      const delta = hubers[h];
      for (let it = 0; it < 6; it++) {
        const H = new Float64Array(36);
        const g = new Float64Array(6);
        let used = 0;

        for (let i = 0; i < N; i++) {
          const item = obs3D2D[i];
          const pr = projectPoint({ R, t }, item.X, f, cx, cy, k1);
          if (!pr) continue;
          const du = pr.u - item.u;
          const dv = pr.v - item.v;
          const err = Math.hypot(du, dv);
          const w = err <= delta ? 1 : delta / err;
          used++;

          const invZ = 1 / pr.pz;
          const xn = pr.xn, yn = pr.yn;
          const dx_dxn = pr.d + (k1 ? 2 * k1 * xn * xn : 0);
          const dx_dyn = k1 ? 2 * k1 * xn * yn : 0;
          const dy_dyn = pr.d + (k1 ? 2 * k1 * yn * yn : 0);

          const s00 = f * dx_dxn * invZ;
          const s01 = f * dx_dyn * invZ;
          const s02 = -f * (dx_dxn * xn + dx_dyn * yn) * invZ;
          const s10 = dx_dyn * f * invZ;
          const s11 = f * dy_dyn * invZ;
          const s12 = -f * (dx_dyn * xn + dy_dyn * yn) * invZ;

          const qx = pr.qx, qy = pr.qy, qz = pr.qz;
          const jc0 = [-s01 * qz + s02 * qy, s00 * qz - s02 * qx, -s00 * qy + s01 * qx, s00, s01, s02];
          const jc1 = [-s11 * qz + s12 * qy, s10 * qz - s12 * qx, -s10 * qy + s11 * qx, s10, s11, s12];

          for (let a = 0; a < 6; a++) {
            g[a] += w * (jc0[a] * du + jc1[a] * dv);
            for (let b = a; b < 6; b++) {
              H[a * 6 + b] += w * (jc0[a] * jc0[b] + jc1[a] * jc1[b]);
            }
          }
        }
        if (used < 4) return null;
        for (let a = 0; a < 6; a++) {
          H[a * 6 + a] += 1e-6;
          for (let b = 0; b < a; b++) H[a * 6 + b] = H[b * 6 + a];
        }
        const rhs = [-g[0], -g[1], -g[2], -g[3], -g[4], -g[5]];
        const dx = solveDense(H, rhs, 6);
        if (!dx) break;
        const dR = expSO3([dx[0], dx[1], dx[2]]);
        R = orthonormalize(mat3Mul(dR, R));
        t = [t[0] + dx[3], t[1] + dx[4], t[2] + dx[5]];
        if (dx[0] * dx[0] + dx[1] * dx[1] + dx[2] * dx[2] + dx[3] * dx[3] + dx[4] * dx[4] + dx[5] * dx[5] < 1e-10) {
          break;
        }
      }
    }

    let inliers = 0;
    let sumSq = 0;
    for (let i = 0; i < N; i++) {
      const pr = projectPoint({ R, t }, obs3D2D[i].X, f, cx, cy, k1);
      if (!pr) continue;
      const e = Math.hypot(pr.u - obs3D2D[i].u, pr.v - obs3D2D[i].v);
      if (e <= threshPx) {
        inliers++;
        sumSq += e * e;
      }
    }
    return {
      cam: { R, t },
      inliers,
      rms: inliers ? Math.sqrt(sumSq / inliers) : Infinity,
    };
  }

  // Linear DLT PnP candidate from 6 correspondences
  function dltPnP(sampleIdx) {
    const AtA = new Float64Array(144);
    for (let k = 0; k < sampleIdx.length; k++) {
      const it = obs3D2D[sampleIdx[k]];
      const [xn, yn] = undistortNorm((it.u - cx) / f, (it.v - cy) / f, k1);
      const X = it.X[0], Y = it.X[1], Z = it.X[2];
      const r1 = [X, Y, Z, 1, 0, 0, 0, 0, -xn * X, -xn * Y, -xn * Z, -xn];
      const r2 = [0, 0, 0, 0, X, Y, Z, 1, -yn * X, -yn * Y, -yn * Z, -yn];
      for (let i = 0; i < 12; i++) {
        for (let j = i; j < 12; j++) {
          AtA[i * 12 + j] += r1[i] * r1[j] + r2[i] * r2[j];
        }
      }
    }
    for (let i = 0; i < 12; i++) {
      for (let j = 0; j < i; j++) AtA[i * 12 + j] = AtA[j * 12 + i];
    }
    const { vecs } = eigSym(AtA, 12, 80);
    const p = vecs[11];
    // Extract 3x3 M and t_raw, enforce positive depth on first sample point
    let M = [p[0], p[1], p[2], p[4], p[5], p[6], p[8], p[9], p[10]];
    let tv = [p[3], p[7], p[11]];
    const first = obs3D2D[sampleIdx[0]].X;
    const zCheck = M[6] * first[0] + M[7] * first[1] + M[8] * first[2] + tv[2];
    if (zCheck < 0) {
      M = M.map((v) => -v);
      tv = tv.map((v) => -v);
    }
    if (det3(M) < 0) {
      M = M.map((v) => -v);
      tv = tv.map((v) => -v);
    }
    const { S } = svd3(M);
    const scale = (S[0] + S[1] + S[2]) / 3;
    if (scale < 1e-10) return null;
    const R = orthonormalize(M);
    const t = [tv[0] / scale, tv[1] / scale, tv[2] / scale];
    return { R, t };
  }

  let best = camInit ? refineGN(camInit, [14, 7, 3.5]) : null;
  if (best && best.inliers >= Math.max(8, Math.floor(N * 0.5))) {
    return best;
  }

  // Fallback to DLT RANSAC when initialized pose is missing or weak
  if (N >= 6) {
    const rand = rngSeeded(91 + N);
    const trials = Math.min(35, Math.max(12, Math.floor(N / 2)));
    const idxArr = new Array(6);
    for (let tr = 0; tr < trials; tr++) {
      for (let k = 0; k < 6; k++) idxArr[k] = Math.floor(rand() * N);
      const dlt = dltPnP(idxArr);
      if (!dlt) continue;
      let quickInl = 0;
      for (let i = 0; i < N; i++) {
        const pr = projectPoint(dlt, obs3D2D[i].X, f, cx, cy, k1);
        if (pr && Math.hypot(pr.u - obs3D2D[i].u, pr.v - obs3D2D[i].v) < threshPx * 4) {
          quickInl++;
        }
      }
      if (quickInl < 6) continue;
      const cand = refineGN(dlt, [14, 7, 3.5]);
      if (
        cand &&
        (!best || cand.inliers > best.inliers || (cand.inliers === best.inliers && cand.rms < best.rms))
      ) {
        best = cand;
      }
    }
  }

  return best && best.inliers >= 4 ? best : null;
}

/**
 * Solve 3D camera trajectory and point cloud from 2D feature tracks.
 */
function solveFast(tracks, width, height, opts = {}) {
  const startTime = Date.now();
  const totalFrames =
    opts.frames ||
    tracks.reduce((mx, tr) => Math.max(mx, tr.start + tr.len), 0);
  const cx = width * 0.5;
  const cy = height * 0.5;
  const fovDeg = opts.fov || 60;
  const f0 = opts.f || (width * 0.5) / Math.tan((fovDeg * Math.PI) / 360);
  const k1 = opts.k1 || 0;
  const maxKeyframes = opts.maxKeyframes || 48;
  const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;

  if (!tracks.length || totalFrames < 2) {
    return {
      ok: false,
      error: 'Not enough frames or tracked features.',
      width,
      height,
      frames: totalFrames,
    };
  }

  // Build evenly spaced keyframes covering [0 .. totalFrames - 1]
  const kfFrames = [];
  if (totalFrames <= maxKeyframes) {
    for (let i = 0; i < totalFrames; i++) kfFrames.push(i);
  } else {
    const stride = (totalFrames - 1) / (maxKeyframes - 1);
    for (let i = 0; i < maxKeyframes; i++) {
      const fIdx = Math.round(i * stride);
      if (kfFrames[kfFrames.length - 1] !== fIdx) kfFrames.push(fIdx);
    }
    if (kfFrames[kfFrames.length - 1] !== totalFrames - 1) {
      kfFrames.push(totalFrames - 1);
    }
  }

  let lastProgress = -1;
  function report(value, msg) {
    const step = Math.floor(value * 100);
    if (onProgress && step > lastProgress) {
      lastProgress = step;
      onProgress(value, msg);
    }
  }
  report(0, 'Preparing camera keyframes');
  // Index tracks per keyframe for fast overlap lookup
  const kfFrameSet = new Map();
  kfFrames.forEach((f, idx) => kfFrameSet.set(f, idx));
  const tracksAtKf = Array.from({ length: kfFrames.length }, () => new Set());
  for (let ti = 0; ti < tracks.length; ti++) {
    const tr = tracks[ti];
    for (let ki = 0; ki < kfFrames.length; ki++) {
      const f = kfFrames[ki];
      if (f >= tr.start && f < tr.start + tr.len) {
        tracksAtKf[ki].add(ti);
      }
    }
  }

  function sharedTracks(kiA, kiB) {
    const setA = tracksAtKf[kiA];
    const setB = tracksAtKf[kiB];
    const fA = kfFrames[kiA];
    const fB = kfFrames[kiB];
    const out = [];
    for (const ti of setA) {
      if (!setB.has(ti)) continue;
      const tr = tracks[ti];
      out.push({
        ti,
        uv1: getTrackPt(tr, fA),
        uv2: getTrackPt(tr, fB),
      });
    }
    return out;
  }

  // Find best initial pair across baseline strides & focal guesses
  const frameGaps = [6, 10, 15, 22, 32, 45, 60, 80, 105, 140];
  const fMults = opts.f ? [1.0] : [0.7, 0.85, 1.0, 1.15, 1.3, 1.45, 1.6];
  const candidatePairs = [];
  const seenPair = new Set();

  for (const gap of frameGaps) {
    for (let ki = 0; ki < kfFrames.length; ki++) {
      const targetF = kfFrames[ki] + gap;
      let bestKj = -1;
      let bestDiff = Infinity;
      for (let kj = ki + 1; kj < kfFrames.length; kj++) {
        const d = Math.abs(kfFrames[kj] - targetF);
        if (d < bestDiff) {
          bestDiff = d;
          bestKj = kj;
        }
      }
      if (bestKj > ki && bestDiff <= Math.max(4, gap * 0.45)) {
        const key = `${ki}:${bestKj}`;
        if (!seenPair.has(key)) {
          seenPair.add(key);
          const cnt = sharedTracks(ki, bestKj).length;
          if (cnt >= 16) candidatePairs.push({ ki, kj: bestKj, cnt });
        }
      }
    }
  }
  // Fallback for very short clips (< 10 frames)
  if (!candidatePairs.length) {
    for (let ki = 0; ki < kfFrames.length; ki++) {
      for (let kj = ki + 1; kj < kfFrames.length; kj++) {
        const cnt = sharedTracks(ki, kj).length;
        if (cnt >= 12) candidatePairs.push({ ki, kj, cnt });
      }
    }
  }
  candidatePairs.sort((a, b) => b.cnt - a.cnt);

  let initFit = null;
  let initKi = 0;
  let initKj = Math.min(1, kfFrames.length - 1);
  let f = f0;

  // Stage 1: Fast baseline screening at nominal f0 across top 8 pairs (220 iters vs 500)
  const screened = [];
  const topPairs = candidatePairs.slice(0, 8);
  let screenedCount = 0;
  for (const pair of topPairs) {
    report(.02+.1*screenedCount++/topPairs.length, 'Matching camera views');
    const sh = sharedTracks(pair.ki, pair.kj);
    const uv1 = sh.map((s) => s.uv1);
    const uv2 = sh.map((s) => s.uv2);
    const res = estimateTwoViewE(uv1, uv2, f0, cx, cy, k1, 220, 2.5);
    if (res && res.medParDeg >= 0.75) {
      screened.push({ pair, res });
    }
  }
  screened.sort((a, b) => b.res.score - a.res.score);

  // Stage 2: Sweep focal multipliers ONLY on the winning top 2 pairs (~4-6x faster on low-end CPUs)
  const sweepPairs = screened.slice(0, 2);
  let focalCount = 0;
  for (const item of sweepPairs) {
    const sh = sharedTracks(item.pair.ki, item.pair.kj);
    const uv1 = sh.map((s) => s.uv1);
    const uv2 = sh.map((s) => s.uv2);
    for (const mult of fMults) {
      report(.12+.16*focalCount++/(sweepPairs.length*fMults.length), 'Estimating focal length');
      const fc = f0 * mult;
      const res = estimateTwoViewE(uv1, uv2, fc, cx, cy, k1, 300, 2.5);
      if (
        res &&
        res.medParDeg >= 0.75 &&
        (!initFit || res.score > initFit.score)
      ) {
        initFit = res;
        initKi = item.pair.ki;
        initKj = item.pair.kj;
        f = fc;
      }
    }
  }

  // Nodal / rotation-only fallback if no pair produced sufficient parallax
  if (!initFit) {
    const frameSet = Array.from({ length: totalFrames }, () => []);
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      for (let k = 0; k < tr.len; k++) {
        const fr = tr.start + k;
        if (fr >= 0 && fr < totalFrames) {
          frameSet[fr].push([ti, tr.pts[k * 2], tr.pts[k * 2 + 1]]);
        }
      }
    }
    const allCams = new Array(totalFrames);
    allCams[0] = { R: eye3(), t: [0, 0, 0] };
    for (let fr = 1; fr < totalFrames; fr++) {
      report(.3+.65*fr/totalFrames, 'Estimating camera rotation');
      const prevMap = new Map();
      for (const [ti, u, v] of frameSet[fr - 1]) prevMap.set(ti, [u, v]);
      const uv1 = [], uv2 = [];
      for (const [ti, u, v] of frameSet[fr]) {
        const p1 = prevMap.get(ti);
        if (p1) { uv1.push(p1); uv2.push([u, v]); }
      }
      const Rrel = uv1.length >= 6 ? estimateRotationOnly(uv1, uv2, f, cx, cy, k1) : null;
      allCams[fr] = {
        R: Rrel ? orthonormalize(mat3Mul(Rrel, allCams[fr - 1].R)) : allCams[fr - 1].R.slice(),
        t: [0, 0, 0],
      };
    }
    const ptsOut = [];
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti];
      const midRel = tr.len >> 1;
      const fr = Math.max(0, Math.min(totalFrames - 1, tr.start + midRel));
      const uv = getTrackPt(tr, fr);
      if (!uv) continue;
      const b = unit3(toBearing(uv[0], uv[1], f, cx, cy, k1));
      const worldRay = mat3TVec(allCams[fr].R, b);
      ptsOut.push({
        id: tr.id,
        p: [worldRay[0] * 10, worldRay[1] * 10, worldRay[2] * 10],
        err: 0,
        nObs: tr.len,
        a: tr.start,
        b: tr.start + tr.len - 1,
      });
    }
    return {
      ok: true,
      nodal: true,
      width,
      height,
      frames: totalFrames,
      f,
      cx,
      cy,
      k1,
      cams: allCams,
      points: ptsOut,
      stats: { rms: 0, inliers: ptsOut.length, points: ptsOut.length, consistency: 0.4 },
    };
  }

  // Initialize keyframe states and triangulated 3D landmarks
  const kfCams = new Array(kfFrames.length).fill(null);
  kfCams[initKi] = initFit.cam1;
  kfCams[initKj] = initFit.cam2;

  const track3D = new Map(); // trackIdx -> [x, y, z]
  const initShared = sharedTracks(initKi, initKj);
  for (let k = 0; k < initFit.inlIdx.length; k++) {
    const shIdx = initFit.inlIdx[k];
    track3D.set(initShared[shIdx].ti, initFit.pts[k]);
  }

  function runBAOnInitialized(iters = 12, optF = false, outlierReject = 2.5, onlyKfSet = null, maxObsPerPt = 60) {
    const activeKfs = [];
    const kfToBa = new Map();
    for (let ki = 0; ki < kfFrames.length; ki++) {
      if (kfCams[ki] && (!onlyKfSet || onlyKfSet.has(ki))) {
        kfToBa.set(ki, activeKfs.length);
        activeKfs.push(kfCams[ki]);
      }
    }
    if (activeKfs.length < 2) return null;

    const ptIds = [];
    const ptArr = [];
    const ptToBa = new Map();
    for (const [ti, xyz] of track3D.entries()) {
      ptToBa.set(ti, ptIds.length);
      ptIds.push(ti);
      ptArr.push(xyz.slice());
    }

    const obsByPtRaw = Array.from({ length: ptIds.length }, () => []);
    for (let ki = 0; ki < kfFrames.length; ki++) {
      const baCam = kfToBa.get(ki);
      if (baCam == null) continue;
      const fr = kfFrames[ki];
      for (const ti of tracksAtKf[ki]) {
        const baPt = ptToBa.get(ti);
        if (baPt == null) continue;
        const uv = getTrackPt(tracks[ti], fr);
        const pr = projectPoint(activeKfs[baCam], ptArr[baPt], f, cx, cy, k1);
        if (pr && (!outlierReject || Math.hypot(pr.u - uv[0], pr.v - uv[1]) < outlierReject * 4)) {
          obsByPtRaw[baPt].push({ cam: baCam, pt: baPt, u: uv[0], v: uv[1] });
        }
      }
    }
    const obs = [];
    for (let pi = 0; pi < obsByPtRaw.length; pi++) {
      const list = obsByPtRaw[pi];
      if (list.length <= maxObsPerPt) {
        for (let j = 0; j < list.length; j++) obs.push(list[j]);
      } else {
        // Uniformly cap per-point observations so Schur solves remain bounded and fast
        const step = list.length / maxObsPerPt;
        for (let j = 0; j < maxObsPerPt; j++) {
          obs.push(list[Math.min(list.length - 1, Math.floor(j * step))]);
        }
      }
    }
    if (obs.length < 12) return null;

    const res = bundleAdjust(activeKfs, ptArr, obs, {
      f,
      cx,
      cy,
      k1,
      iters,
      huber: 2.0,
      optF,
      fixedCam: 0,
      outlierThresh: outlierReject,
    });
    f = res.f;

    // Copy refined poses & prune outlier points
    for (const [ki, baCam] of kfToBa.entries()) {
      kfCams[ki] = activeKfs[baCam];
    }
    const errByPt = Array.from({ length: ptIds.length }, () => []);
    for (let i = 0; i < obs.length; i++) {
      const o = obs[i];
      const pr = projectPoint(activeKfs[o.cam], ptArr[o.pt], f, cx, cy, k1);
      if (!pr) continue;
      errByPt[o.pt].push(Math.hypot(pr.u - o.u, pr.v - o.v));
    }
    for (let pi = 0; pi < ptIds.length; pi++) {
      const ti = ptIds[pi];
      const errs = errByPt[pi];
      if (!errs.length) continue;
      const medE = median(errs);
      if (outlierReject && medE > outlierReject * 1.5) {
        track3D.delete(ti);
      } else {
        track3D.set(ti, ptArr[pi]);
      }
    }
    return res;
  }

  function interpSO3Pose(cA, cB, ratio) {
    // Geodesic SO(3) + camera-center interpolation / constant-velocity extrapolation
    const Rrel = mat3Mul(cB.R, mat3T(cA.R));
    const omega = logSO3(Rrel);
    const R = orthonormalize(mat3Mul(expSO3(scale3(omega, ratio)), cA.R));
    const ca = scale3(mat3TVec(cA.R, cA.t), -1);
    const cb = scale3(mat3TVec(cB.R, cB.t), -1);
    const C = add3(ca, scale3(sub3(cb, ca), ratio));
    return { R, t: scale3(mat3Vec(R, C), -1) };
  }

  function runLocalRecovery(centerKi, windowKfs = 40) {
    const localSet = new Set();
    let count = 0;
    for (let d = 0; d < kfFrames.length && count < windowKfs; d++) {
      for (const k of d === 0 ? [centerKi] : [centerKi - d, centerKi + d]) {
        if (k >= 0 && k < kfFrames.length && kfCams[k]) {
          localSet.add(k);
          count++;
        }
      }
    }
    triangulatePendingTracks();
    if (localSet.size >= 3) {
      runBAOnInitialized(10, false, 3.0, localSet, 40);
      triangulatePendingTracks();
    }
  }

  function bridgeFramePose(frTarget, frRef, refCam, frPrev, prevCam) {
    // Gather shared 2D tracks between frRef and frTarget
    const refMap = new Map();
    for (let ti = 0; ti < tracks.length; ti++) {
      const uv = getTrackPt(tracks[ti], frRef);
      if (uv) refMap.set(ti, uv);
    }
    const sh = [];
    for (let ti = 0; ti < tracks.length; ti++) {
      const uvRef = refMap.get(ti);
      if (!uvRef) continue;
      const uvCur = getTrackPt(tracks[ti], frTarget);
      if (uvCur) sh.push({ ti, uv1: uvRef, uv2: uvCur });
    }
    if (sh.length >= 18) {
      const eFit = estimateTwoViewE(
        sh.map((s) => s.uv1),
        sh.map((s) => s.uv2),
        f,
        cx,
        cy,
        k1,
        350,
        2.5
      );
      if (eFit && eFit.cam2) {
        const Rrel = eFit.cam2.R;
        const trel = eFit.cam2.t;
        const Rnew = orthonormalize(mat3Mul(Rrel, refCam.R));
        const tRotOnly = mat3Vec(Rrel, refCam.t);

        // Tier 1: Fit scale scalar s against known 3D points observed in frTarget
        const sVals = [];
        for (let k = 0; k < sh.length; k++) {
          const xyz = track3D.get(sh[k].ti);
          if (!xyz) continue;
          const Xr = add3(mat3Vec(Rnew, xyz), tRotOnly);
          const b = toBearing(sh[k].uv2[0], sh[k].uv2[1], f, cx, cy, k1);
          const numX = Xr[0] - b[0] * Xr[2];
          const denX = b[0] * trel[2] - trel[0];
          if (Math.abs(denX) > 1e-4) {
            const sx = numX / denX;
            if (sx > 1e-4 && Xr[2] + sx * trel[2] > 1e-3) sVals.push(sx);
          }
          const numY = Xr[1] - b[1] * Xr[2];
          const denY = b[1] * trel[2] - trel[1];
          if (Math.abs(denY) > 1e-4) {
            const sy = numY / denY;
            if (sy > 1e-4 && Xr[2] + sy * trel[2] > 1e-3) sVals.push(sy);
          }
        }
        if (sVals.length >= 6) {
          const sMed = median(sVals);
          const candCam = { R: Rnew, t: add3(tRotOnly, scale3(trel, sMed)) };
          const errs = [];
          for (let k = 0; k < sh.length; k++) {
            const xyz = track3D.get(sh[k].ti);
            if (!xyz) continue;
            const pr = projectPoint(candCam, xyz, f, cx, cy, k1);
            if (pr) errs.push(Math.hypot(pr.u - sh[k].uv2[0], pr.v - sh[k].uv2[1]));
          }
          if (errs.length >= 4 && median(errs) < 4.5) {
            return { cam: candCam, tier: 1 };
          }
        }

        // Tier 2: Essential direction + constant-speed translation magnitude
        if (prevCam && frPrev != null && frRef !== frPrev) {
          const cRef = scale3(mat3TVec(refCam.R, refCam.t), -1);
          const cPrev = scale3(mat3TVec(prevCam.R, prevCam.t), -1);
          const speed = norm3(sub3(cRef, cPrev)) / Math.max(1, Math.abs(frRef - frPrev));
          const sVel = speed * Math.abs(frTarget - frRef);
          if (sVel > 1e-6) {
            return { cam: { R: Rnew, t: add3(tRotOnly, scale3(trel, sVel)) }, tier: 2 };
          }
        }
      }
    }

    // Tier 3: Pure-rotation SVD fit + extrapolated center
    const Rrel = sh.length >= 6
      ? estimateRotationOnly(sh.map((s) => s.uv1), sh.map((s) => s.uv2), f, cx, cy, k1)
      : null;
    const R = Rrel ? orthonormalize(mat3Mul(Rrel, refCam.R)) : refCam.R.slice();
    let C = scale3(mat3TVec(refCam.R, refCam.t), -1);
    if (prevCam && frPrev != null && frRef !== frPrev) {
      const cPrev = scale3(mat3TVec(prevCam.R, prevCam.t), -1);
      const dt = (frTarget - frRef) / (frRef - frPrev);
      C = add3(C, scale3(sub3(C, cPrev), dt));
    }
    return { cam: { R, t: scale3(mat3Vec(R, C), -1) }, tier: 3 };
  }

  function triangulatePendingTracks() {
    const camList = [];
    const kfIdxList = [];
    for (let ki = 0; ki < kfFrames.length; ki++) {
      if (kfCams[ki]) {
        camList.push(kfCams[ki]);
        kfIdxList.push(ki);
      }
    }
    for (let ti = 0; ti < tracks.length; ti++) {
      if (track3D.has(ti)) continue;
      const tr = tracks[ti];
      const obsCams = [];
      const obsUvs = [];
      for (let k = 0; k < kfIdxList.length; k++) {
        const fr = kfFrames[kfIdxList[k]];
        const uv = getTrackPt(tr, fr);
        if (uv) {
          obsCams.push(camList[k]);
          obsUvs.push(uv);
        }
      }
      if (obsCams.length < 2) continue;
      const tri = triangulateMulti(obsCams, obsUvs, f, cx, cy, k1);
      if (tri && tri.parallaxRad > 0.008 && tri.rms < 3.5) {
        track3D.set(ti, tri.X);
      }
    }
  }

  runBAOnInitialized(12, false, 3.0);

  // Order remaining keyframes outward from [initKi, initKj]
  const order = [];
  for (let ki = initKi + 1; ki < initKj; ki++) order.push(ki);
  for (let step = 1; step < kfFrames.length; step++) {
    if (initKj + step < kfFrames.length) order.push(initKj + step);
    if (initKi - step >= 0) order.push(initKi - step);
  }

  function predictFromNeighbors(targetKi) {
    let prev1 = -1, prev2 = -1;
    for (let ki = targetKi - 1; ki >= 0; ki--) {
      if (kfCams[ki]) {
        if (prev1 < 0) prev1 = ki;
        else { prev2 = ki; break; }
      }
    }
    let next1 = -1, next2 = -1;
    for (let ki = targetKi + 1; ki < kfFrames.length; ki++) {
      if (kfCams[ki]) {
        if (next1 < 0) next1 = ki;
        else { next2 = ki; break; }
      }
    }
    if (prev1 >= 0 && next1 >= 0) {
      const ratio = (kfFrames[targetKi] - kfFrames[prev1]) / Math.max(1, kfFrames[next1] - kfFrames[prev1]);
      return { hold: kfCams[prev1], vel: interpSO3Pose(kfCams[prev1], kfCams[next1], ratio), prev1, prev2 };
    }
    if (prev1 >= 0 && prev2 >= 0) {
      const ratio = (kfFrames[targetKi] - kfFrames[prev2]) / Math.max(1, kfFrames[prev1] - kfFrames[prev2]);
      return { hold: kfCams[prev1], vel: interpSO3Pose(kfCams[prev2], kfCams[prev1], ratio), prev1, prev2 };
    }
    if (next1 >= 0 && next2 >= 0) {
      const ratio = (kfFrames[targetKi] - kfFrames[next2]) / Math.max(1, kfFrames[next1] - kfFrames[next2]);
      return { hold: kfCams[next1], vel: interpSO3Pose(kfCams[next2], kfCams[next1], ratio), prev1: next1, prev2: next2 };
    }
    const base = prev1 >= 0 ? kfCams[prev1] : kfCams[next1];
    return { hold: base, vel: base, prev1: prev1 >= 0 ? prev1 : next1, prev2: -1 };
  }

  let registeredSinceBA = 0;
  for (let oi = 0; oi < order.length; oi++) {
    const ki = order[oi];
    const fr = kfFrames[ki];
    const obs3D2D = [];
    for (const ti of tracksAtKf[ki]) {
      const xyz = track3D.get(ti);
      if (!xyz) continue;
      const uv = getTrackPt(tracks[ti], fr);
      obs3D2D.push({ X: xyz, u: uv[0], v: uv[1] });
    }
    const predInfo = predictFromNeighbors(ki);
    const pickBestResect = (obs) => {
      if (obs.length < 6) return null;
      const rHold = predInfo.hold ? resect(obs, predInfo.hold, f, cx, cy, k1, 3.5) : null;
      const rVel = (predInfo.vel && predInfo.vel !== predInfo.hold)
        ? resect(obs, predInfo.vel, f, cx, cy, k1, 3.5)
        : null;
      if (!rHold) return rVel;
      if (!rVel) return rHold;
      return rVel.inliers > rHold.inliers || (rVel.inliers === rHold.inliers && rVel.err < rHold.err)
        ? rVel
        : rHold;
    };

    let poseRes = pickBestResect(obs3D2D);
    if (!poseRes && predInfo.prev1 >= 0) {
      // Recovery local BA + local re-triangulation before retrying PnP
      runLocalRecovery(predInfo.prev1, 40);
      const retryObs = [];
      for (const ti of tracksAtKf[ki]) {
        const xyz = track3D.get(ti);
        if (!xyz) continue;
        const uv = getTrackPt(tracks[ti], fr);
        retryObs.push({ X: xyz, u: uv[0], v: uv[1] });
      }
      poseRes = pickBestResect(retryObs);
    }

    if (poseRes) {
      kfCams[ki] = poseRes.cam;
    } else if (predInfo.prev1 >= 0) {
      const refKi = predInfo.prev1;
      const prevKi = predInfo.prev2 >= 0 ? predInfo.prev2 : null;
      const bridged = bridgeFramePose(
        fr,
        kfFrames[refKi],
        kfCams[refKi],
        prevKi != null ? kfFrames[prevKi] : null,
        prevKi != null ? kfCams[prevKi] : null
      );
      kfCams[ki] = bridged.cam;
    } else if (predInfo.hold) {
      kfCams[ki] = { R: predInfo.hold.R.slice(), t: predInfo.hold.t.slice() };
    }

    registeredSinceBA++;
    if (registeredSinceBA >= 4) {
      triangulatePendingTracks();
      runBAOnInitialized(8, false, 3.0);
      registeredSinceBA = 0;
    }
    if (onProgress) {
      report(0.3 + 0.45 * ((oi + 1) / order.length), 'Registering camera views');
    }
  }

  report(.76, 'Refining 3D points');
  // Three global Bundle Adjustment rounds tightening 2.5 -> 2.5 -> 1.6 px
  triangulatePendingTracks();
  runBAOnInitialized(15, opts.optF !== false, 2.5);
  triangulatePendingTracks();
  report(.81, 'Expanding feature cloud');
  runBAOnInitialized(15, opts.optF !== false, 2.5);
  triangulatePendingTracks();
  report(.86, 'Optimizing camera motion');
  const baRes = runBAOnInitialized(15, opts.optF !== false, 1.6) || { rms: 0, inliers: 0 };

  // Tight final recovery pass (< 1.5 px) for any poorly constrained keyframes
  for (let ki = 0; ki < kfFrames.length; ki++) {
    if (kfCams[ki]) continue;
    const fr = kfFrames[ki];
    const obs3D2D = [];
    for (const ti of tracksAtKf[ki]) {
      const xyz = track3D.get(ti);
      if (!xyz) continue;
      const uv = getTrackPt(tracks[ti], fr);
      obs3D2D.push({ X: xyz, u: uv[0], v: uv[1] });
    }
    const predInfo = predictFromNeighbors(ki);
    const rec = obs3D2D.length >= 6 && predInfo.vel ? resect(obs3D2D, predInfo.vel, f, cx, cy, k1, 2.0) : null;
    if (rec && rec.err <= 1.5) kfCams[ki] = rec.cam;
    else if (predInfo.vel) kfCams[ki] = predInfo.vel;
  }

  // Normalize scene depth so median point depth across initialized keyframes is 10 units
  const depths = [];
  for (let ki = 0; ki < kfFrames.length; ki++) {
    const cam = kfCams[ki];
    if (!cam) continue;
    for (const ti of tracksAtKf[ki]) {
      const xyz = track3D.get(ti);
      if (!xyz) continue;
      const pz = cam.R[6] * xyz[0] + cam.R[7] * xyz[1] + cam.R[8] * xyz[2] + cam.t[2];
      if (pz > 1e-4) depths.push(pz);
    }
  }
  const medDepth = median(depths);
  const scaleFactor = medDepth > 1e-6 ? 10.0 / medDepth : 1.0;
  for (let ki = 0; ki < kfFrames.length; ki++) {
    if (kfCams[ki]) {
      kfCams[ki].t = scale3(kfCams[ki].t, scaleFactor);
    }
  }
  for (const [ti, xyz] of track3D.entries()) {
    track3D.set(ti, scale3(xyz, scaleFactor));
  }

  // Resect every intermediate non-keyframe frame in [0..totalFrames-1]
  const allCams = new Array(totalFrames);
  const frameTracks = Array.from({ length: totalFrames }, () => []);
  for (let ti = 0; ti < tracks.length; ti++) {
    if (!track3D.has(ti)) continue;
    const tr = tracks[ti];
    for (let k = 0; k < tr.len; k++) {
      const fr = tr.start + k;
      if (fr >= 0 && fr < totalFrames) {
        frameTracks[fr].push({ X: track3D.get(ti), u: tr.pts[k * 2], v: tr.pts[k * 2 + 1] });
      }
    }
  }

  for (let ki = 0; ki < kfFrames.length; ki++) {
    if (kfCams[ki]) allCams[kfFrames[ki]] = kfCams[ki];
  }

  for (let fr = 0; fr < totalFrames; fr++) {
    report(.91+.06*fr/totalFrames, 'Refining frame positions');
    if (allCams[fr]) continue;
    // Linear interpolate pose from neighboring keyframes as seed
    let pFr = -1, nFr = -1;
    for (let j = fr - 1; j >= 0; j--) { if (allCams[j]) { pFr = j; break; } }
    for (let j = fr + 1; j < totalFrames; j++) { if (allCams[j]) { nFr = j; break; } }

    let seed = null;
    if (pFr >= 0 && nFr >= 0) {
      const a = (fr - pFr) / (nFr - pFr);
      seed = interpSO3Pose(allCams[pFr], allCams[nFr], a);
    } else if (pFr >= 0) {
      seed = allCams[pFr];
    } else if (nFr >= 0) {
      seed = allCams[nFr];
    } else {
      seed = { R: eye3(), t: [0, 0, 0] };
    }

    const obs = frameTracks[fr];
    const pnp = obs.length >= 6 ? resect(obs, seed, f, cx, cy, k1, 3.5) : null;
    if (pnp) {
      allCams[fr] = pnp.cam;
    } else if (pFr >= 0) {
      allCams[fr] = bridgeFramePose(fr, pFr, allCams[pFr], nFr >= 0 ? nFr : null, nFr >= 0 ? allCams[nFr] : null).cam;
    } else {
      allCams[fr] = seed;
    }
  }

  report(.98, 'Checking reprojection error');
  // Export clean 3D point cloud array with average reprojection error
  const pointsOut = [];
  for (const [ti, xyz] of track3D.entries()) {
    const tr = tracks[ti];
    let sumSq = 0;
    let cnt = 0;
    for (let k = 0; k < tr.len; k++) {
      const fr = tr.start + k;
      if (!allCams[fr]) continue;
      const pr = projectPoint(allCams[fr], xyz, f, cx, cy, k1);
      if (!pr) continue;
      const du = pr.u - tr.pts[k * 2];
      const dv = pr.v - tr.pts[k * 2 + 1];
      sumSq += du * du + dv * dv;
      cnt++;
    }
    if (cnt >= 2) {
      const err = Math.sqrt(sumSq / cnt);
      if (err < 5.0) {
        pointsOut.push({
          id: tr.id,
          p: [xyz[0], xyz[1], xyz[2]],
          err,
          nObs: cnt,
          a: tr.start,
          b: tr.start + tr.len - 1,
        });
      }
    }
  }

  const consistency =
    (pointsOut.length / Math.max(1, tracks.length)) *
    (1 / (1 + (baRes.rms || 0) * 0.5));

  return {
    ok: true,
    nodal: false,
    width,
    height,
    frames: totalFrames,
    f,
    cx,
    cy,
    k1,
    cams: allCams,
    points: pointsOut,
    stats: {
      rms: baRes.rms || 0,
      inliers: baRes.inliers || 0,
      points: pointsOut.length,
      tracks: tracks.length,
      keyframes: kfFrames.length,
      registered: allCams.filter(Boolean).length,
      consistency,
      ms: Date.now() - startTime,
    },
  };
}

module.exports = {
  solveFast,
  solve: solveFast,
  triangulateMulti,
  triangulateTwoView,
  resect,
  toBearing,
};
