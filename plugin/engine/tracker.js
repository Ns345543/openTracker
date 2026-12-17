'use strict';

const path = require('path');

let cachedCV = null;

async function loadCV() {
  if (cachedCV) return cachedCV;
  const modPath = path.join(__dirname, 'node_modules', '@techstark', 'opencv-js');
  const cvMod = require(modPath);
  let cv = cvMod;
  if (cvMod && typeof cvMod.then === 'function') {
    cv = await cvMod;
  } else if (cvMod && cvMod.ready && typeof cvMod.ready.then === 'function') {
    cv = await cvMod.ready;
  } else if (cvMod && !cvMod.Mat && typeof cvMod.onRuntimeInitialized !== 'undefined') {
    cv = await new Promise((resolve) => {
      cvMod.onRuntimeInitialized = () => resolve(cvMod);
    });
  }
  cachedCV = cv;
  return cv;
}

function medianVal(arr) {
  if (!arr.length) return 0;
  const s = arr.slice().sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length & 1 ? s[m] : 0.5 * (s[m - 1] + s[m]);
}

/**
 * Bidirectional Lucas-Kanade optical flow + GFTT feature replenishment.
 */
class Tracker {
  constructor(cv, width, height, opts = {}) {
    this.cv = cv;
    this.width = width;
    this.height = height;
    this.targetFeatures = opts.targetFeatures || opts.features || 900;
    this.quality = opts.quality != null ? opts.quality : 0.006;
    this.minDist = opts.minDist != null ? opts.minDist : Math.max(8, Math.round(width / 90));
    this.border = opts.border != null ? opts.border : 6;
    this.winSize = opts.winSize || 21;
    this.pyrLevels = opts.pyrLevels != null ? opts.pyrLevels : 5;
    this.fbThresh = opts.fbThresh != null ? opts.fbThresh : 0.8;
    this.blockSize = opts.blockSize || 3;

    this.frameIdx = 0;
    this.nextId = 1;
    this.active = []; // [{ id, start, pts: [x,y,...], vx, vy }]
    this.finished = [];
    this.gVel = [0, 0];

    this.prevGray = null;
    this._st1 = new cv.Mat();
    this._err1 = new cv.Mat();
    this._st2 = new cv.Mat();
    this._err2 = new cv.Mat();
    this.mask = new cv.Mat(height, width, cv.CV_8UC1);
    this.win = new cv.Size(this.winSize, this.winSize);
    this.criteria = new cv.TermCriteria(
      (cv.TermCriteria_COUNT || 1) + (cv.TermCriteria_EPS || 2),
      30,
      0.01
    );
    this.detector = new cv.GFTTDetector(
      this.targetFeatures,
      this.quality,
      this.minDist,
      this.blockSize,
      false,
      0.04
    );
  }

  _inBounds(x, y) {
    return (
      Number.isFinite(x) &&
      Number.isFinite(y) &&
      x >= this.border &&
      y >= this.border &&
      x <= this.width - 1 - this.border &&
      y <= this.height - 1 - this.border
    );
  }

  _detectAndReplenish(curGray) {
    const cv = this.cv;
    const needed = this.targetFeatures - this.active.length;
    if (needed <= 0) return;

    // Mask border strips and active features out with minDist exclusion circles
    this.mask.setTo(new cv.Scalar(255));
    const black = new cv.Scalar(0);
    cv.rectangle(this.mask, new cv.Point(0, 0), new cv.Point(this.width - 1, this.border), black, -1);
    cv.rectangle(this.mask, new cv.Point(0, this.height - 1 - this.border), new cv.Point(this.width - 1, this.height - 1), black, -1);
    cv.rectangle(this.mask, new cv.Point(0, 0), new cv.Point(this.border, this.height - 1), black, -1);
    cv.rectangle(this.mask, new cv.Point(this.width - 1 - this.border, 0), new cv.Point(this.width - 1, this.height - 1), black, -1);
    for (let i = 0; i < this.active.length; i++) {
      const pts = this.active[i].pts;
      const x = pts[pts.length - 2];
      const y = pts[pts.length - 1];
      cv.circle(this.mask, new cv.Point(Math.round(x), Math.round(y)), this.minDist, black, -1);
    }

    const kp = new cv.KeyPointVector();
    this.detector.setMaxFeatures(Math.min(this.targetFeatures, Math.max(needed * 2, 64)));
    this.detector.detect(curGray, kp, this.mask);

    const kCount = kp.size();
    const candidates = [];
    for (let i = 0; i < kCount; i++) {
      const item = kp.get(i);
      const x = item.pt.x;
      const y = item.pt.y;
      if (this._inBounds(x, y)) {
        candidates.push({ x, y, resp: item.response || 0 });
      }
    }
    kp.delete();

    candidates.sort((a, b) => b.resp - a.resp);
    // Bucket into a 6x4 spatial grid and pick round-robin so features cover background + floor + walls evenly
    const gCols = 6, gRows = 4;
    const buckets = Array.from({ length: gCols * gRows }, () => []);
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const gx = Math.min(gCols - 1, Math.floor((c.x / this.width) * gCols));
      const gy = Math.min(gRows - 1, Math.floor((c.y / this.height) * gRows));
      buckets[gy * gCols + gx].push(c);
    }

    const ordered = [];
    let picked = true;
    for (let ring = 0; picked && ordered.length < needed * 3; ring++) {
      picked = false;
      for (let b = 0; b < buckets.length; b++) {
        if (ring < buckets[b].length) {
          ordered.push(buckets[b][ring]);
          picked = true;
        }
      }
    }

    const minDistSq = this.minDist * this.minDist;
    for (let i = 0; i < ordered.length && this.active.length < this.targetFeatures; i++) {
      const c = ordered[i];
      let tooClose = false;
      for (let j = 0; j < this.active.length; j++) {
        const pts = this.active[j].pts;
        const dx = pts[pts.length - 2] - c.x;
        const dy = pts[pts.length - 1] - c.y;
        if (dx * dx + dy * dy < minDistSq) {
          tooClose = true;
          break;
        }
      }
      if (!tooClose) {
        this.active.push({
          id: this.nextId++,
          start: this.frameIdx,
          pts: [c.x, c.y],
          vx: this.gVel[0],
          vy: this.gVel[1],
        });
      }
    }
  }

  step(grayUint8) {
    const cv = this.cv;
    const curGray = new cv.Mat(this.height, this.width, cv.CV_8UC1);
    curGray.data.set(grayUint8);

    if (this.prevGray && this.active.length > 0) {
      const N = this.active.length;
      const prevArr = new Float32Array(N * 2);
      const initArr = new Float32Array(N * 2);
      for (let i = 0; i < N; i++) {
        const tr = this.active[i];
        const px = tr.pts[tr.pts.length - 2];
        const py = tr.pts[tr.pts.length - 1];
        prevArr[i * 2] = px;
        prevArr[i * 2 + 1] = py;
        initArr[i * 2] = px + (Number.isFinite(tr.vx) ? tr.vx : this.gVel[0]);
        initArr[i * 2 + 1] = py + (Number.isFinite(tr.vy) ? tr.vy : this.gVel[1]);
      }

      const prevMat = cv.matFromArray(N, 1, cv.CV_32FC2, prevArr);
      const nextMat = cv.matFromArray(N, 1, cv.CV_32FC2, initArr);
      const backMat = cv.matFromArray(N, 1, cv.CV_32FC2, prevArr);

      cv.calcOpticalFlowPyrLK(
        this.prevGray,
        curGray,
        prevMat,
        nextMat,
        this._st1,
        this._err1,
        this.win,
        this.pyrLevels,
        this.criteria,
        cv.OPTFLOW_USE_INITIAL_FLOW || 4,
        0.0001
      );
      cv.calcOpticalFlowPyrLK(
        curGray,
        this.prevGray,
        nextMat,
        backMat,
        this._st2,
        this._err2,
        this.win,
        this.pyrLevels,
        this.criteria,
        cv.OPTFLOW_USE_INITIAL_FLOW || 4,
        0.0001
      );

      const nData = nextMat.data32F;
      const bData = backMat.data32F;
      const s1Data = this._st1.data;
      const s2Data = this._st2.data;

      const cands = [];
      const vxList = [];
      const vyList = [];

      for (let i = 0; i < N; i++) {
        const tr = this.active[i];
        const ox = prevArr[i * 2];
        const oy = prevArr[i * 2 + 1];
        const nx = nData[i * 2];
        const ny = nData[i * 2 + 1];
        const bx = bData[i * 2];
        const by = bData[i * 2 + 1];

        const fbErr = Math.hypot(bx - ox, by - oy);
        const ok =
          s1Data[i] === 1 &&
          s2Data[i] === 1 &&
          fbErr < this.fbThresh &&
          this._inBounds(nx, ny);

        if (ok) {
          const vx = nx - ox;
          const vy = ny - oy;
          vxList.push(vx);
          vyList.push(vy);
          cands.push({ tr, nx, ny, vx, vy });
        } else {
          this.finished.push(tr);
        }
      }

      const medVx = vxList.length >= 4 ? medianVal(vxList) : this.gVel[0];
      const medVy = vyList.length >= 4 ? medianVal(vyList) : this.gVel[1];
      if (vxList.length >= 4) {
        this.gVel = [medVx, medVy];
      }

      // Prune wild velocity jump spikes inconsistent with camera motion
      const maxJump = Math.max(24, this.width * 0.08);
      const survivors = [];
      for (let i = 0; i < cands.length; i++) {
        const c = cands[i];
        if (vxList.length >= 8 && Math.hypot(c.vx - medVx, c.vy - medVy) > maxJump) {
          this.finished.push(c.tr);
          continue;
        }
        c.tr.pts.push(c.nx, c.ny);
        c.tr.vx = c.vx;
        c.tr.vy = c.vy;
        survivors.push(c.tr);
      }
      this.active = survivors;

      prevMat.delete();
      nextMat.delete();
      backMat.delete();
    }

    const deficit = 1 - this.active.length / this.targetFeatures;
    if (this.frameIdx === 0 || deficit > 0.25 || (this.frameIdx % 6 === 0 && deficit > 0.1)) {
      this._detectAndReplenish(curGray);
    }

    if (this.prevGray) this.prevGray.delete();
    this.prevGray = curGray;
    this.frameIdx++;
    return this.active.length;
  }

  /**
   * Return up to `maxPts` evenly distributed normalized [x, y] feature coords on the current frame.
   */
  sample(maxPts = 60) {
    const n = this.active.length;
    if (!n) return [];
    const stride = Math.max(1, Math.floor(n / maxPts));
    const out = [];
    for (let i = 0; i < n && out.length < maxPts; i += stride) {
      const pts = this.active[i].pts;
      if (pts.length >= 2) {
        out.push([
          +(pts[pts.length - 2] / this.width).toFixed(4),
          +(pts[pts.length - 1] / this.height).toFixed(4),
        ]);
      }
    }
    return out;
  }

  finish(keepShort = true) {
    const minLen = keepShort ? 4 : 5;
    const all = this.finished.concat(this.active);
    const out = [];
    for (let i = 0; i < all.length; i++) {
      const tr = all[i];
      const len = tr.pts.length >> 1;
      if (len >= minLen) {
        out.push({
          id: tr.id,
          start: tr.start,
          len,
          pts: new Float32Array(tr.pts),
        });
      }
    }
    return out;
  }

  dispose() {
    if (this.prevGray) { this.prevGray.delete(); this.prevGray = null; }
    if (this._st1) { this._st1.delete(); this._st1 = null; }
    if (this._err1) { this._err1.delete(); this._err1 = null; }
    if (this._st2) { this._st2.delete(); this._st2 = null; }
    if (this._err2) { this._err2.delete(); this._err2 = null; }
    if (this.mask) { this.mask.delete(); this.mask = null; }
    if (this.detector) { this.detector.delete(); this.detector = null; }
  }
}

module.exports = {
  loadCV,
  Tracker,
};
