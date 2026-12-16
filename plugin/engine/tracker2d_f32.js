'use strict';

// Float32 multi-scale pyramid optical flow, relative Shi-Tomasi feature detection,
// adaptive median forward-backward gating, canonical similarity/homography RANSAC,
// and normalized cross-correlation recovery.

const motion = require('../js/motion2d');

function blur5Float32(src, w, h) {
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  const k0 = 0.0625, k1 = 0.25, k2 = 0.375;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const xm2 = x >= 2 ? x - 2 : 0;
      const xm1 = x >= 1 ? x - 1 : 0;
      const xp1 = x + 1 < w ? x + 1 : w - 1;
      const xp2 = x + 2 < w ? x + 2 : w - 1;
      tmp[row + x] =
        k0 * (src[row + xm2] + src[row + xp2]) +
        k1 * (src[row + xm1] + src[row + xp1]) +
        k2 * src[row + x];
    }
  }
  for (let y = 0; y < h; y++) {
    const ym2 = (y >= 2 ? y - 2 : 0) * w;
    const ym1 = (y >= 1 ? y - 1 : 0) * w;
    const y0 = y * w;
    const yp1 = (y + 1 < h ? y + 1 : h - 1) * w;
    const yp2 = (y + 2 < h ? y + 2 : h - 1) * w;
    for (let x = 0; x < w; x++) {
      dst[y0 + x] =
        k0 * (tmp[ym2 + x] + tmp[yp2 + x]) +
        k1 * (tmp[ym1 + x] + tmp[yp1 + x]) +
        k2 * tmp[y0 + x];
    }
  }
  return dst;
}

function scharrFloat32(img, w, h) {
  const gx = new Float32Array(w * h);
  const gy = new Float32Array(w * h);
  const s = 0.03125; // 1 / 32
  for (let y = 1; y < h - 1; y++) {
    const r0 = (y - 1) * w, r1 = y * w, r2 = (y + 1) * w;
    for (let x = 1; x < w - 1; x++) {
      const a00 = img[r0 + x - 1], a01 = img[r0 + x], a02 = img[r0 + x + 1];
      const a10 = img[r1 + x - 1],                   a12 = img[r1 + x + 1];
      const a20 = img[r2 + x - 1], a21 = img[r2 + x], a22 = img[r2 + x + 1];
      gx[r1 + x] = (3 * (a02 - a00) + 10 * (a12 - a10) + 3 * (a22 - a20)) * s;
      gy[r1 + x] = (3 * (a20 - a00) + 10 * (a21 - a01) + 3 * (a22 - a02)) * s;
    }
  }
  return { gx, gy };
}

function downsample2(blurred, w, h) {
  const nw = w >> 1, nh = h >> 1;
  const dst = new Float32Array(nw * nh);
  const maxX = w - 1, maxY = h - 1;
  for (let y = 0; y < nh; y++) {
    const sy = Math.min(maxY, y << 1) * w;
    const out = y * nw;
    for (let x = 0; x < nw; x++) {
      dst[out + x] = blurred[sy + Math.min(maxX, x << 1)];
    }
  }
  return { img: dst, w: nw, h: nh };
}

function buildPyramid(bytes, w, h, levels = 4) {
  const f0 = new Float32Array(w * h);
  for (let i = 0; i < f0.length; i++) f0[i] = bytes[i];
  let cur = blur5Float32(f0, w, h);
  let cw = w, ch = h;
  const pyr = [];
  for (let l = 0; l < levels; l++) {
    const { gx, gy } = scharrFloat32(cur, cw, ch);
    pyr.push({ w: cw, h: ch, img: cur, gx, gy });
    if (l + 1 >= levels || cw < 40 || ch < 40) break;
    const preBlur = blur5Float32(cur, cw, ch);
    const next = downsample2(preBlur, cw, ch);
    cur = next.img;
    cw = next.w;
    ch = next.h;
  }
  return pyr;
}

function sampleBilinear(arr, w, h, x, y) {
  const cx = x < 0 ? 0 : x > w - 1.001 ? w - 1.001 : x;
  const cy = y < 0 ? 0 : y > h - 1.001 ? h - 1.001 : y;
  const ix = cx | 0, iy = cy | 0;
  const fx = cx - ix, fy = cy - iy;
  const o = iy * w + ix;
  const v0 = arr[o] + fx * (arr[o + 1] - arr[o]);
  const v1 = arr[o + w] + fx * (arr[o + w + 1] - arr[o + w]);
  return v0 + fy * (v1 - v0);
}

// 4-level Float32 bidirectional Gauss-Newton Lucas-Kanade (15x15 window, 20 iters).
function lkTrack(pyrA, pyrB, ptsX, ptsY, outX, outY, status, initFromOut) {
  const n = ptsX.length;
  const L = Math.min(pyrA.length, pyrB.length);
  const scales = [];
  for (let l = 0; l < L; l++) scales.push(Math.pow(2, -l));

  const patchT = new Float32Array(225);
  const patchGx = new Float32Array(225);
  const patchGy = new Float32Array(225);

  if (!initFromOut) {
    for (let i = 0; i < n; i++) {
      outX[i] = ptsX[i];
      outY[i] = ptsY[i];
    }
  }
  for (let i = 0; i < n; i++) status[i] = 1;

  for (let l = L - 1; l >= 0; l--) {
    const la = pyrA[l], lb = pyrB[l];
    const lw = la.w, lh = la.h;
    const sc = scales[l];
    const maxW = lw - 9, maxH = lh - 9;

    for (let i = 0; i < n; i++) {
      if (!status[i]) continue;
      const px = ptsX[i] * sc;
      const py = ptsY[i] * sc;
      if (px < 8 || py < 8 || px > maxW || py > maxH) {
        if (l === 0) status[i] = 0;
        continue;
      }

      let gx0 = outX[i] * sc;
      let gy0 = outY[i] * sc;

      // Precompute 15x15 template & spatial gradient matrix H = sum([Tx Ty]^T [Tx Ty]).
      let sxx = 0, syy = 0, sxy = 0, idx = 0;
      for (let wy = -7; wy <= 7; wy++) {
        const sy = py + wy;
        const iy = sy | 0, fy = sy - iy, oRow = iy * lw;
        for (let wx = -7; wx <= 7; wx++, idx++) {
          const sx = px + wx;
          const ix = sx | 0, fx = sx - ix, o = oRow + ix;
          const i0 = la.img[o] + fx * (la.img[o + 1] - la.img[o]);
          const i1 = la.img[o + lw] + fx * (la.img[o + lw + 1] - la.img[o + lw]);
          patchT[idx] = i0 + fy * (i1 - i0);

          const x0 = la.gx[o] + fx * (la.gx[o + 1] - la.gx[o]);
          const x1 = la.gx[o + lw] + fx * (la.gx[o + lw + 1] - la.gx[o + lw]);
          const tx = x0 + fy * (x1 - x0);
          patchGx[idx] = tx;

          const y0 = la.gy[o] + fx * (la.gy[o + 1] - la.gy[o]);
          const y1 = la.gy[o + lw] + fx * (la.gy[o + lw + 1] - la.gy[o + lw]);
          const ty = y0 + fy * (y1 - y0);
          patchGy[idx] = ty;

          sxx += tx * tx;
          syy += ty * ty;
          sxy += tx * ty;
        }
      }

      const det = sxx * syy - sxy * sxy;
      if (det < 0.050625) {
        if (l === 0) status[i] = 0;
        continue;
      }
      const invDet = 1 / det;
      const maxX = lb.w - 1.001, maxY = lb.h - 1.001;

      for (let it = 0; it < 20; it++) {
        let bx = 0, by = 0, k = 0;
        for (let wy = -7; wy <= 7; wy++) {
          const sy = gy0 + wy;
          const cy = sy < 0 ? 0 : sy > maxY ? maxY : sy;
          const iy = cy | 0, fy = cy - iy, oRow = iy * lb.w;
          for (let wx = -7; wx <= 7; wx++, k++) {
            const sx = gx0 + wx;
            const cx = sx < 0 ? 0 : sx > maxX ? maxX : sx;
            const ix = cx | 0, fx = cx - ix, o = oRow + ix;
            const b0 = lb.img[o] + fx * (lb.img[o + 1] - lb.img[o]);
            const b1 = lb.img[o + lb.w] + fx * (lb.img[o + lb.w + 1] - lb.img[o + lb.w]);
            const err = patchT[k] - (b0 + fy * (b1 - b0));
            bx += patchGx[k] * err;
            by += patchGy[k] * err;
          }
        }
        const ddx = (syy * bx - sxy * by) * invDet;
        const ddy = (sxx * by - sxy * bx) * invDet;
        if (!Number.isFinite(ddx) || !Number.isFinite(ddy)) {
          status[i] = 0;
          break;
        }
        gx0 += ddx;
        gy0 += ddy;
        if (ddx * ddx + ddy * ddy < 0.0001) break;
      }

      outX[i] = gx0 / sc;
      outY[i] = gy0 / sc;
      if (l === 0 && (!Number.isFinite(outX[i]) || !Number.isFinite(outY[i]) ||
          outX[i] < 0 || outY[i] < 0 || outX[i] >= pyrB[0].w || outY[i] >= pyrB[0].h)) {
        status[i] = 0;
      }
    }
  }
}

function insideQuad(quad, px, py, scaleMargin = 1.0) {
  const cx = (quad[0][0] + quad[1][0] + quad[2][0] + quad[3][0]) * 0.25;
  const cy = (quad[0][1] + quad[1][1] + quad[2][1] + quad[3][1]) * 0.25;
  let inside = false;
  for (let i = 0, j = 3; i < 4; j = i++) {
    const xi = cx + (quad[i][0] - cx) * scaleMargin;
    const yi = cy + (quad[i][1] - cy) * scaleMargin;
    const xj = cx + (quad[j][0] - cx) * scaleMargin;
    const yj = cy + (quad[j][1] - cy) * scaleMargin;
    if ((yi > py) !== (yj > py) && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

function quadBounds(quad) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of quad) {
    if (x < x0) x0 = x;
    if (y < y0) y0 = y;
    if (x > x1) x1 = x;
    if (y > y1) y1 = y;
  }
  return { x0, y0, x1, y1, diag: Math.hypot(x1 - x0, y1 - y0) };
}

function regionExtent(region, r, s) {
  if (!region) return r * s;
  if (region.kind === 'poly') {
    return r * s * Math.max(...region.pts.map(([u, v]) => Math.hypot(u * region.x, v * region.y)));
  }
  return r * s * Math.hypot(region.x, region.y);
}

function detectCorners(pyr0, region, cx, cy, a, s, r, quad, mode, maxPts, existingPts) {
  const w = pyr0.w, h = pyr0.h;
  const { gx, gy } = pyr0;
  let x0, y0, x1, y1, bw, bh;
  if (mode === 'corner' && quad) {
    const b = quadBounds(quad);
    x0 = b.x0; y0 = b.y0; x1 = b.x1; y1 = b.y1;
    bw = Math.max(12, b.x1 - b.x0);
    bh = Math.max(12, b.y1 - b.y0);
  } else {
    const rx0 = r * s * (region ? region.x : 1);
    const ry0 = r * s * (region ? region.y : 1);
    const rot = a + (region ? region.angle : 0);
    const ca = Math.abs(Math.cos(rot)), sa = Math.abs(Math.sin(rot));
    const hx = rx0 * ca + ry0 * sa, hy = rx0 * sa + ry0 * ca;
    x0 = cx - hx; y0 = cy - hy; x1 = cx + hx; y1 = cy + hy;
    bw = 2 * rx0; bh = 2 * ry0;
  }
  const ix0 = Math.max(6, Math.floor(x0)), iy0 = Math.max(6, Math.floor(y0));
  const ix1 = Math.min(w - 7, Math.ceil(x1)), iy1 = Math.min(h - 7, Math.ceil(y1));
  if (ix1 - ix0 < 2 || iy1 - iy0 < 2) return [];

  const minDist = Math.max(3, Math.min(10, Math.min(bw, bh) * 0.125));
  const minDist2 = minDist * minDist;
  const srcBox = { center: [cx, cy], a, s };
  const insideFn = (x, y) => mode === 'corner'
    ? insideQuad(quad, x, y, 0.95)
    : motion.inside(region, srcBox, r * 0.95, x, y);

  const pts = [];
  let maxResp = 0;
  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      if (!insideFn(x, y)) continue;
      let sxx = 0, syy = 0, sxy = 0;
      for (let wy = -2; wy <= 2; wy++) {
        const row = (y + wy) * w;
        for (let wx = -2; wx <= 2; wx++) {
          const idx = row + x + wx;
          const u = gx[idx], v = gy[idx];
          sxx += u * u; syy += v * v; sxy += u * v;
        }
      }
      const tr = sxx + syy;
      const diff = sxx - syy;
      const lam = 0.5 * (tr - Math.hypot(diff, 2 * sxy));
      if (lam > 0) {
        pts.push([x, y, lam]);
        if (lam > maxResp) maxResp = lam;
      }
    }
  }
  if (!(maxResp > 1e-9)) return [];

  const thresh = maxResp * 0.02;
  const cands = [];
  for (let i = 0; i < pts.length; i++) {
    if (pts[i][2] >= thresh) cands.push(pts[i]);
  }
  cands.sort((m, n) => n[2] - m[2]);

  const chosen = [];
  const need = Math.max(0, maxPts - existingPts.length);
  const farEnough = (x, y) => {
    for (const [ex, ey] of existingPts) {
      const dx = ex - x, dy = ey - y;
      if (dx * dx + dy * dy < minDist2) return false;
    }
    for (const [cx0, cy0] of chosen) {
      const dx = cx0 - x, dy = cy0 - y;
      if (dx * dx + dy * dy < minDist2) return false;
    }
    return true;
  };
  for (let i = 0; i < cands.length && chosen.length < need; i++) {
    if (farEnough(cands[i][0], cands[i][1])) chosen.push([cands[i][0], cands[i][1]]);
  }
  return chosen;
}

// Least-squares similarity solve mapping pairs [[ux, uy], [qx, qy]].
function simFit(pairs) {
  const n = pairs.length;
  if (n < 2) return null;
  let u = 0, v = 0, x = 0, y = 0;
  for (let i = 0; i < n; i++) {
    u += pairs[i][0][0]; v += pairs[i][0][1];
    x += pairs[i][1][0]; y += pairs[i][1][1];
  }
  u /= n; v /= n; x /= n; y /= n;
  let co = 0, si = 0, den = 0;
  for (let i = 0; i < n; i++) {
    const dx = pairs[i][0][0] - u, dy = pairs[i][0][1] - v;
    const bx = pairs[i][1][0] - x, by = pairs[i][1][1] - y;
    den += dx * dx + dy * dy;
    co += dx * bx + dy * by;
    si += dx * by - dy * bx;
  }
  if (den < 1e-9) return null;
  const a = Math.atan2(si, co);
  const s = Math.hypot(co, si) / den;
  const c = Math.cos(a) * s, d = Math.sin(a) * s;
  return {
    a, s, n,
    x: x - u * c + v * d,
    y: y - u * d - v * c,
  };
}

function solveSimilarityRANSAC(pairs, tol, prevScale) {
  const n = pairs.length;
  if (n < 4) return null;
  let best = [];
  let seed = 12345;
  const trials = Math.min(150, (n * (n - 1)) >> 1);
  for (let it = 0; it < trials; it++) {
    seed = (Math.imul(1103515245, seed) + 12345) >>> 0;
    const i = seed % n;
    seed = (Math.imul(1103515245, seed) + 12345) >>> 0;
    const j = seed % n;
    if (i === j) continue;
    const [a, b] = pairs[i], [c, d] = pairs[j];
    const u = c[0] - a[0], v = c[1] - a[1], x = d[0] - b[0], y = d[1] - b[1], den = u * u + v * v;
    if (den < 1e-6) continue;
    const co = (x * u + y * v) / den;
    const si = (y * u - x * v) / den;
    const size = Math.hypot(co, si);
    if (size < 0.02 || size > 50.0 || Math.abs(size / prevScale - 1) > 0.45) continue;
    const inliers = [];
    for (let k = 0; k < n; k++) {
      const [p, q] = pairs[k], dx = p[0] - a[0], dy = p[1] - a[1];
      if (Math.hypot(b[0] + dx * co - dy * si - q[0], b[1] + dx * si + dy * co - q[1]) <= tol) {
        inliers.push(k);
      }
    }
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < 4) return null;
  let sub = best.map(idx => pairs[idx]);
  let model = simFit(sub);
  if (!model || model.s < 0.02 || model.s > 50.0 || Math.abs(model.s / prevScale - 1) > 0.45) return null;

  // One IRLS re-gathering pass on the full cloud.
  const c0 = Math.cos(model.a) * model.s, s0 = Math.sin(model.a) * model.s;
  const refinedIdx = [];
  for (let k = 0; k < n; k++) {
    const [p, q] = pairs[k];
    const px = model.x + c0 * p[0] - s0 * p[1];
    const py = model.y + s0 * p[0] + c0 * p[1];
    if (Math.hypot(px - q[0], py - q[1]) <= tol) refinedIdx.push(k);
  }
  if (refinedIdx.length >= 4) {
    const refModel = simFit(refinedIdx.map(idx => pairs[idx]));
    if (refModel && refModel.s >= 0.02 && refModel.s <= 50.0 && Math.abs(refModel.s / prevScale - 1) <= 0.45) {
      return { model: refModel, inliers: refinedIdx };
    }
  }
  return { model, inliers: best };
}

function solveLinear8(A, b) {
  const n = 8;
  const M = A.map((row, i) => [...row, b[i]]);
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
    if (Math.abs(M[piv][col]) < 1e-12) return null;
    if (piv !== col) { const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp; }
    const inv = 1 / M[col][col];
    for (let c = col; c <= n; c++) M[col][c] *= inv;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r][col];
      if (!f) continue;
      for (let c = col; c <= n; c++) M[r][c] -= f * M[col][c];
    }
  }
  return [M[0][8], M[1][8], M[2][8], M[3][8], M[4][8], M[5][8], M[6][8], M[7][8], 1];
}

function dltHomography(srcPts, dstPts) {
  const n = srcPts.length;
  if (n < 4) return null;
  let sx = 0, sy = 0, dx = 0, dy = 0;
  for (let i = 0; i < n; i++) {
    sx += srcPts[i][0]; sy += srcPts[i][1];
    dx += dstPts[i][0]; dy += dstPts[i][1];
  }
  sx /= n; sy /= n; dx /= n; dy /= n;
  let ds = 0, dd = 0;
  for (let i = 0; i < n; i++) {
    ds += Math.hypot(srcPts[i][0] - sx, srcPts[i][1] - sy);
    dd += Math.hypot(dstPts[i][0] - dx, dstPts[i][1] - dy);
  }
  if (ds < 1e-6 || dd < 1e-6) return null;
  const ks = (n * Math.SQRT2) / ds, kd = (n * Math.SQRT2) / dd;
  const ATA = Array.from({ length: 8 }, () => new Float64Array(8));
  const ATb = new Float64Array(8);
  for (let i = 0; i < n; i++) {
    const u = (srcPts[i][0] - sx) * ks, v = (srcPts[i][1] - sy) * ks;
    const x = (dstPts[i][0] - dx) * kd, y = (dstPts[i][1] - dy) * kd;
    const r1 = [u, v, 1, 0, 0, 0, -x * u, -x * v];
    const r2 = [0, 0, 0, u, v, 1, -y * u, -y * v];
    for (let r = 0; r < 8; r++) {
      ATb[r] += r1[r] * x + r2[r] * y;
      for (let c = 0; c < 8; c++) ATA[r][c] += r1[r] * r1[c] + r2[r] * r2[c];
    }
  }
  const hNorm = solveLinear8(ATA, ATb);
  if (!hNorm) return null;
  // Denormalize: H = inv(Td) * Hnorm * Ts
  const Ts = [ks, 0, -ks * sx, 0, ks, -ks * sy, 0, 0, 1];
  const invTd = [1 / kd, 0, dx, 0, 1 / kd, dy, 0, 0, 1];
  const mul3 = (a, b) => {
    const o = new Array(9);
    for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
      o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
    return o;
  };
  return mul3(invTd, mul3(hNorm, Ts));
}

function applyH(H, p) {
  const w = H[6] * p[0] + H[7] * p[1] + H[8];
  if (Math.abs(w) < 1e-10) return null;
  return [(H[0] * p[0] + H[1] * p[1] + H[2]) / w, (H[3] * p[0] + H[4] * p[1] + H[5]) / w];
}

function solveHomographyRANSAC(srcPts, dstPts, tol = 2.5) {
  const n = srcPts.length;
  if (n < 4) return null;
  let best = [];
  let seed = 54321;
  const pick = [];
  for (let it = 0; it < 70; it++) {
    pick.length = 0;
    for (let k = 0; k < 4; k++) {
      seed = (Math.imul(1103515245, seed) + 12345) >>> 0;
      const idx = seed % n;
      if (pick.includes(idx)) { k--; if (it > 50) break; continue; }
      pick.push(idx);
    }
    if (pick.length < 4) continue;
    const H = dltHomography(pick.map(i => srcPts[i]), pick.map(i => dstPts[i]));
    if (!H) continue;
    const inliers = [];
    for (let k = 0; k < n; k++) {
      const q = applyH(H, srcPts[k]);
      if (q && Math.hypot(q[0] - dstPts[k][0], q[1] - dstPts[k][1]) <= tol) inliers.push(k);
    }
    if (inliers.length > best.length) best = inliers;
  }
  if (best.length < 4) return null;
  const H = dltHomography(best.map(i => srcPts[i]), best.map(i => dstPts[i]));
  if (!H) return null;
  const refined = [];
  for (let k = 0; k < n; k++) {
    const q = applyH(H, srcPts[k]);
    if (q && Math.hypot(q[0] - dstPts[k][0], q[1] - dstPts[k][1]) <= tol) refined.push(k);
  }
  if (refined.length >= 4) {
    const Hr = dltHomography(refined.map(i => srcPts[i]), refined.map(i => dstPts[i]));
    if (Hr) return { H: Hr, inliers: refined };
  }
  return { H, inliers: best };
}

function tplExtract(imgF32, w, h, cx, cy, rx, ry) {
  const pw = 2 * rx + 1, ph = 2 * ry + 1;
  const tpl = new Float32Array(pw * ph);
  let sum = 0;
  for (let dy = -ry, k = 0; dy <= ry; dy++) {
    for (let dx = -rx; dx <= rx; dx++, k++) {
      const v = sampleBilinear(imgF32, w, h, cx + dx, cy + dy);
      tpl[k] = v;
      sum += v;
    }
  }
  const mean = sum / tpl.length;
  let energy = 0;
  for (let k = 0; k < tpl.length; k++) {
    tpl[k] -= mean;
    energy += tpl[k] * tpl[k];
  }
  return energy > 1e-4 ? { rx, ry, pw, ph, tpl, energy } : null;
}

function tplMatch(imgF32, w, h, t, guessX, guessY, range) {
  if (!t) return null;
  const { rx, ry, pw, ph, tpl, energy } = t;
  const xMin = Math.max(rx, Math.floor(guessX - range));
  const xMax = Math.min(w - rx - 1, Math.ceil(guessX + range));
  const yMin = Math.max(ry, Math.floor(guessY - range));
  const yMax = Math.min(h - ry - 1, Math.ceil(guessY + range));
  if (xMin > xMax || yMin > yMax) return null;
  const n = tpl.length;

  function score(cx, cy) {
    if (cx < rx || cy < ry || cx >= w - rx || cy >= h - ry) return -1;
    let sum = 0, sq = 0, dot = 0, k = 0;
    for (let dy = cy - ry; dy <= cy + ry; dy++) {
      const row = dy * w;
      for (let dx = cx - rx; dx <= cx + rx; dx++, k++) {
        const v = imgF32[row + dx];
        sum += v; sq += v * v; dot += tpl[k] * v;
      }
    }
    const varB = sq - (sum * sum) / n;
    if (varB < 1e-4) return -1;
    return dot / Math.sqrt(energy * varB);
  }

  let bx = Math.max(xMin, Math.min(xMax, Math.round(guessX)));
  let by = Math.max(yMin, Math.min(yMax, Math.round(guessY)));
  let best = -1;
  for (let y = yMin; y <= yMax; y++) {
    for (let x = xMin; x <= xMax; x++) {
      const sc = score(x, y);
      if (sc > best) { best = sc; bx = x; by = y; }
    }
  }
  if (best < 0.55) return null;
  const sub = (l, r) => Math.max(-0.5, Math.min(0.5, (l - r) / (2 * (l + r - 2 * best) || 1)));
  return {
    x: bx + sub(score(bx - 1, by), score(bx + 1, by)),
    y: by + sub(score(bx, by - 1), score(bx, by + 1)),
    score: best,
  };
}

function validQuad(before, after) {
  const turn = (c, i) => {
    const u = [c[(i + 1) % 4][0] - c[i][0], c[(i + 1) % 4][1] - c[i][1]];
    const v = [c[(i + 2) % 4][0] - c[i][0], c[(i + 2) % 4][1] - c[i][1]];
    return u[0] * v[1] - u[1] * v[0];
  };
  return after.every((_, i) => {
    const ratio = turn(after, i) / (turn(before, i) || 1e-9);
    return ratio > 0.35 && ratio < 2.8;
  });
}

function cropROI(bytes, w, h, x0, y0, rw, rh) {
  const dst = new Uint8Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    const off = (y0 + y) * w + x0;
    dst.set(bytes.subarray(off, off + rw), y * rw);
  }
  return dst;
}

function createPassTracker(w, h, seed, mode, channels, maxPts) {
  const invRot = (dx, dy, a, s) => {
    const c = Math.cos(-a) / s, si = Math.sin(-a) / s;
    return [dx * c - dy * si, dx * si + dy * c];
  };

  const state = {
    pts: [],
    refPts: [],
    initCount: 0,
    cx: seed.p[0],
    cy: seed.p[1],
    a: seed.a || 0,
    s: seed.s || 1,
    quad: seed.c && seed.c.length === 4 ? seed.c.map(q => q.slice()) : null,
    refQuad: seed.c && seed.c.length === 4 ? seed.c.map(q => q.slice()) : null,
    vel: [0, 0],
    tplOrigin: null,
    lostCount: 0,
    frameCount: 0,
  };

  function roiFor(includePts) {
    let minX, minY, maxX, maxY, bw, bh;
    if (mode === 'corner' && state.quad) {
      const b = quadBounds(state.quad);
      minX = b.x0; minY = b.y0; maxX = b.x1; maxY = b.y1;
      bw = Math.max(12, maxX - minX); bh = Math.max(12, maxY - minY);
    } else {
      const rx0 = seed.r * state.s * (seed.region ? seed.region.x : 1);
      const ry0 = seed.r * state.s * (seed.region ? seed.region.y : 1);
      const rot = state.a + (seed.region ? seed.region.angle : 0);
      const ca = Math.abs(Math.cos(rot)), sa = Math.abs(Math.sin(rot));
      const hx = rx0 * ca + ry0 * sa, hy = rx0 * sa + ry0 * ca;
      minX = state.cx - hx; minY = state.cy - hy; maxX = state.cx + hx; maxY = state.cy + hy;
      bw = 2 * rx0; bh = 2 * ry0;
    }
    const pad = Math.max(
      24,
      Math.ceil(Math.max(Math.abs(state.vel[0]), Math.abs(state.vel[1])) * 2.5) + 12,
      Math.min(48, Math.ceil(0.75 * Math.max(bw, bh))) + 12
    );
    let x0 = minX + Math.min(0, state.vel[0]) - pad;
    let y0 = minY + Math.min(0, state.vel[1]) - pad;
    let x1 = maxX + Math.max(0, state.vel[0]) + pad;
    let y1 = maxY + Math.max(0, state.vel[1]) + pad;
    if (includePts && state.pts.length) {
      for (const [px, py] of state.pts) {
        if (px - 12 < x0) x0 = px - 12;
        if (py - 12 < y0) y0 = py - 12;
        if (px + 12 > x1) x1 = px + 12;
        if (py + 12 > y1) y1 = py + 12;
      }
    }
    const ix0 = Math.max(0, Math.floor(x0)), iy0 = Math.max(0, Math.floor(y0));
    const ix1 = Math.min(w, Math.ceil(x1)), iy1 = Math.min(h, Math.ceil(y1));
    return { x0: ix0, y0: iy0, rw: Math.max(1, ix1 - ix0), rh: Math.max(1, iy1 - iy0) };
  }

  function seedFromPyr(pyr, ox, oy) {
    const localExisting = state.pts.map(([px, py]) => [px - ox, py - oy]);
    const localQuad = state.quad ? state.quad.map(([qx, qy]) => [qx - ox, qy - oy]) : null;
    const found = detectCorners(
      pyr[0], seed.region, state.cx - ox, state.cy - oy, state.a, state.s, seed.r,
      localQuad, mode, maxPts, localExisting
    );
    for (const [lx, ly] of found) {
      const gx = lx + ox, gy = ly + oy;
      state.pts.push([gx, gy]);
      state.refPts.push(mode === 'corner' ? [gx, gy] : invRot(gx - state.cx, gy - state.cy, state.a, state.s));
    }
    if (!state.initCount) state.initCount = Math.max(1, state.pts.length);
  }

  function initOrigin(prevBytes) {
    const roi = roiFor(false);
    const pyr0 = buildPyramid(cropROI(prevBytes, w, h, roi.x0, roi.y0, roi.rw, roi.rh), roi.rw, roi.rh, 4);
    const rx = Math.max(4, Math.min(6, Math.round(seed.r * (seed.region ? seed.region.x : 1) * 0.5)));
    const ry = Math.max(4, Math.min(6, Math.round(seed.r * (seed.region ? seed.region.y : 1) * 0.5)));
    state.tplOrigin = tplExtract(pyr0[0].img, roi.rw, roi.rh, state.cx - roi.x0, state.cy - roi.y0, rx, ry);
    seedFromPyr(pyr0, roi.x0, roi.y0);
    if (mode === 'corner' && state.refQuad) state.refPts = state.pts.map(p => p.slice());
  }

  function step(prevBytes, nextBytes, last) {
    if (!state.frameCount && !state.initCount) initOrigin(prevBytes);
    state.frameCount++;

    if (!nextBytes.some(v => v !== nextBytes[0])) {
      state.pts = [];
      state.lostCount++;
      return null;
    }

    const roi = roiFor(true);
    const { x0: rx0, y0: ry0, rw, rh } = roi;
    const pyrA = buildPyramid(cropROI(prevBytes, w, h, rx0, ry0, rw, rh), rw, rh, 4);
    const pyrB = buildPyramid(cropROI(nextBytes, w, h, rx0, ry0, rw, rh), rw, rh, 4);

    const n = state.pts.length;
    if (n >= 3) {
      const ptsX = new Float64Array(n), ptsY = new Float64Array(n);
      const outX = new Float64Array(n), outY = new Float64Array(n);
      const st1 = new Uint8Array(n);
      const hasVel = Math.hypot(state.vel[0], state.vel[1]) > 0.75;
      for (let i = 0; i < n; i++) {
        ptsX[i] = state.pts[i][0] - rx0;
        ptsY[i] = state.pts[i][1] - ry0;
        outX[i] = ptsX[i] + (hasVel ? state.vel[0] : 0);
        outY[i] = ptsY[i] + (hasVel ? state.vel[1] : 0);
      }

      lkTrack(pyrA, pyrB, ptsX, ptsY, outX, outY, st1, hasVel);
      if (hasVel) {
        let ok = 0;
        for (let i = 0; i < n; i++) if (st1[i]) ok++;
        if (ok < Math.min(6, n)) {
          const zOutX = new Float64Array(n), zOutY = new Float64Array(n), zSt = new Uint8Array(n);
          lkTrack(pyrA, pyrB, ptsX, ptsY, zOutX, zOutY, zSt, false);
          let zOk = 0;
          for (let i = 0; i < n; i++) if (zSt[i]) zOk++;
          if (zOk > ok) { outX.set(zOutX); outY.set(zOutY); st1.set(zSt); }
        }
      }

      const backX = ptsX.slice(), backY = ptsY.slice(), st2 = new Uint8Array(n);
      lkTrack(pyrB, pyrA, outX, outY, backX, backY, st2, true);

      const raw = [];
      for (let i = 0; i < n; i++) {
        if (!st1[i] || !st2[i]) continue;
        const fb = Math.hypot(backX[i] - ptsX[i], backY[i] - ptsY[i]);
        raw.push({ i, nx: outX[i] + rx0, ny: outY[i] + ry0, fb });
      }

      if (raw.length >= 4) {
        const fbs = raw.map(r => r.fb).sort((m, k) => m - k);
        const medFB = fbs[fbs.length >> 1];
        const fbThresh = Math.max(0.75, medFB * 1.5);
        const kept = raw.filter(r => r.fb <= fbThresh);

        if (mode === 'corner' && state.quad && state.refQuad && kept.length >= 4) {
          const srcPts = kept.map(r => state.refPts[r.i]);
          const dstPts = kept.map(r => [r.nx, r.ny]);
          const fit = solveHomographyRANSAC(srcPts, dstPts, Math.max(2.0, quadBounds(state.quad).diag * 0.02));
          if (fit && fit.inliers.length >= Math.max(4, Math.round(kept.length * 0.35))) {
            const newQuad = state.refQuad.map(q => applyH(fit.H, q));
            if (newQuad.every(Boolean) && validQuad(state.quad, newQuad)) {
              const nextPts = [], nextRefs = [];
              for (const k of fit.inliers) {
                const r = kept[k];
                if (insideQuad(newQuad, r.nx, r.ny, 1.05)) {
                  nextPts.push([r.nx, r.ny]);
                  nextRefs.push(state.refPts[r.i]);
                }
              }
              const ncx = (newQuad[0][0] + newQuad[1][0] + newQuad[2][0] + newQuad[3][0]) * 0.25;
              const ncy = (newQuad[0][1] + newQuad[1][1] + newQuad[2][1] + newQuad[3][1]) * 0.25;
              state.vel = [ncx - state.cx, ncy - state.cy];
              state.cx = ncx; state.cy = ncy; state.quad = newQuad;
              state.pts = nextPts; state.refPts = nextRefs;
              state.lostCount = 0;
              if (state.pts.length < Math.max(12, Math.floor(0.6 * state.initCount))) seedFromPyr(pyrB, rx0, ry0);
              return { persistent: true, c: newQuad.map(q => q.slice()), p: [ncx, ncy], appearance: 1, n: Math.max(fit.inliers.length, state.pts.length) };
            }
          }
        } else if (mode !== 'corner' && kept.length >= 4) {
          const pairs = kept.map(r => [state.refPts[r.i], [r.nx, r.ny]]);
          const bw = 2 * seed.r * (seed.region ? seed.region.x : 1);
          const bh = 2 * seed.r * (seed.region ? seed.region.y : 1);
          const tol = Math.max(1.0, 0.03 * state.s * Math.min(bw, bh));
          const fit = solveSimilarityRANSAC(pairs, tol, state.s);
          const minInliers = Math.max(4, Math.floor(kept.length * 0.35));
          if (fit && fit.inliers.length >= minInliers) {
            const m = fit.model;
            const srcBox = { center: [m.x, m.y], a: m.a, s: m.s };
            const nextPts = [], nextRefs = [];
            for (const k of fit.inliers) {
              const r = kept[k];
              if (motion.inside(seed.region, srcBox, seed.r * 1.05, r.nx, r.ny)) {
                nextPts.push([r.nx, r.ny]);
                nextRefs.push(state.refPts[r.i]);
              }
            }
            state.vel = [m.x - state.cx, m.y - state.cy];
            state.cx = m.x; state.cy = m.y; state.a = m.a; state.s = m.s;
            state.pts = nextPts; state.refPts = nextRefs;
            state.lostCount = 0;
            if (state.pts.length < Math.max(12, Math.floor(0.6 * state.initCount))) seedFromPyr(pyrB, rx0, ry0);
            return {
              persistent: true,
              x: m.x,
              y: m.y,
              a: channels && channels.rotation ? m.a : seed.a,
              s: channels && channels.scale ? m.s : seed.s,
              appearance: 1,
              n: Math.max(fit.inliers.length, state.pts.length),
            };
          }
        }
      }
    }

    // Tether-style NCC template recovery fallback (score > 0.55) against Frame-0 origin template only.
    if (mode !== 'corner' && state.tplOrigin) {
      const gapStep = 1 + (state.lostCount || 0);
      const guessX = state.cx + state.vel[0] * gapStep;
      const guessY = state.cy + state.vel[1] * gapStep;
      const bw = 2 * seed.r * (seed.region ? seed.region.x : 1);
      const bh = 2 * seed.r * (seed.region ? seed.region.y : 1);
      const range = Math.max(12, Math.min(48, Math.round(state.s * Math.min(bw, bh)) + (state.lostCount || 0) * 6));
      const padM = range + Math.max(state.tplOrigin.rx, state.tplOrigin.ry) + 6;
      const mx0 = Math.max(0, Math.floor(guessX - padM)), my0 = Math.max(0, Math.floor(guessY - padM));
      const mx1 = Math.min(w, Math.ceil(guessX + padM)), my1 = Math.min(h, Math.ceil(guessY + padM));
      const mw = mx1 - mx0, mh = my1 - my0;
      if (mw > 16 && mh > 16) {
        const crop = cropROI(nextBytes, w, h, mx0, my0, mw, mh);
        const fCrop = new Float32Array(mw * mh);
        for (let i = 0; i < crop.length; i++) fCrop[i] = crop[i];
        const bCrop = blur5Float32(fCrop, mw, mh);
        const tm = tplMatch(bCrop, mw, mh, state.tplOrigin, guessX - mx0, guessY - my0, range);
        if (tm && tm.score > 0.55) {
          const tx = tm.x + mx0, ty = tm.y + my0;
          const vx = (tx - state.cx) / gapStep, vy = (ty - state.cy) / gapStep;
          const prevSpd = Math.hypot(state.vel[0], state.vel[1]);
          const snapSpd = Math.hypot(vx, vy);
          state.vel = snapSpd > Math.max(10, prevSpd * 3) ? [state.vel[0] * 0.5, state.vel[1] * 0.5] : [vx, vy];
          state.cx = tx; state.cy = ty;
          state.pts = []; state.refPts = [];
          state.lostCount = 0;
          const rNew = roiFor(false);
          const pyrNew = buildPyramid(cropROI(nextBytes, w, h, rNew.x0, rNew.y0, rNew.rw, rNew.rh), rNew.rw, rNew.rh, 4);
          seedFromPyr(pyrNew, rNew.x0, rNew.y0);
          return {
            persistent: true,
            x: tx,
            y: ty,
            a: channels && channels.rotation ? state.a : seed.a,
            s: channels && channels.scale ? state.s : seed.s,
            appearance: tm.score,
            n: state.pts.length,
          };
        }
      }
    }

    state.lostCount = (state.lostCount || 0) + 1;
    state.pts = [];
    return null;
  }

  return { step };
}

module.exports = {
  buildPyramid,
  lkTrack,
  detectCorners,
  createPassTracker,
};
