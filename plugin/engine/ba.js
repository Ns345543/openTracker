'use strict';

const {
  expSO3,
  mat3Vec,
  orthonormalize,
  solveDense,
  bandedCholeskySolve,
} = require('./linalg');

/**
 * Distort normalized coordinates (xn, yn) using single-parameter radial model.
 */
function distortNorm(xn, yn, k1) {
  if (!k1) return [xn, yn];
  const r2 = xn * xn + yn * yn;
  const d = 1 + k1 * r2;
  return [xn * d, yn * d];
}

/**
 * Invert radial distortion xd = xn * (1 + k1 * r^2) via Newton iterations.
 */
function undistortNorm(xd, yd, k1) {
  if (!k1) return [xd, yd];
  let xn = xd;
  let yn = yd;
  for (let it = 0; it < 5; it++) {
    const r2 = xn * xn + yn * yn;
    const d = 1 + k1 * r2;
    const fx = xn * d - xd;
    const fy = yn * d - yd;
    if (fx * fx + fy * fy < 1e-18) break;
    const jxx = d + 2 * k1 * xn * xn;
    const jxy = 2 * k1 * xn * yn;
    const jyy = d + 2 * k1 * yn * yn;
    const det = jxx * jyy - jxy * jxy;
    if (Math.abs(det) < 1e-12) break;
    xn -= (jyy * fx - jxy * fy) / det;
    yn -= (-jxy * fx + jxx * fy) / det;
  }
  return [xn, yn];
}

function projectPoint(cam, X, f, cx, cy, k1) {
  const R = cam.R;
  const t = cam.t;
  const qx = R[0] * X[0] + R[1] * X[1] + R[2] * X[2];
  const qy = R[3] * X[0] + R[4] * X[1] + R[5] * X[2];
  const qz = R[6] * X[0] + R[7] * X[1] + R[8] * X[2];
  const px = qx + t[0];
  const py = qy + t[1];
  const pz = qz + t[2];
  if (pz <= 1e-6) return null;
  const xn = px / pz;
  const yn = py / pz;
  const r2 = xn * xn + yn * yn;
  const d = k1 ? 1 + k1 * r2 : 1;
  return {
    u: cx + f * xn * d,
    v: cy + f * yn * d,
    xn,
    yn,
    xd: xn * d,
    yd: yn * d,
    px,
    py,
    pz,
    qx,
    qy,
    qz,
    d,
  };
}

function huberWeight(err, delta) {
  if (err <= delta) return 1;
  return delta / err;
}

function huberCost(err, delta) {
  if (err <= delta) return 0.5 * err * err;
  return delta * (err - 0.5 * delta);
}

/**
 * Sparse Levenberg-Marquardt Bundle Adjustment with Schur complement elimination
 * and optional global focal length optimization.
 *
 * @param {Array<{R:number[], t:number[]}>} cams - active camera poses (length C)
 * @param {Array<number[]>} points - 3D points (length P)
 * @param {Array<{cam:number, pt:number, u:number, v:number}>} obs - 2D observations
 * @param {object} opts
 * @returns {{ f:number, rms:number, inliers:number, cost:number }}
 */
function bundleAdjust(cams, points, obs, opts = {}) {
  const C = cams.length;
  const P = points.length;
  if (C < 2 || P < 1 || obs.length < 6) {
    return { f: opts.f || 500, rms: 0, inliers: obs.length, cost: 0 };
  }

  let f = opts.f;
  const cx = opts.cx;
  const cy = opts.cy;
  const k1 = opts.k1 || 0;
  const iters = opts.iters != null ? opts.iters : 12;
  const huber = opts.huber != null ? opts.huber : 2.0;
  const optF = !!opts.optF;
  const fixedCam = opts.fixedCam != null ? opts.fixedCam : 0;
  const outlierThresh = opts.outlierThresh || 0;
  const minF = opts.minF || Math.max(cx, cy) * 0.45;
  const maxF = opts.maxF || Math.max(cx, cy) * 6.0;

  // Map active observation mask
  const activeObs = new Uint8Array(obs.length);
  activeObs.fill(1);

  // Track which points have at least 2 observations
  const ptDeg = new Int32Array(P);
  for (let i = 0; i < obs.length; i++) {
    ptDeg[obs[i].pt]++;
  }

  // Remap free cameras (exclude fixedCam)
  const camVarIdx = new Int32Array(C);
  camVarIdx.fill(-1);
  let nFreeCams = 0;
  for (let c = 0; c < C; c++) {
    if (c !== fixedCam) camVarIdx[c] = nFreeCams++;
  }
  const nCamParams = nFreeCams * 6;
  const nSys = nCamParams + (optF ? 1 : 0);
  if (nCamParams === 0) {
    return { f, rms: 0, inliers: 0, cost: 0 };
  }

  // Group observations by point for O(N) Schur elimination without huge W matrix
  const obsByPt = Array.from({ length: P }, () => []);
  for (let i = 0; i < obs.length; i++) {
    if (ptDeg[obs[i].pt] >= 2) obsByPt[obs[i].pt].push(i);
  }

  function evaluateCost(testCams, testPoints, testF) {
    let totalCost = 0;
    let sumSq = 0;
    let count = 0;
    for (let i = 0; i < obs.length; i++) {
      if (!activeObs[i]) continue;
      const o = obs[i];
      if (ptDeg[o.pt] < 2) continue;
      const pr = projectPoint(testCams[o.cam], testPoints[o.pt], testF, cx, cy, k1);
      if (!pr) {
        totalCost += huberCost(50, huber);
        sumSq += 2500;
        count++;
        continue;
      }
      const du = pr.u - o.u;
      const dv = pr.v - o.v;
      const e = Math.hypot(du, dv);
      totalCost += huberCost(e, huber);
      sumSq += du * du + dv * dv;
      count++;
    }
    return { cost: totalCost, rms: count ? Math.sqrt(sumSq / count) : 0, count };
  }

  let lambda = 1e-3;
  let curEval = evaluateCost(cams, points, f);

  const U = new Float64Array(nSys * nSys);
  // Reuse the per-point Schur workspace across all points and damping retries.
  const crossBlocks = Array.from({length:cams.length}, () => new Float64Array(18));
  const cameras = new Int32Array(cams.length);
  const seen = new Uint8Array(cams.length);
  const Y = new Float64Array(18);
  const gC = new Float64Array(nSys);
  const V = new Float64Array(P * 9);
  const gP = new Float64Array(P * 3);

  // Per-point camera-point blocks stored compactly for Schur complement
  // Each active point typically observed by <= C cameras; cache Jacobians per iter
  for (let it = 0; it < iters; it++) {
    U.fill(0);
    gC.fill(0);
    V.fill(0);
    gP.fill(0);

    let maxCamSpan = 6;
    const ptTerms = new Array(P);

    for (let p = 0; p < P; p++) {
      const idxList = obsByPt[p];
      if (idxList.length < 2) continue;
      const R_X = points[p];
      const terms = [];
      let minFree = nFreeCams;
      let maxFree = -1;

      for (let k = 0; k < idxList.length; k++) {
        const oi = idxList[k];
        if (!activeObs[oi]) continue;
        const o = obs[oi];
        const cam = cams[o.cam];
        const pr = projectPoint(cam, R_X, f, cx, cy, k1);
        if (!pr) continue;

        const du = pr.u - o.u;
        const dv = pr.v - o.v;
        const err = Math.hypot(du, dv);
        const w = huberWeight(err, huber);

        const invZ = 1 / pr.pz;
        const xn = pr.xn;
        const yn = pr.yn;
        let dx_dxn = pr.d;
        let dx_dyn = 0;
        let dy_dyn = pr.d;
        if (k1) {
          dx_dxn += 2 * k1 * xn * xn;
          dx_dyn = 2 * k1 * xn * yn;
          dy_dyn += 2 * k1 * yn * yn;
        }

        // J_P = f * D * [1/pz, 0, -xn/pz; 0, 1/pz, -yn/pz]
        const s00 = f * dx_dxn * invZ;
        const s01 = f * dx_dyn * invZ;
        const s02 = -f * (dx_dxn * xn + dx_dyn * yn) * invZ;
        const s10 = f * dx_dyn * invZ;
        const s11 = f * dy_dyn * invZ;
        const s12 = -f * (dx_dyn * xn + dy_dyn * yn) * invZ;

        // Point Jacobian J_X = J_P * R (2x3)
        const R = cam.R;
        const jx00 = s00 * R[0] + s01 * R[3] + s02 * R[6];
        const jx01 = s00 * R[1] + s01 * R[4] + s02 * R[7];
        const jx02 = s00 * R[2] + s01 * R[5] + s02 * R[8];
        const jx10 = s10 * R[0] + s11 * R[3] + s12 * R[6];
        const jx11 = s10 * R[1] + s11 * R[4] + s12 * R[7];
        const jx12 = s10 * R[2] + s11 * R[5] + s12 * R[8];

        const po = p * 3;
        gP[po] += w * (jx00 * du + jx10 * dv);
        gP[po + 1] += w * (jx01 * du + jx11 * dv);
        gP[po + 2] += w * (jx02 * du + jx12 * dv);

        const vo = p * 9;
        V[vo] += w * (jx00 * jx00 + jx10 * jx10);
        V[vo + 1] += w * (jx00 * jx01 + jx10 * jx11);
        V[vo + 2] += w * (jx00 * jx02 + jx10 * jx12);
        V[vo + 3] += w * (jx01 * jx00 + jx11 * jx10);
        V[vo + 4] += w * (jx01 * jx01 + jx11 * jx11);
        V[vo + 5] += w * (jx01 * jx02 + jx11 * jx12);
        V[vo + 6] += w * (jx02 * jx00 + jx12 * jx10);
        V[vo + 7] += w * (jx02 * jx01 + jx12 * jx11);
        V[vo + 8] += w * (jx02 * jx02 + jx12 * jx12);

        const cv = camVarIdx[o.cam];
        let jc0 = null;
        let jc1 = null;
        if (cv >= 0) {
          if (cv < minFree) minFree = cv;
          if (cv > maxFree) maxFree = cv;
          // J_w = -J_P * [q]_x = [J_P * (e_k x q)]:
          // q x e0 -> (0, qz, -qy); -[q]_x col0 = (0, -qz, qy) -> wait: delta_q = dw x q
          // d/dwx (dw x q) = (0, -qz, qy)? Wait: e0 x q = (1,0,0) x (qx,qy,qz) = (0, -qz, qy)
          // e1 x q = (0,1,0) x q = (qz, 0, -qx)
          // e2 x q = (0,0,1) x q = (-qy, qx, 0)
          const qx = pr.qx, qy = pr.qy, qz = pr.qz;
          const jw00 = -s01 * qz + s02 * qy;
          const jw01 = s00 * qz - s02 * qx;
          const jw02 = -s00 * qy + s01 * qx;
          const jw10 = -s11 * qz + s12 * qy;
          const jw11 = s10 * qz - s12 * qx;
          const jw12 = -s10 * qy + s11 * qx;

          jc0 = [jw00, jw01, jw02, s00, s01, s02];
          jc1 = [jw10, jw11, jw12, s10, s11, s12];
          const base = cv * 6;
          for (let a = 0; a < 6; a++) {
            gC[base + a] += w * (jc0[a] * du + jc1[a] * dv);
            for (let b = a; b < 6; b++) {
              const val = w * (jc0[a] * jc0[b] + jc1[a] * jc1[b]);
              U[(base + a) * nSys + (base + b)] += val;
              if (a !== b) U[(base + b) * nSys + (base + a)] += val;
            }
          }
        }

        if (optF) {
          const jf0 = pr.xd;
          const jf1 = pr.yd;
          const fi = nCamParams;
          gC[fi] += w * (jf0 * du + jf1 * dv);
          U[fi * nSys + fi] += w * (jf0 * jf0 + jf1 * jf1);
          if (cv >= 0) {
            const base = cv * 6;
            for (let a = 0; a < 6; a++) {
              const val = w * (jc0[a] * jf0 + jc1[a] * jf1);
              U[(base + a) * nSys + fi] += val;
              U[fi * nSys + (base + a)] += val;
            }
          }
        }

        terms.push({
          cv,
          w,
          jx0: [jx00, jx01, jx02],
          jx1: [jx10, jx11, jx12],
          jc0,
          jc1,
          jf0: optF ? pr.xd : 0,
          jf1: optF ? pr.yd : 0,
        });
      }

      if (maxFree >= minFree) {
        const span = (maxFree - minFree + 1) * 6;
        if (span > maxCamSpan) maxCamSpan = span;
      }
      ptTerms[p] = terms;
    }

    // Add LM damping and try step(s)
    let accepted = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      const S = Float64Array.from(U);
      const rhs = new Float64Array(nSys);
      for (let i = 0; i < nSys; i++) {
        rhs[i] = -gC[i];
        S[i * nSys + i] = S[i * nSys + i] * (1 + lambda) + lambda * 1e-4 + 1e-7;
      }
      if (optF) {
        S[nCamParams * nSys + nCamParams] += lambda * 10 + 1e-4;
      }

      const Vinv = new Float64Array(P * 9);
      let invOk = true;
      for (let p = 0; p < P; p++) {
        const terms = ptTerms[p];
        if (!terms || terms.length < 2) continue;
        const vo = p * 9;
        const m00 = V[vo] * (1 + lambda) + lambda * 1e-4 + 1e-7;
        const m01 = V[vo + 1];
        const m02 = V[vo + 2];
        const m10 = V[vo + 3];
        const m11 = V[vo + 4] * (1 + lambda) + lambda * 1e-4 + 1e-7;
        const m12 = V[vo + 5];
        const m20 = V[vo + 6];
        const m21 = V[vo + 7];
        const m22 = V[vo + 8] * (1 + lambda) + lambda * 1e-4 + 1e-7;

        const c00 = m11 * m22 - m12 * m21;
        const c01 = -(m10 * m22 - m12 * m20);
        const c02 = m10 * m21 - m11 * m20;
        const det = m00 * c00 + m01 * c01 + m02 * c02;
        if (Math.abs(det) < 1e-18) {
          invOk = false;
          continue;
        }
        const id = 1 / det;
        const iv00 = c00 * id, iv01 = (-(m01 * m22 - m02 * m21)) * id, iv02 = (m01 * m12 - m02 * m11) * id;
        const iv10 = c01 * id, iv11 = (m00 * m22 - m02 * m20) * id, iv12 = (-(m00 * m12 - m02 * m10)) * id;
        const iv20 = c02 * id, iv21 = (-(m00 * m21 - m01 * m20)) * id, iv22 = (m00 * m11 - m01 * m10) * id;

        Vinv[vo] = iv00; Vinv[vo + 1] = iv01; Vinv[vo + 2] = iv02;
        Vinv[vo + 3] = iv10; Vinv[vo + 4] = iv11; Vinv[vo + 5] = iv12;
        Vinv[vo + 6] = iv20; Vinv[vo + 7] = iv21; Vinv[vo + 8] = iv22;

        // Aggregate W_p by camera variable + optional focal border
        let used = 0;
        let wf0 = 0, wf1 = 0, wf2 = 0;
        seen.fill(0);

        for (let t = 0; t < terms.length; t++) {
          const tm = terms[t];
          const w = tm.w;
          if (optF) {
            wf0 += w * (tm.jf0 * tm.jx0[0] + tm.jf1 * tm.jx1[0]);
            wf1 += w * (tm.jf0 * tm.jx0[1] + tm.jf1 * tm.jx1[1]);
            wf2 += w * (tm.jf0 * tm.jx0[2] + tm.jf1 * tm.jx1[2]);
          }
          if (tm.cv < 0) continue;
          // Most observations arrive in camera order. Also support unordered inputs.
          const index = tm.cv;
          if (!seen[index]) {
            cameras[used++] = index;
            seen[index] = 1;
            crossBlocks[index].fill(0);
          }
          const Wc = crossBlocks[index];
          for (let a = 0; a < 6; a++) {
            for (let b = 0; b < 3; b++) {
              Wc[a * 3 + b] += w * (tm.jc0[a] * tm.jx0[b] + tm.jc1[a] * tm.jx1[b]);
            }
          }
        }

        const po = p * 3;
        const gp0 = -gP[po], gp1 = -gP[po + 1], gp2 = -gP[po + 2];
        const vig0 = iv00 * gp0 + iv01 * gp1 + iv02 * gp2;
        const vig1 = iv10 * gp0 + iv11 * gp1 + iv12 * gp2;
        const vig2 = iv20 * gp0 + iv21 * gp1 + iv22 * gp2;

        // Schur complement RHS and blocks: S -= W * Vinv * W^T, rhs -= W * Vinv * (-gP)
        for (let i = 0; i < used; i++) {
          const baseI = cameras[i] * 6;
          const Wci = crossBlocks[cameras[i]];
          for (let a = 0; a < 6; a++) {
            const w0 = Wci[a * 3], w1 = Wci[a * 3 + 1], w2 = Wci[a * 3 + 2];
            rhs[baseI + a] -= w0 * vig0 + w1 * vig1 + w2 * vig2;
            Y[a * 3] = w0 * iv00 + w1 * iv10 + w2 * iv20;
            Y[a * 3 + 1] = w0 * iv01 + w1 * iv11 + w2 * iv21;
            Y[a * 3 + 2] = w0 * iv02 + w1 * iv12 + w2 * iv22;
          }

          subtractBlocks(S, nSys, baseI, Y, cameras, crossBlocks, i, used);

          if (optF) {
            const fi = nCamParams;
            for (let a = 0; a < 6; a++) {
              const sub = Y[a * 3] * wf0 + Y[a * 3 + 1] * wf1 + Y[a * 3 + 2] * wf2;
              S[(baseI + a) * nSys + fi] -= sub;
              S[fi * nSys + (baseI + a)] -= sub;
            }
          }
        }

        if (optF) {
          const fi = nCamParams;
          rhs[fi] -= wf0 * vig0 + wf1 * vig1 + wf2 * vig2;
          const yf0 = wf0 * iv00 + wf1 * iv10 + wf2 * iv20;
          const yf1 = wf0 * iv01 + wf1 * iv11 + wf2 * iv21;
          const yf2 = wf0 * iv02 + wf1 * iv12 + wf2 * iv22;
          S[fi * nSys + fi] -= yf0 * wf0 + yf1 * wf1 + yf2 * wf2;
        }
      }

      if (!invOk) {
        lambda = Math.min(lambda * 10, 1e6);
        continue;
      }

      // Mirror once per system instead of once per point and camera pair.
      for (let row = 0; row < nCamParams; row++) {
        for (let col = row + 1; col < nCamParams; col++) S[col*nSys+row] = S[row*nSys+col];
      }
      let dc = bandedCholeskySolve(S, rhs, nSys, maxCamSpan, nCamParams);
      if (!dc) dc = solveDense(S, rhs, nSys);
      if (!dc) {
        lambda = Math.min(lambda * 10, 1e6);
        continue;
      }

      // Compute step quality / reject huge focal jumps
      let df = optF ? dc[nCamParams] : 0;
      if (optF && Math.abs(df) > f * 0.25) {
        df = Math.sign(df) * f * 0.25;
      }
      const candF = Math.max(minF, Math.min(maxF, f + df));

      const candCams = cams.map((cam, c) => {
        const cv = camVarIdx[c];
        if (cv < 0) return cam;
        const base = cv * 6;
        const dw = [dc[base], dc[base + 1], dc[base + 2]];
        const dt = [dc[base + 3], dc[base + 4], dc[base + 5]];
        const dR = expSO3(dw);
        // R' = dR * R
        const R = cam.R;
        const Rn = [
          dR[0] * R[0] + dR[1] * R[3] + dR[2] * R[6],
          dR[0] * R[1] + dR[1] * R[4] + dR[2] * R[7],
          dR[0] * R[2] + dR[1] * R[5] + dR[2] * R[8],
          dR[3] * R[0] + dR[4] * R[3] + dR[5] * R[6],
          dR[3] * R[1] + dR[4] * R[4] + dR[5] * R[7],
          dR[3] * R[2] + dR[4] * R[5] + dR[5] * R[8],
          dR[6] * R[0] + dR[7] * R[3] + dR[8] * R[6],
          dR[6] * R[1] + dR[7] * R[4] + dR[8] * R[7],
          dR[6] * R[2] + dR[7] * R[5] + dR[8] * R[8],
        ];
        return {
          R: orthonormalize(Rn),
          t: [cam.t[0] + dt[0], cam.t[1] + dt[1], cam.t[2] + dt[2]],
        };
      });

      // Back-substitute 3D point deltas: dp = Vinv * (-gP - sum(W^T * dc_cam) - wf * df)
      const candPoints = points.map((pt, p) => {
        const terms = ptTerms[p];
        if (!terms || terms.length < 2) return pt;
        const po = p * 3;
        let b0 = -gP[po], b1 = -gP[po + 1], b2 = -gP[po + 2];
        for (let t = 0; t < terms.length; t++) {
          const tm = terms[t];
          const w = tm.w;
          let r0 = 0, r1 = 0;
          if (tm.cv >= 0) {
            const base = tm.cv * 6;
            for (let a = 0; a < 6; a++) {
              r0 += tm.jc0[a] * dc[base + a];
              r1 += tm.jc1[a] * dc[base + a];
            }
          }
          if (optF) {
            r0 += tm.jf0 * df;
            r1 += tm.jf1 * df;
          }
          b0 -= w * (tm.jx0[0] * r0 + tm.jx1[0] * r1);
          b1 -= w * (tm.jx0[1] * r0 + tm.jx1[1] * r1);
          b2 -= w * (tm.jx0[2] * r0 + tm.jx1[2] * r1);
        }
        const vo = p * 9;
        return [
          pt[0] + Vinv[vo] * b0 + Vinv[vo + 1] * b1 + Vinv[vo + 2] * b2,
          pt[1] + Vinv[vo + 3] * b0 + Vinv[vo + 4] * b1 + Vinv[vo + 5] * b2,
          pt[2] + Vinv[vo + 6] * b0 + Vinv[vo + 7] * b1 + Vinv[vo + 8] * b2,
        ];
      });

      const candEval = evaluateCost(candCams, candPoints, candF);
      if (candEval.cost <= curEval.cost + 1e-9) {
        const rel = (curEval.cost - candEval.cost) / Math.max(1, curEval.cost);
        for (let c = 0; c < C; c++) {
          cams[c].R = candCams[c].R;
          cams[c].t = candCams[c].t;
        }
        for (let p = 0; p < P; p++) {
          points[p] = candPoints[p];
        }
        f = candF;
        curEval = candEval;
        lambda = Math.max(lambda * 0.35, 1e-7);
        accepted = true;
        if (rel < 1e-4 && it >= 2) return finishBA();
        break;
      } else {
        lambda = Math.min(lambda * 5, 1e6);
      }
    }

    if (!accepted && lambda >= 1e5) break;
  }

  function finishBA() {
    let sumSq = 0;
    let inliers = 0;
    for (let i = 0; i < obs.length; i++) {
      const o = obs[i];
      if (ptDeg[o.pt] < 2) continue;
      const pr = projectPoint(cams[o.cam], points[o.pt], f, cx, cy, k1);
      if (!pr) continue;
      const e = Math.hypot(pr.u - o.u, pr.v - o.v);
      if (!outlierThresh || e <= outlierThresh) {
        sumSq += e * e;
        inliers++;
      }
    }
    return {
      f,
      rms: inliers ? Math.sqrt(sumSq / inliers) : curEval.rms,
      inliers,
      cost: curEval.cost,
    };
  }

  return finishBA();
}

module.exports = {
  bundleAdjust,
  distortNorm,
  undistortNorm,
  projectPoint,
};

// Accumulate only the upper triangle, preserving the summation order per cell.
function subtractBlocks(S, stride, base, y, cameras, blocks, first, count) {
  for (let j = first; j < count; j++) {
    const col = cameras[j]*6, w = blocks[cameras[j]];
    for (let a = 0; a < 6; a++) {
      const u = y[a*3], v = y[a*3+1], z = y[a*3+2];
      const row = (base+a)*stride+col;
      if (col > base) {
        for (let b=0; b<6; b++) S[row+b] -= u*w[b*3]+v*w[b*3+1]+z*w[b*3+2];
      } else {
        for (let b=col===base?a:0; b<6; b++) {
          const index = col===base ? row+b : (col+b)*stride+base+a;
          S[index] -= u*w[b*3]+v*w[b*3+1]+z*w[b*3+2];
        }
      }
    }
  }
}
