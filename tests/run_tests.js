'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawnSync } = require('child_process');

const linalg = require('../plugin/engine/linalg');
const { bundleAdjust, projectPoint } = require('../plugin/engine/ba');
const { solveFast } = require('../plugin/engine/sfm');
const attach = require('../plugin/engine/attach');
const logic = require('../plugin/js/logic');
const video = require('../plugin/engine/video');

let passed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`PASS: ${name}`);
    passed++;
  } catch (err) {
    console.error(`FAIL: ${name}`);
    console.error(err);
    process.exitCode = 1;
  }
}

function approx(a, b, eps = 1e-6, msg = '') {
  assert(Math.abs(a - b) <= eps, `${msg} expected ${b}, got ${a} (diff ${Math.abs(a - b)})`);
}

test('linalg: expSO3/logSO3 round-trip across angles including near-pi', () => {
  const vectors = [
    [0, 0, 0],
    [1e-8, -2e-8, 1.5e-8],
    [0.3, -0.5, 0.7],
    [Math.PI - 1e-5, 0, 0],
    [0, (Math.PI - 1e-5) / Math.SQRT2, (Math.PI - 1e-5) / Math.SQRT2],
  ];
  for (const w of vectors) {
    const R = linalg.expSO3(w);
    approx(linalg.det3(R), 1, 1e-5, 'det3(R)');
    const w2 = linalg.logSO3(R);
    const R2 = linalg.expSO3(w2);
    for (let i = 0; i < 9; i++) approx(R[i], R2[i], 1e-4, `R[${i}]`);
  }
});

test('linalg: svd3 reconstructs full-rank and rank-2 matrices', () => {
  const A = [3, 1, -2, 0, 4, 1, -1, 2, 5];
  const { U, S, V } = linalg.svd3(A);
  const diag = [S[0], 0, 0, 0, S[1], 0, 0, 0, S[2]];
  const rec = linalg.mat3MulT(linalg.mat3Mul(U, diag), V);
  for (let i = 0; i < 9; i++) approx(rec[i], A[i], 1e-6, `svd[${i}]`);

  // Rank-2 essential-like matrix
  const E = [0, -1, 0.2, 1, 0, -0.5, -0.2, 0.5, 0];
  const sE = linalg.svd3(E);
  approx(sE.S[2], 0, 1e-6, 'rank-2 smallest singular value');
});

test('linalg: solveDense and bandedCholeskySolve agree on SPD systems', () => {
  const n = 12;
  const A = new Float64Array(n * n);
  const b = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    A[i * n + i] = 4;
    b[i] = i + 1;
    if (i + 1 < n) {
      A[i * n + i + 1] = A[(i + 1) * n + i] = -0.5;
    }
    if (i + 2 < n) {
      A[i * n + i + 2] = A[(i + 2) * n + i] = 0.2;
    }
  }
  const xDense = linalg.solveDense(A, b, n);
  const xBand = linalg.bandedCholeskySolve(A, b, n, 3, n);
  for (let i = 0; i < n; i++) approx(xBand[i], xDense[i], 1e-9, `x[${i}]`);
});

test('Camera quality: track weighting, thresholds, missing data and rotation-only fallback', () => {
  const measure = (err) => logic.solveQuality({ok:true,points:[{err,nObs:3}]});
  const mixed = logic.solveQuality({ok:true,points:[{err:1,nObs:2},{err:3,nObs:6}]});
  assert(Math.abs(mixed.error - Math.sqrt(7)) < 1e-10);
  assert.strictEqual(mixed.count,2);
  assert(mixed.tip);
  assert.deepStrictEqual([.49,.5,1,2,2.01].map(e=>measure(e).grade),['Excellent','Good','Fair','Fair','Poor']);
  assert.strictEqual(measure(null).error,null);
  assert.strictEqual(logic.solveQuality({ok:true,nodal:true,points:[{err:0,nObs:5}]}).error,null);
  const external = logic.solveQuality({ok:true,solver:'colmap',points:[{}],stats:{rms:.73}});
  assert.strictEqual(external.metric,'Mean');
  assert.strictEqual(external.error,.73);
});

test('sfm + ba: synthetic 3D scene recovery and bundle adjustment', () => {
  const W = 960, H = 540, f = 800, cx = W / 2, cy = H / 2;
  const nFrames = 18;

  // Deterministic 3D landmarks on a wall (z~12) and floor (y~3)
  const worldPts = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 6; c++) {
      worldPts.push([-3 + c * 1.2, -2 + r * 0.9, 10 + ((r + c) % 3) * 0.6]);
    }
  }
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 5; c++) {
      worldPts.push([-2.4 + c * 1.2, 2.8, 7.5 + r * 1.3]);
    }
  }

  const trueCams = [];
  for (let fr = 0; fr < nFrames; fr++) {
    const tNorm = fr / (nFrames - 1);
    const R = linalg.expSO3([0.02 * Math.sin(tNorm * Math.PI), 0.14 * tNorm, 0.01 * tNorm]);
    const C = [1.8 * tNorm, -0.3 * Math.sin(tNorm * Math.PI), 1.0 * tNorm];
    const t = linalg.scale3(linalg.mat3Vec(R, C), -1);
    trueCams.push({ R, t });
  }

  const tracks = worldPts.map((X, idx) => {
    const pts = new Float32Array(nFrames * 2);
    for (let fr = 0; fr < nFrames; fr++) {
      const pr = projectPoint(trueCams[fr], X, f, cx, cy, 0);
      pts[fr * 2] = pr.u;
      pts[fr * 2 + 1] = pr.v;
    }
    return { id: idx + 1, start: 0, len: nFrames, pts };
  });

  const solve = solveFast(tracks, W, H, { frames: nFrames, fov: 60 });
  assert.strictEqual(solve.ok, true, 'solveFast should succeed');
  assert(!solve.nodal, 'synthetic translation clip should not fall back to nodal');
  assert(solve.points.length >= 35, `expected >=35 points, got ${solve.points.length}`);
  // Independently project the final scene against the original measured positions.
  let sumSq = 0, samples = 0;
  for (const point of solve.points) {
    const track = tracks.find(t=>t.id===point.id);
    for (let frame=0; frame<nFrames; frame++) {
      const pr = projectPoint(solve.cams[frame],point.p,solve.f,solve.cx,solve.cy,solve.k1);
      if (!pr) continue;
      sumSq += (pr.u-track.pts[2*frame])**2 + (pr.v-track.pts[2*frame+1])**2;
      samples++;
    }
  }
  assert(Math.abs(logic.solveQuality(solve).error-Math.sqrt(sumSq/samples))<1e-8);
  assert(solve.stats.rms < 0.75, `expected RMS < 0.75 px, got ${solve.stats.rms}`);
  assert(
    solve.points.every((pt) => pt.a === 0 && pt.b === nFrames - 1),
    'every solved point must carry [a..b] track frame span'
  );
});

test('attach + logic: floor plane fitting, horizon 2-stage Corner Pin, text 5x clamp, shadow keys', () => {
  const W = 960, H = 540, f = 800, cx = W / 2, cy = H / 2;
  const nFrames = 10;
  const cams = [];
  for (let fr = 0; fr < nFrames; fr++) {
    const R = linalg.expSO3([0.12, 0.04 * fr, 0]);
    const t = [-0.25 * fr, -0.2, 0.2 * fr];
    cams.push({ R, t });
  }

  // Horizontal floor plane at y = 2.0 (cam looking slightly down -> normal ~ [0, -1, 0])
  const floorPts = [];
  for (let i = 0; i < 20; i++) {
    const x = -2 + (i % 5) * 1.0;
    const z = 8 + Math.floor(i / 5) * 1.0;
    floorPts.push({ id: i + 1, p: [x, 2.0, z] });
  }
  const solve = { ok: true, width: W, height: H, frames: nFrames, f, cx, cy, k1: 0, fps: 30, cams, points: floorPts };
  const clickPr = attach.projectCam(cams[0], [0, 2.0, 9.5], f, cx, cy, 0);
  const tgt = attach.pickTarget(solve, clickPr.u, clickPr.v, 0);
  assert.strictEqual(tgt.kind, 'plane', 'floor patch should fit a 3D plane');
  assert.strictEqual(tgt.stand, true, 'horizontal floor should flag stand=true');
  assert(Array.isArray(tgt.ptsUsed) && tgt.ptsUsed.length > 0, 'target should expose ptsUsed support dots');
  const tgtOne = attach.pickTarget(solve, clickPr.u, clickPr.v, 0, { ptUse: 'one' });
  assert.strictEqual(tgtOne.kind, 'point', 'ptUse=one should return a single-point depth target');
  const maxSz = attach.computeSizeMax(tgt, solve);
  assert(maxSz >= 15 && maxSz <= 180, `computeSizeMax in valid range, got ${maxSz}`);

  const tr = attach.buildTrack(tgt, solve, { size: 30, smooth: 2, aspect: 9 / 16 });
  assert.strictEqual(tr.frames.length, nFrames);

  const pBox = logic.makePlaneKeysBox(tr, solve, { seqW: 1920, seqH: 1080 });
  assert.strictEqual(pBox.keys.length, nFrames);

  // Timeline overlap schedule: bg starts at 12.0s, layer starts at 12.0s with inPoint=1.5s -> t starts at 1.5s
  const pOverlap = logic.makePlaneKeysBox(tr, solve, {
    seqW: 1920, seqH: 1080, bgStart: 12.0, ovStart: 12.0, ovEnd: 12.3, ovIn: 1.5, seqFps: 30, analysisFps: 30, timeBase: 'source',
  });
  approx(pOverlap.keys[0].t, 1.5, 1e-6, 'overlay clip keyframe time should map to layer.inSec');

  // Close zoom sequence triggers text 5x cap
  const zoomTrack = {
    refFrame: 0,
    frames: [
      { frame: 0, valid: true, cx: 480, cy: 270, scale: 100, rot: 0, corners: [[400,220,10],[560,220,10],[560,320,10],[400,320,10]] },
      { frame: 1, valid: true, cx: 480, cy: 270, scale: 800, rot: 12, corners: [[200,100,1],[760,100,1],[760,440,1],[200,440,1]] },
    ],
  };
  const tKeys = logic.makeTextKeys(zoomTrack, solve, { seqW: 1920, seqH: 1080 });
  assert.strictEqual(tKeys.clamped, true, 'text growth above 5x must clamp');

  const sKeys = logic.makeShadowKeys(tr, solve, { seqW: 1920, seqH: 1080 }, pBox.keys, { ground: true });
  assert.strictEqual(sKeys.length, nFrames);
  assert(sKeys[0].dist > 0 && Number.isFinite(sKeys[0].dir));
});

test('host.jsx: ES3 syntax & JSON helper execute cleanly inside isolated VM', () => {
  const jsxCode = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'host', 'host.jsx'), 'utf8');
  const sandbox = { app: { version: '24.0.0', project: null } };
  vm.runInNewContext(jsxCode, sandbox);
  const ping = JSON.parse(sandbox.OT_ping());
  assert.strictEqual(ping.ok, true);
  assert.strictEqual(ping.host, 'PPRO');
  const sel = JSON.parse(sandbox.OT_getSelection());
  assert.strictEqual(sel.none, true);

  // Linked audio+video selection where sel[0] is audio and sel[1] is video
  const vidClip = {
    nodeId: 'vid-1',
    name: 'SceneA.mp4',
    start: { seconds: 1.0 },
    end: { seconds: 5.0 },
    inPoint: { seconds: 0 },
    isSelected: () => false,
    projectItem: { getMediaPath: () => 'C:\\media\\SceneA.mp4' },
  };
  const audItem = { nodeId: 'aud-1', name: 'SceneA.mp4', start: { seconds: 1.0 } };
  const seqObj = {
    timebase: String(254016000000 / 30),
    frameSizeHorizontal: 1920,
    frameSizeVertical: 1080,
    getSelection: () => [audItem, { nodeId: 'vid-1', name: 'SceneA.mp4', start: { seconds: 1.0 } }],
    getPlayerPosition: () => ({ seconds: 2.5 }),
    videoTracks: { numTracks: 1, 0: { clips: { numItems: 1, 0: vidClip } } },
  };
  sandbox.app.project = { activeSequence: seqObj };
  const selLinked = JSON.parse(sandbox.OT_getSelection(false));
  assert.strictEqual(selLinked.none, false, 'linked sel[1] video should be detected');
  assert.strictEqual(selLinked.name, 'SceneA.mp4');

  // Load Clip must prefer the newly selected item over the prior source.
  const clips=seqObj.videoTracks[0].clips;
  clips.numItems=2;
  clips[1]={...vidClip,nodeId:'vid-2',isSelected:()=>true};
  vidClip.isSelected=()=>true;
  assert.equal(JSON.parse(sandbox.OT_getSelection(true,selLinked.identity2D)).clip,1);
  assert.equal(JSON.parse(sandbox.OT_getSelection(true)).clip,0);
  clips.numItems=1;
  assert.equal(JSON.parse(sandbox.OT_getSelection(true,selLinked.identity2D)).clip,0);
  vidClip.isSelected=()=>false;

  // Playhead fallback only when allowPlayhead=true
  seqObj.getSelection = () => [];
  assert.strictEqual(JSON.parse(sandbox.OT_getSelection(false)).none, true);
  const selPh = JSON.parse(sandbox.OT_getSelection(true));
  assert.strictEqual(selPh.none, false, 'playhead fallback should detect clip under CTI');
  assert.strictEqual(selPh.fromPlayhead, true);
});

test('host.jsx: OT_tetherState, OT_neutralize, and repeated OT_applyPlane overwrite normalized Corner Pin cleanly', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-host-'));
  try {
    const jsxCode = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'host', 'host.jsx'), 'utf8');
    function makeParam(name, initVal) {
      let tv = false;
      let val = initVal;
      const keys = new Map();
      return {
        displayName: name,
        isTimeVarying: () => tv,
        setTimeVarying: (b) => { tv = !!b; if (!tv) keys.clear(); },
        getValue: () => (tv && keys.size ? Array.from(keys.values())[0] : val),
        setValue: (v) => { val = v; },
        addKey: (t) => { const s = typeof t === 'number' ? t : t.seconds; if (!keys.has(s)) keys.set(s, val); },
        setValueAtKey: (t, v) => { keys.set(typeof t === 'number' ? t : t.seconds, v); },
        getKeys: () => Array.from(keys.keys()).map((t) => ({ seconds: t })),
        getValueAtKey: (t) => keys.get(t),
        removeKey: (k) => { keys.delete(typeof k === 'number' ? k : k.seconds); },
      };
    }

    const pUL = makeParam('Upper Left', [0, 0]);
    const pUR = makeParam('Upper Right', [1, 0]);
    const pLR = makeParam('Lower Right', [1, 1]);
    const pLL = makeParam('Lower Left', [0, 1]);
    const cpComp = { displayName: 'Corner Pin', properties: { numItems: 4, 0: pUL, 1: pUR, 2: pLR, 3: pLL } };
    const moComp = {
      displayName: 'Motion',
      properties: {
        numItems: 5,
        0: makeParam('Position', [0.5, 0.5]),
        1: makeParam('Scale', 100),
        2: makeParam('Rotation', 0),
        3: makeParam('Uniform Scale', true),
        4: makeParam('Anchor Point', [0.5, 0.5]),
      },
    };
    const pOp = makeParam('Opacity', 100);
    const opComp = { displayName: 'Opacity', properties: { numItems: 1, 0: pOp } };
    const clip = {
      name: 'Title Graphic',
      start: { seconds: 0 },
      end: { seconds: 1 },
      inPoint: { seconds: 0 },
      projectItem: { getMediaPath: () => '', getProjectMetadata: () => '' },
      components: { numItems: 3, 0: moComp, 1: cpComp, 2: opComp },
    };
    const seq = {
      timebase: String(254016000000 / 30),
      frameSizeHorizontal: 1920,
      frameSizeVertical: 1080,
      getSettings: () => ({ videoFrameWidth: 1920, videoFrameHeight: 1080, videoFrameRate: { seconds: 1 / 30 } }),
      videoTracks: { numTracks: 1, 0: { clips: { numItems: 1, 0: clip } } },
    };

    const payloadPath = path.join(tmpDir, 'payload.json');
    const sandbox = {
      app: { version: '24.5.0', project: { activeSequence: seq }, enableQE: () => {} },
      qe: { project: { getActiveSequence: () => null, getVideoEffectByName: () => null } },
      File: function (p) {
        return {
          fsName: p,
          exists: fs.existsSync(p),
          parent: { exists: fs.existsSync(path.dirname(p)), create: () => fs.mkdirSync(path.dirname(p), { recursive: true }) },
          open: () => true,
          read: () => fs.readFileSync(p, 'utf8'),
          write: (t) => { fs.writeFileSync(p, t, 'utf8'); return true; },
          close: () => true,
          remove: () => { try { fs.unlinkSync(p); } catch (_) {} },
        };
      },
      Time: function () { this.seconds = 0; },
    };
    vm.runInNewContext(jsxCode, sandbox);

    const keyParam = {
      displayName: 'Position',
      addKey: t => typeof t === 'object' && t.seconds === 0.25 ? 0 : 1,
      setValueAtKey: (t, v, update) => t.seconds === 0.25 && v[0] === 3 && update ? 0 : 1,
    };
    sandbox.OT_writeTrackingKey(keyParam, 0.25, [3, 4], true);
    assert.throws(() => sandbox.OT_writeTrackingKey(keyParam, 0.5, [3, 4], true), /rejected/);
    assert.throws(() => sandbox.OT_writeTrackingKey(keyParam, 0.25, [4, 5], true), /could not set/);

    const transform={displayName:'Transform',properties:{numItems:5,
      0:makeParam('Position',[.5,.5]),1:makeParam('Anchor Point',[.5,.5]),
      2:makeParam('Scale',100),3:makeParam('Rotation',0),4:makeParam('Shutter Angle',0)}};
    clip.components[3]=transform;clip.components.numItems=4;
    const identity2D=sandbox.OT_identity2D(seq,clip),snap=path.join(tmpDir,'undo.json');
    assert(JSON.parse(sandbox.OT_snapshot(0,0,snap,identity2D)).ok);
    fs.writeFileSync(payloadPath,JSON.stringify({track:0,clip:0,identity2D,snap,shutter:180,
      base:{scale:100,rot:0,pos:[960,540],anchor:[960,540]},seq:{w:1920,h:1080},
      keys:[{t:0,pos:[1152,540],scale:110,rot:10}]}));
    assert(JSON.parse(sandbox.OT_applyBlur2D(payloadPath)).ok);
    approx(transform.properties[0].getValueAtKey(0)[0],.6,1e-5,'Transform translation');
    assert.equal(transform.properties[4].getValue(),180);
    clip.nodeId='different';
    assert(!JSON.parse(sandbox.OT_restore(snap)).ok);
    delete clip.nodeId;
    assert(JSON.parse(sandbox.OT_restore(snap)).ok);
    assert.equal(transform.properties[4].getValue(),0);

    const motionPayload=JSON.parse(fs.readFileSync(payloadPath,'utf8'));
    fs.writeFileSync(payloadPath,JSON.stringify({...motionPayload,operation:'paste',sourceIdentity2D:identity2D}));
    for(const apply of [sandbox.OT_applyChannels2D,sandbox.OT_applyBlur2D,sandbox.OT_applyPlane]){
      const result=JSON.parse(apply(payloadPath));
      assert.equal(result.ok,false);
      assert.match(result.error,/Use Stabilize on the tracked clip/);
    }
    for (const useTransform of [false,true]) {
      const props=useTransform?transform.properties:moComp.properties;
      const order=useTransform?[0,3,2]:[0,2,1];
      for(const selection of [[true,true,false],[false,false,true],[false,true,false]]){
        const [position,rotation,scale]=selection;
        assert(JSON.parse(sandbox.OT_snapshot(0,0,snap,identity2D)).ok);
        fs.writeFileSync(payloadPath,JSON.stringify({...motionPayload,blur:false,channels:{position,rotation,scale}}));
        const apply=useTransform?sandbox.OT_applyBlur2D:sandbox.OT_applyChannels2D;
        const result=JSON.parse(apply(payloadPath));
        assert(result.ok,result.error);
        assert.deepStrictEqual(order.map(i=>props[i].isTimeVarying()),selection);
        assert.equal(transform.properties[4].getValue(),0);
        assert(JSON.parse(sandbox.OT_restore(snap)).ok);
      }
    }

    // A customized Transform stays intact. Premiere may create a new effect
    // with Uniform Scale off and a normalized initial scale.
    transform.properties[2].setValue(75);
    const fresh={displayName:'Transform',properties:{numItems:6,
      0:makeParam('Position',[.5,.5]),1:makeParam('Anchor Point',[960,540]),
      2:makeParam('Scale Height',1),3:makeParam('Rotation',0),
      4:makeParam('Shutter Angle',0),5:makeParam('Uniform Scale',false)}};
    sandbox.OT_qeTrackItem=()=>({addVideoEffect:()=>{clip.components[4]=fresh;clip.components.numItems=5;}});
    sandbox.qe.project.getVideoEffectByName=()=>({});
    assert(JSON.parse(sandbox.OT_snapshot(0,0,snap,identity2D)).ok);
    fs.writeFileSync(payloadPath,JSON.stringify({...motionPayload,blur:false,channels:{position:true,scale:true}}));
    const applied=JSON.parse(sandbox.OT_applyBlur2D(payloadPath));
    assert(applied.ok,applied.error);
    approx(fresh.properties[2].getValueAtKey(0),1.1,1e-6,'native scale units');
    approx(fresh.properties[0].getValueAtKey(0)[0],.6,1e-6,'normalized position');
    assert.equal(fresh.properties[5].getValue(),true);
    assert.equal(transform.properties[2].getValue(),75);
    assert(JSON.parse(sandbox.OT_restore(snap)).ok);
    assert.equal(fresh.properties[5].getValue(),false);
    assert.equal(transform.properties[2].getValue(),75);
    assert(!fresh.properties[0].isTimeVarying());

    // 1st attach with normalized off-screen corner (> 4.0)
    fs.writeFileSync(payloadPath, JSON.stringify({
      track: 0, clip: 0, mode: 'plane', nw: 0, nh: 0, seq: { w: 1920, h: 1080 }, opOwn: true, opBase: 100,
      keys: [
        { t: 0, c: [0, 0, 9600, 0, 1920, 1080, 0, 1080], op: 100 },
        { t: 0.1, c: [100, 100, 1820, 100, 1820, 980, 100, 980], op: 100 },
      ],
    }));
    const r1 = JSON.parse(sandbox.OT_applyPlane(payloadPath));
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.units, 'normalised');

    const stDirty = JSON.parse(sandbox.OT_tetherState(0, 0));
    assert.strictEqual(stDirty.dirty, true);
    assert.strictEqual(stDirty.cpKeyed, true);

    JSON.parse(sandbox.OT_neutralize(0, 0));
    const stClean = JSON.parse(sandbox.OT_tetherState(0, 0));
    assert.strictEqual(stClean.dirty, false, 'OT_neutralize should clear dirty flag');

    // 2nd attach overwrites with 1 keyframe and normalized units (not corrupted to pixels!)
    fs.writeFileSync(payloadPath, JSON.stringify({
      track: 0, clip: 0, mode: 'plane', nw: 0, nh: 0, seq: { w: 1920, h: 1080 }, opOwn: true, opBase: 100,
      keys: [{ t: 0.2, c: [480, 270, 1440, 270, 1440, 810, 480, 810], op: 100 }],
    }));
    const r2 = JSON.parse(sandbox.OT_applyPlane(payloadPath));
    assert.strictEqual(r2.ok, true);
    assert.strictEqual(r2.units, 'normalised');
    assert.strictEqual(pOp.isTimeVarying(), false, 'Opacity must stay untouched by default');
    assert.strictEqual(pOp.getKeys().length, 0, 'Opacity must not receive keyframes by default');
    assert.strictEqual(pUL.getKeys().length, 1, '2nd attach must clear old keys before writing new keys');
    approx(pUL.getValueAtKey(0.2)[0], 0.25, 1e-4, '2nd attach UL.x normalized');
    approx(pLR.getValueAtKey(0.2)[1], 0.75, 1e-4, '2nd attach LR.y normalized');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('E2E CLI pipeline: FFmpeg synthetic parallax clip -> analyze -> resolve -> depth', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-e2e-'));
  try {
    const mp4Path = path.join(tmpDir, 'parallax.mp4');
    const ffmpeg = video.resolveBinary('ffmpeg');
    // Generate textured testsrc2 panning smoothly across frames
    const gen = spawnSync(
      ffmpeg,
      [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'testsrc2=size=640x360:rate=24:duration=1.2',
        '-vf', "crop=480:270:'80+t*60':'45+t*15',scale=640:360",
        '-pix_fmt', 'yuv420p', mp4Path,
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.strictEqual(gen.status, 0, `FFmpeg synthetic clip failed: ${gen.stderr}`);

    const cliPath = path.join(__dirname, '..', 'plugin', 'engine', 'cli.js');
    const solvePath = path.join(tmpDir, 'solve.json');
    const prevDir = path.join(tmpDir, 'prev');

    const runAn = spawnSync(
      process.execPath,
      [
        cliPath, 'analyze',
        '--input', mp4Path,
        '--width', '480',
        '--features', '250',
        '--duration','1',
        '--out', solvePath,
        '--previews', prevDir,
      ],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.strictEqual(runAn.status, 0, `cli analyze failed: ${runAn.stderr}\n${runAn.stdout}`);
    assert(fs.existsSync(solvePath), 'solve.json created');
    assert(fs.existsSync(path.join(tmpDir, 'solve.tracks.json')), 'tracks.json created');
    assert(fs.existsSync(path.join(tmpDir, 'solve.tracks.bin')), 'tracks.bin created');
    assert(fs.existsSync(path.join(prevDir, 'p00000.jpg')), 'preview JPEG created');

    const solveData = JSON.parse(fs.readFileSync(solvePath, 'utf8'));
    assert.strictEqual(solveData.ok, true, 'analyze solve ok');
    assert.strictEqual(fs.readdirSync(prevDir).filter(n=>n.endsWith('.jpg')).length,solveData.frames,'preview range must match the solve');
    assert(solveData.frames >= 20, `expected >=20 frames, got ${solveData.frames}`);
    assert(runAn.stdout.includes('"pts":['), 'cli analyze should stream live tracked pts during progress');

    const stages = runAn.stdout.trim().split('\n').map(line=>JSON.parse(line)).filter(m=>m.stage);
    const solving = stages.filter(m=>m.stage==='solve');
    assert(solving.some(m=>m.pct>60 && m.pct<98 && m.msg), 'missing camera progress after final frame');
    assert(stages.every((m,i)=>!i || m.pct>=stages[i-1].pct), 'progress regressed');
    assert.strictEqual(stages[stages.length-1].pct,100);

    // Run resolve with ignore polygon
    const ignPath = path.join(tmpDir, 'ignore.json');
    const resolveOut = path.join(tmpDir, 'solve-res.json');
    fs.writeFileSync(ignPath, JSON.stringify([{ poly: [[0, 0], [100, 0], [100, 100], [0, 100]], scope: 'clip' }]));
    const runRes = spawnSync(
      process.execPath,
      [cliPath, 'resolve', '--tracks', solveData.tracksPrefix, '--ignore', ignPath, '--out', resolveOut],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.strictEqual(runRes.status, 0, `cli resolve failed: ${runRes.stderr}`);
    const resData = JSON.parse(fs.readFileSync(resolveOut, 'utf8'));
    assert.strictEqual(resData.ok, true, 'resolve ok');

    // Run depth measurement
    const runDepth = spawnSync(
      process.execPath,
      [cliPath, 'depth', '--solve', solvePath, '--frame', '5', '--x', '240', '--y', '135', '--input', mp4Path],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.strictEqual(runDepth.status, 0, `cli depth failed: ${runDepth.stderr}`);
    const depthRes = JSON.parse(runDepth.stdout.trim().split('\n').pop());
    assert.strictEqual(depthRes.ok, true, 'depth ok');
    assert(depthRes.z > 0, `expected positive depth z, got ${depthRes.z}`);

    // Run thumbnail extraction
    const thumbOut = path.join(tmpDir, 'thumb.jpg');
    const runThumb = spawnSync(
      process.execPath,
      [cliPath, 'thumb', '--input', mp4Path, '--start', '0.2', '--out', thumbOut],
      { encoding: 'utf8', windowsHide: true }
    );
    assert.strictEqual(runThumb.status, 0, `cli thumb failed: ${runThumb.stderr}`);
    assert(fs.existsSync(thumbOut) && fs.statSync(thumbOut).size > 500, 'thumb JPEG created');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

const motion2 = require('../plugin/js/motion2d');
test('Tracker 2D: moving texture, four corners, low contrast', () => {
  const w=180,h=140;
  let seed=7;
  const a=Uint8Array.from({length:w*h},()=>{ seed=(1664525*seed+1013904223)>>>0;return seed>>>24; });
  const b=new Uint8Array(a.length);
  for(let y=0;y<h-4;y++)for(let x=0;x<w-6;x++)b[(y+4)*w+x+6]=a[y*w+x];
  const initial={p:[90,70],a:0,s:1,r:23,c:[[45,40],[130,40],[130,100],[45,100]]};
  for(const mode of ['point','similarity','corner']){
    const f=motion2.advance(a,b,w,h,initial,mode);
    assert(!f.weak);
    assert(Math.hypot(f.p[0]-(mode==='corner'?93.5:96),f.p[1]-74)<.3);
    if(mode==='corner')assert(f.c.every((q,i)=>Math.abs(q[0]-initial.c[i][0]-6)<.3));
  }
  const rotationOnly=motion2.advance(a,b,w,h,initial,'similarity','balanced',{rotation:true});
  assert.deepStrictEqual(rotationOnly.p,initial.p);
  assert(Math.hypot(rotationOnly.searchCenter[0]-96,rotationOnly.searchCenter[1]-74)<.3);
  assert.equal(rotationOnly.s,1);
  const positionOnly=motion2.advance(a,b,w,h,initial,'point','balanced',{position:true});
  assert.equal(positionOnly.a,0);
  assert.equal(positionOnly.s,1);
  a.fill(20);
  assert(motion2.advance(a,a,w,h,initial,'point').weak);
});
test('Tracker 2D: recover after blank frames without learning the obstruction',()=>{
  const w=220,h=120;
  for(const mode of ['point','similarity','corner']){
    const pass={};
    let last={p:[60,60],a:0,s:1,r:23,c:[[45,45],[75,45],[75,75],[45,75]]},prev;
    for(let i=0;i<13;i++){
      const next=new Uint8Array(w*h),x=60+7*i,y=60+i;
      const hidden=i>=4&&i<=6;
      if(!hidden){
        let seed=9;
        for(let j=-35;j<=35;j++)for(let k=-35;k<=35;k++){
          seed=(Math.imul(1664525,seed)+1013904223)>>>0;
          next[(y+j)*w+x+k]=seed>>>24;
        }
      }
      if(i){
        last=motion2.advance(prev,next,w,h,last,mode,'balanced',undefined,pass);
        assert.equal(last.weak,hidden,mode+' confidence at '+i);
        assert(Math.hypot(last.p[0]-x,last.p[1]-y)<.5,mode+' drift at '+i);
      }
      prev=next;
    }
  }
});
test('Tracker 2D: fast motion, six hidden frames and a nearby duplicate in both directions',()=>{
  const w=440,h=140;
  for(const direction of [1,-1]){
    const pass={};
    let prev,last={p:[direction===1?45:395,65],r:11,reach:20,a:0,s:1,c:[],
      region:{kind:'rect',x:1,y:1,angle:0}};
    for(let i=0;i<=17;i++){
      const x=(direction===1?45:395)+direction*(i<4?i*10:40+(i-4)*17);
      const hidden=i>=9&&i<15;
      const next=new Uint8Array(w*h).fill(93);
      function tile(cx,cy){
        let seed=71;
        for(let y=-11;y<=11;y++)for(let dx=-11;dx<=11;dx++){
          seed=Math.imul(1664525,seed)+1013904223;
          next[(cy+y)*w+cx+dx]=seed>>>24;
        }
      }
      if(!hidden)tile(x,65);
      if(i>=9)tile(x,102);
      if(i){
        // Simulate coherent but unrelated foreground flow during the obstruction.
        pass.flow=hidden?{x:x+2,y:65,appearance:.03,n:10,a:0,s:1}:null;
        last=motion2.advance(prev,next,w,h,last,'point','balanced',{position:true},pass);
        assert.strictEqual(last.lost,hidden,'loss flag at '+i);
        assert(Math.hypot(last.p[0]-x,last.p[1]-65)<2,'wrong target at '+i+' '+last.p);
      }
      prev=next;
    }
  }
});

test('Tracker 2D: rotation and scale consensus rejects outliers',()=>{
  const samples=[[-12,4],[10,-4],[13,19],[-15,20]].map(([x,y])=>[[x,y],[40+1.1*x-.2*y,30+.2*x+1.1*y]]);
  samples.push([[4,3],[108,42]]);
  const m=motion2.fit(samples);
  assert.equal(m.n,4);
  assert(Math.abs(m.a-Math.atan2(.2,1.1))<1e-6);
  assert(Math.abs(m.s-Math.hypot(1.1,.2))<1e-6);
});
test('Tracker 2D: fit holds unselected rotation or scale fixed',()=>{
  const points=[[-12,4],[10,-4],[13,19],[-15,20]];
  const angle=.23, cos=Math.cos(angle), sin=Math.sin(angle);
  const rotated=points.map(([x,y])=>[[x,y],[40+cos*x-sin*y,30+sin*x+cos*y]]);
  const scaled=points.map(([x,y])=>[[x,y],[40+1.17*x,30+1.17*y]]);
  const rotationOnly=motion2.fit(rotated,{rotation:true,scale:false});
  assert.equal(rotationOnly.s,1);
  assert(Math.abs(rotationOnly.a-angle)<1e-6);
  const scaleOnly=motion2.fit(scaled,{rotation:false,scale:true});
  assert.equal(scaleOnly.a,0);
  assert(Math.abs(scaleOnly.s-1.17)<1e-6);
});
test('Tracker 2D: inverse stabilization, smart keys and overlap timing',()=>{
  const src={nw:640,nh:360,motion:{anchor:[320,180],pos:[320,180],scale:100,rot:0},seq:{fps:24},startSec:2,endSec:3,inSec:10};
  const samples=Array.from({length:24},(_,i)=>({p:[300+i,160],a:0,s:1}));
  const stable=motion2.keys(samples,12,src,src,640,360,'point',true,1,0);
  assert.deepStrictEqual(stable.map(k=>k.pos[0]),[332,320,309]);
  const follow=motion2.keys(samples,12,src,{...src,startSec:2.25,inSec:5},640,360,'point',false,1,1);
  assert.equal(follow.length,18);assert.equal(follow[0].t,5);assert.equal(follow[0].pos[0],314);
});

test('Tracker 2D: independent components and perspective stabilization',()=>{
  const clip={nw:100,nh:100,seq:{fps:24,w:100,h:100},motion:{pos:[50,50],anchor:[50,50],scale:100,rot:0},startSec:0,endSec:1,inSec:0};
  const c=[[10,10],[90,10],[90,90],[10,90]];
  const samples=[{p:[50,50],c,a:0,s:1},{p:[60,55],c:c.map(([x,y])=>[x+10,y+5]),a:Math.PI/4,s:1.5}];
  const key=(channels,mode='similarity',stab=false)=>motion2.keys(samples,0,clip,clip,100,100,mode,stab,1,1,channels)[1];
  const scale=key({scale:true});
  assert.deepStrictEqual(scale.pos,[50,50]);assert.equal(scale.rot,0);assert.equal(scale.scale,150);
  const pr=key({position:true,rotation:true});
  assert.deepStrictEqual(pr.pos,[60,55]);assert.equal(pr.rot,45);assert.equal(pr.scale,100);
  const still=key({perspective:true},'corner');
  approx(still.c[0],0,1e-6,'no position leakage');
  const inverse=key({perspective:true,position:true},'corner',true);
  approx(inverse.c[0],-10,1e-6,'reverse x');approx(inverse.c[1],-5,1e-6,'reverse y');
});

console.log(`\nTotal passed: ${passed}`);
