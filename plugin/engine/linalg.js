'use strict';

/**
 * Clean-room 3D vector, 3x3 matrix, SO(3), SVD, and sparse/dense linear solvers
 * for openTracker.
 */

function eye3() {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

function zeros3() {
  return [0, 0, 0, 0, 0, 0, 0, 0, 0];
}

function add3(a, b) {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function sub3(a, b) {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function scale3(a, s) {
  return [a[0] * s, a[1] * s, a[2] * s];
}

function dot3(a, b) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function cross3(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function normSq3(a) {
  return a[0] * a[0] + a[1] * a[1] + a[2] * a[2];
}

function norm3(a) {
  return Math.hypot(a[0], a[1], a[2]);
}

function unit3(a) {
  const n = Math.hypot(a[0], a[1], a[2]);
  if (n < 1e-15) return [0, 0, 0];
  return [a[0] / n, a[1] / n, a[2] / n];
}

function skew(v) {
  return [
    0, -v[2], v[1],
    v[2], 0, -v[0],
    -v[1], v[0], 0,
  ];
}

function mat3Mul(A, B) {
  return [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6],
    A[0] * B[1] + A[1] * B[4] + A[2] * B[7],
    A[0] * B[2] + A[1] * B[5] + A[2] * B[8],

    A[3] * B[0] + A[4] * B[3] + A[5] * B[6],
    A[3] * B[1] + A[4] * B[4] + A[5] * B[7],
    A[3] * B[2] + A[4] * B[5] + A[5] * B[8],

    A[6] * B[0] + A[7] * B[3] + A[8] * B[6],
    A[6] * B[1] + A[7] * B[4] + A[8] * B[7],
    A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
  ];
}

function mat3MulT(A, B) {
  return [
    A[0] * B[0] + A[1] * B[1] + A[2] * B[2],
    A[0] * B[3] + A[1] * B[4] + A[2] * B[5],
    A[0] * B[6] + A[1] * B[7] + A[2] * B[8],

    A[3] * B[0] + A[4] * B[1] + A[5] * B[2],
    A[3] * B[3] + A[4] * B[4] + A[5] * B[5],
    A[3] * B[6] + A[4] * B[7] + A[5] * B[8],

    A[6] * B[0] + A[7] * B[1] + A[8] * B[2],
    A[6] * B[3] + A[7] * B[4] + A[8] * B[5],
    A[6] * B[6] + A[7] * B[7] + A[8] * B[8],
  ];
}

function mat3TMul(A, B) {
  return [
    A[0] * B[0] + A[3] * B[3] + A[6] * B[6],
    A[0] * B[1] + A[3] * B[4] + A[6] * B[7],
    A[0] * B[2] + A[3] * B[5] + A[6] * B[8],

    A[1] * B[0] + A[4] * B[3] + A[7] * B[6],
    A[1] * B[1] + A[4] * B[4] + A[7] * B[7],
    A[1] * B[2] + A[4] * B[5] + A[7] * B[8],

    A[2] * B[0] + A[5] * B[3] + A[8] * B[6],
    A[2] * B[1] + A[5] * B[4] + A[8] * B[7],
    A[2] * B[2] + A[5] * B[5] + A[8] * B[8],
  ];
}

function mat3T(A) {
  return [
    A[0], A[3], A[6],
    A[1], A[4], A[7],
    A[2], A[5], A[8],
  ];
}

function mat3Vec(A, v) {
  return [
    A[0] * v[0] + A[1] * v[1] + A[2] * v[2],
    A[3] * v[0] + A[4] * v[1] + A[5] * v[2],
    A[6] * v[0] + A[7] * v[1] + A[8] * v[2],
  ];
}

function mat3TVec(A, v) {
  return [
    A[0] * v[0] + A[3] * v[1] + A[6] * v[2],
    A[1] * v[0] + A[4] * v[1] + A[7] * v[2],
    A[2] * v[0] + A[5] * v[1] + A[8] * v[2],
  ];
}

function det3(A) {
  return (
    A[0] * (A[4] * A[8] - A[5] * A[7]) -
    A[1] * (A[3] * A[8] - A[5] * A[6]) +
    A[2] * (A[3] * A[7] - A[4] * A[6])
  );
}

function inv3(A) {
  const c00 = A[4] * A[8] - A[5] * A[7];
  const c01 = -(A[3] * A[8] - A[5] * A[6]);
  const c02 = A[3] * A[7] - A[4] * A[6];
  const d = A[0] * c00 + A[1] * c01 + A[2] * c02;
  if (Math.abs(d) < 1e-18) return null;
  const s = 1 / d;
  return [
    c00 * s,
    (-(A[1] * A[8] - A[2] * A[7])) * s,
    (A[1] * A[5] - A[2] * A[4]) * s,
    c01 * s,
    (A[0] * A[8] - A[2] * A[6]) * s,
    (-(A[0] * A[5] - A[2] * A[3])) * s,
    c02 * s,
    (-(A[0] * A[7] - A[1] * A[6])) * s,
    (A[0] * A[4] - A[1] * A[3]) * s,
  ];
}

function expSO3(w) {
  const theta2 = w[0] * w[0] + w[1] * w[1] + w[2] * w[2];
  const theta = Math.sqrt(theta2);
  let a, b;
  if (theta < 1e-6) {
    a = 1 - theta2 / 6 + (theta2 * theta2) / 120;
    b = 0.5 - theta2 / 24 + (theta2 * theta2) / 720;
  } else {
    a = Math.sin(theta) / theta;
    b = (1 - Math.cos(theta)) / theta2;
  }
  const wx = w[0], wy = w[1], wz = w[2];
  const xx = wx * wx, yy = wy * wy, zz = wz * wz;
  const xy = wx * wy, xz = wx * wz, yz = wy * wz;
  return [
    1 - b * (yy + zz), b * xy - a * wz, b * xz + a * wy,
    b * xy + a * wz, 1 - b * (xx + zz), b * yz - a * wx,
    b * xz - a * wy, b * yz + a * wx, 1 - b * (xx + yy),
  ];
}

function logSO3(R) {
  const tr = R[0] + R[4] + R[8];
  const cosT = Math.max(-1, Math.min(1, 0.5 * (tr - 1)));
  const theta = Math.acos(cosT);
  const rx = R[7] - R[5];
  const ry = R[2] - R[6];
  const rz = R[3] - R[1];
  if (theta < 1e-6) {
    const s = 0.5 + (theta * theta) / 12;
    return [rx * s, ry * s, rz * s];
  }
  if (Math.PI - theta < 1e-4) {
    // Near 180 deg rotation: extract axis from (R + R^T)/2 - cos(theta)*I = (1 - cos(theta)) * u u^T
    const omc = Math.max(1e-12, 1 - cosT);
    const xx = Math.max(0, (R[0] - cosT) / omc);
    const yy = Math.max(0, (R[4] - cosT) / omc);
    const zz = Math.max(0, (R[8] - cosT) / omc);
    let ax, ay, az;
    if (xx >= yy && xx >= zz) {
      ax = Math.sqrt(xx);
      ay = (R[1] + R[3]) / (2 * omc * ax);
      az = (R[2] + R[6]) / (2 * omc * ax);
    } else if (yy >= xx && yy >= zz) {
      ay = Math.sqrt(yy);
      ax = (R[1] + R[3]) / (2 * omc * ay);
      az = (R[5] + R[7]) / (2 * omc * ay);
    } else {
      az = Math.sqrt(zz);
      ax = (R[2] + R[6]) / (2 * omc * az);
      ay = (R[5] + R[7]) / (2 * omc * az);
    }
    const u = unit3([ax, ay, az]);
    // Resolve sign ambiguity using skew-symmetric components
    if (u[0] * rx + u[1] * ry + u[2] * rz < 0) {
      return [-u[0] * theta, -u[1] * theta, -u[2] * theta];
    }
    return [u[0] * theta, u[1] * theta, u[2] * theta];
  }
  const s = theta / (2 * Math.sin(theta));
  return [rx * s, ry * s, rz * s];
}

/**
 * Jacobi symmetric eigensolver for nxn symmetric matrix A (row-major).
 * Returns { vals, vecs } sorted descending by eigenvalue, where vecs[k] is eigenvector k.
 */
function eigSym(A, n = 3, maxIter = 60) {
  const M = Float64Array.from(A);
  const V = new Float64Array(n * n);
  for (let i = 0; i < n; i++) V[i * n + i] = 1;

  for (let iter = 0; iter < maxIter; iter++) {
    let p = 0, q = 1, maxOff = 0;
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        const v = Math.abs(M[i * n + j]);
        if (v > maxOff) {
          maxOff = v;
          p = i;
          q = j;
        }
      }
    }
    if (maxOff < 1e-14) break;

    const app = M[p * n + p];
    const aqq = M[q * n + q];
    const apq = M[p * n + q];
    const tau = (aqq - app) / (2 * apq);
    const t = tau >= 0
      ? 1 / (tau + Math.sqrt(1 + tau * tau))
      : -1 / (-tau + Math.sqrt(1 + tau * tau));
    const c = 1 / Math.sqrt(1 + t * t);
    const s = t * c;

    M[p * n + p] = app - t * apq;
    M[q * n + q] = aqq + t * apq;
    M[p * n + q] = 0;
    M[q * n + p] = 0;

    for (let r = 0; r < n; r++) {
      if (r !== p && r !== q) {
        const mrp = M[r * n + p];
        const mrq = M[r * n + q];
        M[r * n + p] = c * mrp - s * mrq;
        M[p * n + r] = M[r * n + p];
        M[r * n + q] = s * mrp + c * mrq;
        M[q * n + r] = M[r * n + q];
      }
      const vrp = V[r * n + p];
      const vrq = V[r * n + q];
      V[r * n + p] = c * vrp - s * vrq;
      V[r * n + q] = s * vrp + c * vrq;
    }
  }

  const pairs = [];
  for (let i = 0; i < n; i++) {
    const vec = new Array(n);
    for (let r = 0; r < n; r++) vec[r] = V[r * n + i];
    pairs.push({ val: M[i * n + i], vec });
  }
  pairs.sort((a, b) => b.val - a.val);
  return {
    vals: pairs.map((p) => p.val),
    vecs: pairs.map((p) => p.vec),
  };
}

function perpUnit(u) {
  const a = Math.abs(u[0]) < 0.8 ? [1, 0, 0] : [0, 1, 0];
  return unit3(cross3(u, a));
}

/**
 * 3x3 SVD: A = U * diag(S) * V^T, with det(U) = +1, det(V) = +1 when A is non-singular;
 * handles rank-2 / rank-1 matrices cleanly (Essential / Fundamental matrices).
 */
function svd3(A) {
  const B = mat3TMul(A, A);
  const { vals, vecs } = eigSym(B, 3, 60);

  let v0 = vecs[0];
  let v1 = vecs[1];
  let v2 = cross3(v0, v1);
  if (dot3(v2, vecs[2]) < 0) {
    v2 = vecs[2];
    v1 = scale3(v1, -1);
  }
  v0 = unit3(v0);
  v1 = unit3(sub3(v1, scale3(v0, dot3(v0, v1))));
  v2 = unit3(cross3(v0, v1));

  const s0 = Math.sqrt(Math.max(0, vals[0]));
  const s1 = Math.sqrt(Math.max(0, vals[1]));
  const s2 = Math.sqrt(Math.max(0, vals[2]));

  let u0, u1, u2;
  if (s0 > 1e-12) {
    u0 = unit3(mat3Vec(A, v0));
  } else {
    u0 = [1, 0, 0];
  }
  if (s1 > 1e-12) {
    const raw1 = mat3Vec(A, v1);
    u1 = unit3(sub3(raw1, scale3(u0, dot3(u0, raw1))));
    if (norm3(u1) < 1e-10) u1 = perpUnit(u0);
  } else {
    u1 = perpUnit(u0);
  }
  u2 = unit3(cross3(u0, u1));

  // Verify third singular value sign if non-zero
  if (s2 > 1e-12) {
    const raw2 = mat3Vec(A, v2);
    if (dot3(raw2, u2) < 0) {
      // Allow negative sign to reflect into det(U*V^T) parity
      u2 = scale3(u2, -1);
    }
  }

  const U = [
    u0[0], u1[0], u2[0],
    u0[1], u1[1], u2[1],
    u0[2], u1[2], u2[2],
  ];
  const V = [
    v0[0], v1[0], v2[0],
    v0[1], v1[1], v2[1],
    v0[2], v1[2], v2[2],
  ];
  return { U, S: [s0, s1, s2], V };
}

function orthonormalize(R) {
  const { U, V } = svd3(R);
  let Q = mat3MulT(U, V);
  if (det3(Q) < 0) {
    const Uf = [
      U[0], U[1], -U[2],
      U[3], U[4], -U[5],
      U[6], U[7], -U[8],
    ];
    Q = mat3MulT(Uf, V);
  }
  return Q;
}

/**
 * Gaussian elimination with partial pivoting for dense n x n system A x = b.
 * Modifies copies, leaving inputs untouched.
 */
function solveDense(A, b, n = b.length) {
  const M = Float64Array.from(A);
  const rhs = Float64Array.from(b);

  for (let k = 0; k < n; k++) {
    let piv = k;
    let best = Math.abs(M[k * n + k]);
    for (let i = k + 1; i < n; i++) {
      const v = Math.abs(M[i * n + k]);
      if (v > best) {
        best = v;
        piv = i;
      }
    }
    if (best < 1e-16) return null;
    if (piv !== k) {
      for (let j = k; j < n; j++) {
        const tmp = M[k * n + j];
        M[k * n + j] = M[piv * n + j];
        M[piv * n + j] = tmp;
      }
      const tr = rhs[k];
      rhs[k] = rhs[piv];
      rhs[piv] = tr;
    }

    const invDiag = 1 / M[k * n + k];
    for (let i = k + 1; i < n; i++) {
      const f = M[i * n + k] * invDiag;
      if (f === 0) continue;
      for (let j = k + 1; j < n; j++) {
        M[i * n + j] -= f * M[k * n + j];
      }
      rhs[i] -= f * rhs[k];
    }
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = rhs[i];
    for (let j = i + 1; j < n; j++) s -= M[i * n + j] * x[j];
    x[i] = s / M[i * n + i];
  }
  return x;
}

/**
 * Symmetric positive-definite Cholesky solver exploiting semi-bandwidth bw
 * (plus optional dense border columns at indices >= nCore for arrowhead focal BA).
 */
function bandedCholeskySolve(A, b, n, bw = n, nCore = n) {
  const L = new Float64Array(n * n);
  for (let i = 0; i < n; i++) {
    const jStart = i >= nCore ? 0 : Math.max(0, i - bw);
    for (let j = jStart; j <= i; j++) {
      let s = A[i * n + j];
      const kStart = i >= nCore ? 0 : Math.max(0, i - bw);
      for (let k = kStart; k < j; k++) {
        s -= L[i * n + k] * L[j * n + k];
      }
      if (i === j) {
        if (!(s > 1e-18)) return null;
        L[i * n + j] = Math.sqrt(s);
      } else {
        L[i * n + j] = s / L[j * n + j];
      }
    }
  }

  const y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    let s = b[i];
    const jStart = i >= nCore ? 0 : Math.max(0, i - bw);
    for (let j = jStart; j < i; j++) {
      s -= L[i * n + j] * y[j];
    }
    y[i] = s / L[i * n + i];
  }

  const x = new Float64Array(n);
  for (let i = n - 1; i >= 0; i--) {
    let s = y[i];
    const jEnd = i >= nCore ? n - 1 : Math.min(nCore - 1, i + bw);
    for (let j = i + 1; j <= jEnd; j++) {
      s -= L[j * n + i] * x[j];
    }
    if (i < nCore) {
      for (let j = nCore; j < n; j++) {
        s -= L[j * n + i] * x[j];
      }
    }
    x[i] = s / L[i * n + i];
  }
  return x;
}

module.exports = {
  eye3,
  zeros3,
  add3,
  sub3,
  scale3,
  dot3,
  cross3,
  normSq3,
  norm3,
  unit3,
  skew,
  mat3Mul,
  mat3MulT,
  mat3TMul,
  mat3T,
  mat3Vec,
  mat3TVec,
  det3,
  inv3,
  expSO3,
  logSO3,
  eigSym,
  svd3,
  orthonormalize,
  solveDense,
  bandedCholeskySolve,
};
