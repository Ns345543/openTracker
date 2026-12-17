#!/usr/bin/env node
'use strict';

const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { loadCV, Tracker } = require('./tracker');
const { solveFast, triangulateMulti } = require('./sfm');
const video = require('./video');

function emit(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

function parseArgs(argv) {
  const cmd = argv[0];
  const flags = {};
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next != null && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    }
  }
  return { cmd, flags };
}

function saveTracks(prefix, meta, tracks) {
  let totalFloats = 0;
  for (let i = 0; i < tracks.length; i++) totalFloats += tracks[i].pts.length;
  const bin = new Float32Array(totalFloats);
  let offset = 0;
  const entries = tracks.map((tr) => {
    bin.set(tr.pts, offset);
    offset += tr.pts.length;
    return { id: tr.id, start: tr.start, len: tr.len };
  });
  fs.writeFileSync(prefix + '.json', JSON.stringify({ ...meta, tracks: entries }));
  fs.writeFileSync(
    prefix + '.bin',
    Buffer.from(bin.buffer, bin.byteOffset, bin.byteLength)
  );
}

function loadTracks(prefix) {
  const meta = JSON.parse(fs.readFileSync(prefix + '.json', 'utf8'));
  const raw = fs.readFileSync(prefix + '.bin');
  const floats = new Float32Array(
    raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength)
  );
  let offset = 0;
  const tracks = meta.tracks.map((tr) => {
    const pts = floats.subarray(offset, offset + tr.len * 2);
    offset += tr.len * 2;
    return { id: tr.id, start: tr.start, len: tr.len, pts };
  });
  return { ...meta, tracks };
}

function pointInPoly(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const hit =
      yi > py !== yj > py &&
      px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (hit) inside = !inside;
  }
  return inside;
}

/**
 * Filter out tracks overlapping user-drawn ignore masks.
 * Each ignore entry: { poly: [[x,y],...], scope: 'clip'|'frame', frame: number }
 */
function applyIgnore(tracks, ignores) {
  if (!ignores || !ignores.length) return tracks;
  return tracks.filter((tr) => {
    for (let g = 0; g < ignores.length; g++) {
      const ig = ignores[g];
      if (!ig.poly || ig.poly.length < 3) continue;
      if (ig.scope === 'frame' && ig.frame != null) {
        const rel = ig.frame - tr.start;
        if (rel >= 0 && rel < tr.len) {
          if (pointInPoly(tr.pts[rel * 2], tr.pts[rel * 2 + 1], ig.poly)) {
            return false;
          }
        }
      } else {
        for (let k = 0; k < tr.len; k++) {
          if (pointInPoly(tr.pts[k * 2], tr.pts[k * 2 + 1], ig.poly)) {
            return false;
          }
        }
      }
    }
    return true;
  });
}

function windowTracks(tracks, fromFrame, toFrame) {
  const out = [];
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    const s = Math.max(fromFrame, tr.start);
    const e = Math.min(toFrame - 1, tr.start + tr.len - 1);
    const len = e - s + 1;
    if (len < 6) continue;
    out.push({
      id: tr.id,
      start: s - fromFrame,
      len,
      pts: tr.pts.subarray(2 * (s - tr.start), 2 * (e - tr.start + 1)),
    });
  }
  return out;
}

function scoreTrackConsistency(solve, tracks) {
  if (!solve || !solve.ok || !solve.cams) return { score: Infinity, n: 0 };
  const errs = [];
  for (let i = 0; i < tracks.length; i++) {
    const tr = tracks[i];
    if (tr.len < 12) continue;
    const camList = [];
    const uvList = [];
    for (let k = 0; k < tr.len; k++) {
      const cam = solve.cams[tr.start + k];
      if (cam) {
        camList.push(cam);
        uvList.push([tr.pts[2 * k], tr.pts[2 * k + 1]]);
      }
    }
    if (camList.length < 10) continue;
    const tri = triangulateMulti(camList, uvList, solve.f, solve.cx, solve.cy, solve.k1 || 0);
    if (tri && Number.isFinite(tri.rms)) errs.push(tri.rms);
  }
  if (errs.length < 30) return { score: Infinity, n: errs.length };
  errs.sort((a, b) => a - b);
  const p50 = errs[Math.floor(errs.length * 0.5)];
  const p75 = errs[Math.floor(errs.length * 0.75)];
  return { score: p50 + 0.5 * p75, n: errs.length };
}

function solveWorker(tracksPrefix, k1, fov, fromFr, toFr, onStep) {
  return new Promise((resolve, reject) => {
    const args = [
      __filename,
      'solve-k1',
      '--tracks', tracksPrefix,
      '--k1', String(k1),
      '--fov', String(fov || 60),
      '--from', String(fromFr),
      '--to', String(toFr),
    ];

    const child = spawn(process.execPath, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    let pending = '';
    child.stdout.on('data', (d) => {
      const lines = (pending + d).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        let msg;
        try { msg = JSON.parse(line); } catch (_) { continue; }
        if (msg.progress != null) onStep(msg.progress);
        else out = line;
      }
    });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`solve-k1 (${k1}) failed: ${err.trim()}`));
        return;
      }
      try {
        const lines = out.trim().split('\n');
        resolve(JSON.parse(lines[lines.length - 1]));
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function runLensSearch(tracksPrefix, data, fov, _tmpPrefix, onProgress) {
  const totalFrames = data.frames || 0;
  const winLen = Math.min(totalFrames, 110);
  const fromFr = Math.max(0, Math.floor((totalFrames - winLen) / 3));
  const toFr = fromFr + winLen;
  const coarseGrid = [0, 0.15, 0.3, 0.45];

  async function candidates(grid, start, span, label) {
    const fractions = grid.map(() => 0);
    let last = -1;
    const limit = Math.min(grid.length, require('./workflow2').profile().threads);
    const results = new Array(grid.length);
    async function solveOne(k1, i) {
      const update = (p) => {
        fractions[i] = p;
        const value = start + (span * fractions.reduce((a, b) => a + b, 0)) / grid.length;
        if (onProgress && Math.floor(value * 100) > last) {
          last = Math.floor(value * 100);
          onProgress(value, label);
        }
      };
      const result = await solveWorker(tracksPrefix, k1, fov, fromFr, toFr, update).catch(() => null);
      update(1);
      return result;
    }
    let index = 0;
    await Promise.all(Array.from({ length: limit }, async () => {
      while (index < grid.length) {
        const i = index++;
        results[i] = await solveOne(grid[i], i);
      }
    }));
    return results.filter(Boolean);
  }

  const coarseRes = await candidates(coarseGrid, 0, 0.45, 'Testing lens distortion');
  const validCoarse = coarseRes
    .filter((r) => Number.isFinite(r.score))
    .sort((a, b) => a.score - b.score);
  let allRes = coarseRes.slice();
  if (validCoarse.length && validCoarse[0].k1 > 0) {
    const fineGrid = [validCoarse[0].k1 - 0.075, validCoarse[0].k1 + 0.075].filter((v) => v > 0 && v <= 0.8);
    if (fineGrid.length) {
      const fineRes = await candidates(fineGrid, 0.45, 0.2, 'Refining lens distortion');
      allRes = allRes.concat(fineRes);
    }
  }
  const scored = allRes.filter((r) => Number.isFinite(r.score)).sort((a, b) => a.score - b.score);
  const zero = allRes.find((r) => r.k1 === 0);
  let bestK1 = 0;
  if (scored.length) {
    const best = scored[0];
    if (!zero || !Number.isFinite(zero.score) || best.score <= 0.93 * zero.score) {
      bestK1 = best.k1;
    }
  }
  if (onProgress) onProgress(0.65, `Solving full clip (k1=${bestK1.toFixed(3)})`);
  return solveFast(data.tracks, data.width, data.height, {
    frames: data.frames,
    fov,
    k1: bestK1,
    onProgress: (p, msg) => onProgress && onProgress(0.65 + 0.35 * p, msg),
  });
}

async function cmdProbe(flags) {
  if (!flags.input) throw new Error('--input is required');
  const info = video.probeSize(flags.input);
  emit({ ok: true, ...info });
}

async function cmdAnalyze(flags) {
  const input = flags.input;
  const outPath = flags.out;
  if (!input || !outPath) throw new Error('--input and --out are required');

  const start = flags.start ? parseFloat(flags.start) : 0;
  const duration = flags.duration ? parseFloat(flags.duration) : 0;
  const fps = flags.fps ? parseFloat(flags.fps) : 0;
  const width = flags.width ? parseInt(flags.width, 10) : 960;
  const features = flags.features ? parseInt(flags.features, 10) : 900;
  const fov = flags.fov ? parseFloat(flags.fov) : 60;
  const useLens = !!flags.lens;
  const previewsDir = flags.previews || null;

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  emit({ stage: 'probe', pct: 2, msg: 'Inspecting clip metadata' });
  const srcInfo = video.probeSize(input);
  const rawFps = fps > 0 ? fps : srcInfo.fps || 30;
  // On high-fps sources (>= 48 fps) with <= 720p quality target, cap analysis at half rate for speed on low-end CPUs
  const effFps = width <= 720 && rawFps >= 48 ? rawFps * 0.5 : rawFps;
  const effDur = duration > 0 ? duration : Math.max(0, srcInfo.duration - start);
  const estFrames = Math.max(1, Math.round(effDur * effFps));
  const autoFeatures = flags.features
    ? features
    : (width <= 540 ? 520 : width <= 720 ? 720 : 900);

  const cv = await loadCV();
  let tracker = null;
  let actualW = width;
  let actualH = Math.round((width * srcInfo.height) / Math.max(1, srcInfo.width));

  emit({ stage: 'track', pct: 8, frames: estFrames, msg: 'Tracking 2D features' });
  const decInfo = await video.decodeAndPreview(
    input,
    { start, duration, fps: effFps, width, previewsDir, maxSide: 640 },
    (gray, frameIdx, w, h) => {
      if (!tracker) {
        actualW = w;
        actualH = h;
        tracker = new Tracker(cv, w, h, { targetFeatures: autoFeatures });
      }
      tracker.step(gray);
      if (frameIdx % 2 === 0 || frameIdx === estFrames - 1) {
        const frac = Math.min(1, (frameIdx + 1) / estFrames);
        emit({
          stage: 'track',
          pct: Math.round(10 + frac * 45),
          frame: frameIdx + 1,
          frames: estFrames,
          total: estFrames,
          pts: tracker.sample(60),
        });
      }
    }
  );

  emit({stage:'solve',pct:56,msg:'Preparing tracked features'});
  const tracks = tracker ? tracker.finish(true) : [];
  if (tracker) tracker.dispose();

  const tracksPrefix = outPath.replace(/\.json$/i, '') + '.tracks';
  const meta = {
    width: actualW,
    height: actualH,
    srcWidth: decInfo.srcWidth,
    srcHeight: decInfo.srcHeight,
    fps: decInfo.fps,
    frames: decInfo.frames,
    fov,
  };
  saveTracks(tracksPrefix, meta, tracks);

  emit({ stage: 'solve', pct: 60, msg: 'Solving 3D camera trajectory' });
  let solve;
  if (useLens) {
    solve = await runLensSearch(
      tracksPrefix,
      { ...meta, tracks },
      fov,
      outPath + '.lens',
      (p, msg) => emit({ stage: 'lens', pct: Math.round(60 + p * 35), msg })
    );
  } else {
    solve = solveFast(tracks, actualW, actualH, {
      frames: decInfo.frames,
      fov,
      k1: 0,
      onProgress: (p,msg) => {
        emit({ stage: 'solve', msg, pct: Math.round(60 + p * 35) });
      },
    });
  }

  emit({stage:'solve',pct:98,msg:'Saving camera solution'});
  solve.fps = decInfo.fps;
  solve.srcWidth = decInfo.srcWidth;
  solve.srcHeight = decInfo.srcHeight;
  solve.tracksPrefix = tracksPrefix;
  fs.writeFileSync(outPath, JSON.stringify(solve));

  emit({ stage: 'done', pct: 100 });
  emit({
    ok: solve.ok,
    out: outPath,
    tracksPrefix,
    width: actualW,
    height: actualH,
    frames: decInfo.frames,
    points: solve.points ? solve.points.length : 0,
    rms: solve.stats ? solve.stats.rms : 0,
    error: solve.error || null,
  });
}

async function cmdResolve(flags) {
  const tracksPrefix = flags.tracks;
  const ignorePath = flags.ignore;
  const outPath = flags.out;
  if (!tracksPrefix || !outPath) {
    throw new Error('--tracks and --out are required');
  }

  emit({ stage: 'solve', pct: 15, msg: 'Filtering ignored tracks' });
  const data = loadTracks(tracksPrefix);
  const ignores = ignorePath && fs.existsSync(ignorePath)
    ? JSON.parse(fs.readFileSync(ignorePath, 'utf8'))
    : [];
  const filtered = applyIgnore(data.tracks, ignores);
  const fov = flags.fov ? parseFloat(flags.fov) : data.fov || 60;
  const k1 = flags.k1 != null ? parseFloat(flags.k1) : 0;

  const solve = solveFast(filtered, data.width, data.height, {
    frames: data.frames,
    fov,
    k1,
    onProgress: (p,msg) => emit({ stage: 'solve', msg, pct: Math.round(20 + p * 75) }),
  });
  if (!solve.ok) throw Error(solve.error || 'Could not re-solve camera');
  solve.fps = data.fps;
  solve.srcWidth = data.srcWidth;
  solve.srcHeight = data.srcHeight;
  solve.tracksPrefix = tracksPrefix;
  fs.writeFileSync(outPath, JSON.stringify(solve));

  emit({ stage: 'done', pct: 100 });
  emit({
    ok: solve.ok,
    out: outPath,
    points: solve.points ? solve.points.length : 0,
    rms: solve.stats ? solve.stats.rms : 0,
    error: solve.error || null,
  });
}

async function cmdSolveK1(flags) {
  const tracksPrefix = flags.tracks;
  const k1 = parseFloat(flags.k1 || '0');
  const fov = parseFloat(flags.fov || '60');
  const data = loadTracks(tracksPrefix);
  const fromFr = flags.from != null ? parseInt(flags.from, 10) : 0;
  const toFr = flags.to != null ? parseInt(flags.to, 10) : data.frames;
  const winLen = Math.max(1, toFr - fromFr);
  const winTracks = (fromFr > 0 || toFr < data.frames)
    ? windowTracks(data.tracks, fromFr, toFr)
    : data.tracks;
  const solve = solveFast(winTracks, data.width, data.height, {
    frames: winLen,
    fov,
    k1,
    maxKeyframes: 40,
    onProgress: (progress) => emit({ progress }),
  });
  let score = Infinity;
  let n = 0;
  if (solve.ok && (solve.stats ? solve.stats.registered : 0) >= 0.8 * winLen) {
    const c = scoreTrackConsistency(solve, winTracks);
    score = c.score;
    n = c.n;
  }
  if (flags.out) {
    fs.writeFileSync(flags.out, JSON.stringify(solve));
  }
  emit({
    ok: !!solve.ok,
    k1,
    score,
    n,
    consistency: solve.stats ? solve.stats.consistency : 0,
    outPath: flags.out || null,
  });
}

/**
 * Measure depth z at a clicked spot using local 3x3 Lucas-Kanade flow over neighboring frames
 * (or fallback to nearby solved 3D points when raw media is unavailable).
 */
async function cmdDepth(flags) {
  const solvePath = flags.solve;
  const frameIdx = parseInt(flags.frame || '0', 10);
  const cxPt = parseFloat(flags.x || '0');
  const cyPt = parseFloat(flags.y || '0');
  const winHalf = parseInt(flags.span || '45', 10);
  const input = flags.input;
  if (!solvePath) throw new Error('--solve is required');

  const solve = JSON.parse(fs.readFileSync(solvePath, 'utf8'));
  const cam0 = solve.cams && solve.cams[frameIdx];
  if (!cam0) {
    emit({ ok: false, error: 'Invalid frame index' });
    return;
  }

  // Try local LK optical flow around clicked (x, y) across +/- 45 frames if source video is available
  if (input && fs.existsSync(input)) {
    try {
      const fps = solve.fps || 30;
      const startFr = Math.max(0, frameIdx - winHalf);
      const endFr = Math.min(solve.frames - 1, frameIdx + winHalf);
      const numFr = endFr - startFr + 1;
      if (numFr >= 3) {
        const grayFrames = [];
        await video.decodeGray(
          input,
          {
            start: startFr / fps,
            duration: (numFr + 1.5) / fps,
            fps,
            width: solve.width,
          },
          (gray) => {
            if (grayFrames.length < numFr) grayFrames.push(gray);
          }
        );

        const refLocal = frameIdx - startFr;
        if (grayFrames[refLocal]) {
          const cv = await loadCV();
          const W = solve.width, H = solve.height;
          const seedPts = [];
          const step = Math.max(5, Math.round(W * 0.006));
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const px = Math.max(6, Math.min(W - 7, cxPt + dx * step));
              const py = Math.max(6, Math.min(H - 7, cyPt + dy * step));
              seedPts.push([px, py]);
            }
          }

          const tracksBySeed = seedPts.map(([px, py]) => [{ fr: frameIdx, uv: [px, py] }]);
          const win = new cv.Size(21, 21);
          const criteria = new cv.TermCriteria(
            (cv.TermCriteria_COUNT || 1) + (cv.TermCriteria_EPS || 2),
            30,
            0.01
          );
          const initFlag = cv.OPTFLOW_USE_INITIAL_FLOW || 4;

          function traceDirection(dir) {
            let prevG = new cv.Mat(H, W, cv.CV_8UC1);
            prevG.data.set(grayFrames[refLocal]);
            const curPts = seedPts.map((p) => p.slice());
            const curVel = seedPts.map(() => [0, 0]);

            for (let l = refLocal + dir; l >= 0 && l < grayFrames.length; l += dir) {
              const activeIdx = [];
              for (let i = 0; i < curPts.length; i++) {
                if (curPts[i]) activeIdx.push(i);
              }
              if (!activeIdx.length) break;

              const curG = new cv.Mat(H, W, cv.CV_8UC1);
              curG.data.set(grayFrames[l]);
              const N = activeIdx.length;
              const flat0 = new Float32Array(N * 2);
              const flat1 = new Float32Array(N * 2);
              for (let k = 0; k < N; k++) {
                const idx = activeIdx[k];
                flat0[k * 2] = curPts[idx][0];
                flat0[k * 2 + 1] = curPts[idx][1];
                flat1[k * 2] = curPts[idx][0] + curVel[idx][0];
                flat1[k * 2 + 1] = curPts[idx][1] + curVel[idx][1];
              }
              const p0 = cv.matFromArray(N, 1, cv.CV_32FC2, flat0);
              const p1 = cv.matFromArray(N, 1, cv.CV_32FC2, flat1);
              const back = cv.matFromArray(N, 1, cv.CV_32FC2, flat0);
              const st1 = new cv.Mat();
              const st2 = new cv.Mat();
              const e1 = new cv.Mat();
              const e2 = new cv.Mat();
              cv.calcOpticalFlowPyrLK(prevG, curG, p0, p1, st1, e1, win, 5, criteria, initFlag, 0.0001);
              cv.calcOpticalFlowPyrLK(curG, prevG, p1, back, st2, e2, win, 5, criteria, initFlag, 0.0001);

              for (let k = 0; k < N; k++) {
                const idx = activeIdx[k];
                const ox = curPts[idx][0], oy = curPts[idx][1];
                const nx = p1.data32F[k * 2], ny = p1.data32F[k * 2 + 1];
                const bx = back.data32F[k * 2], by = back.data32F[k * 2 + 1];
                if (
                  st1.data[k] === 1 &&
                  st2.data[k] === 1 &&
                  Math.hypot(bx - ox, by - oy) < 0.8 &&
                  nx > 2 && ny > 2 && nx < W - 3 && ny < H - 3
                ) {
                  curVel[idx] = [nx - ox, ny - oy];
                  curPts[idx] = [nx, ny];
                  tracksBySeed[idx].push({ fr: startFr + l, uv: [nx, ny] });
                } else {
                  curPts[idx] = null;
                }
              }
              p0.delete(); p1.delete(); back.delete();
              st1.delete(); st2.delete(); e1.delete(); e2.delete();
              prevG.delete();
              prevG = curG;
            }
            prevG.delete();
          }

          traceDirection(1);
          traceDirection(-1);

          const zSamples = [];
          for (let i = 0; i < tracksBySeed.length; i++) {
            const obs = tracksBySeed[i];
            if (obs.length < 8) continue;
            const camList = [];
            const uvList = [];
            for (const o of obs) {
              if (solve.cams[o.fr]) {
                camList.push(solve.cams[o.fr]);
                uvList.push(o.uv);
              }
            }
            if (camList.length < 8) continue;
            const tri = triangulateMulti(camList, uvList, solve.f, solve.cx, solve.cy, solve.k1 || 0);
            if (tri && tri.rms <= 8.0) {
              const pz =
                cam0.R[6] * tri.X[0] + cam0.R[7] * tri.X[1] + cam0.R[8] * tri.X[2] + cam0.t[2];
              if (pz > 0.2 && pz < 500) zSamples.push(pz);
            }
          }
          if (zSamples.length >= 3) {
            zSamples.sort((a, b) => a - b);
            const med = zSamples[zSamples.length >> 1];
            const spread = (zSamples[zSamples.length - 1] - zSamples[0]) / Math.max(1e-6, med);
            emit({ ok: true, z: med, n: zSamples.length, spread });
            return;
          }
        }
      }
    } catch (_) {
      // Fall through to nearest solved point cloud depth
    }
  }

  // Fallback: inverse-distance weighted depth from nearest solved 3D landmarks
  const scored = [];
  for (let i = 0; i < (solve.points || []).length; i++) {
    const pt = solve.points[i].p;
    const px = cam0.R[0] * pt[0] + cam0.R[1] * pt[1] + cam0.R[2] * pt[2] + cam0.t[0];
    const py = cam0.R[3] * pt[0] + cam0.R[4] * pt[1] + cam0.R[5] * pt[2] + cam0.t[1];
    const pz = cam0.R[6] * pt[0] + cam0.R[7] * pt[1] + cam0.R[8] * pt[2] + cam0.t[2];
    if (pz <= 0.2) continue;
    const u = solve.cx + solve.f * (px / pz);
    const v = solve.cy + solve.f * (py / pz);
    scored.push({ d2: (u - cxPt) ** 2 + (v - cyPt) ** 2, z: pz });
  }
  if (!scored.length) {
    emit({ ok: true, z: 10, n: 0 });
    return;
  }
  scored.sort((a, b) => a.d2 - b.d2);
  const kNear = scored.slice(0, Math.min(8, scored.length));
  const zs = kNear.map((s) => s.z).sort((a, b) => a - b);
  emit({ ok: true, z: zs[zs.length >> 1], n: zs.length });
}

async function cmdThumb(flags) {
  const input = flags.input;
  const out = flags.out;
  if (!input || !out) throw new Error('--input and --out are required');
  const start = flags.start ? parseFloat(flags.start) : 0;
  await video.extractThumb(input, start, out);
  emit({ ok: true, out });
}

async function main() {
  const { cmd, flags } = parseArgs(process.argv.slice(2));
  if(['analyze','resolve','solve-k1'].includes(cmd)){
    try{require('os').setPriority(0,require('./workflow2').profile().priority);}catch(_){}
  }
  if (cmd === 'probe') return cmdProbe(flags);
  if (cmd === 'thumb') return cmdThumb(flags);
  if (cmd === 'analyze') return cmdAnalyze(flags);
  if (cmd === 'resolve') return cmdResolve(flags);
  if (cmd === 'depth') return cmdDepth(flags);
  if (cmd === 'solve-k1') return cmdSolveK1(flags);
  throw new Error(`Unknown command: ${cmd || '(none)'}`);
}

main().catch((err) => {
  emit({ ok: false, error: err && err.message ? err.message : String(err) });
  process.exit(1);
});
