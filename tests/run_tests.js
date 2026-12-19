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

test('Tracker 2D: position axis X/Y/Both and anchor point consistency', () => {
  const w = 200, h = 140;
  let seed = 42;
  const a = Uint8Array.from({ length: w * h }, () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed >>> 24; });
  const b = new Uint8Array(a.length);
  for (let y = 0; y < h - 5; y++) for (let x = 0; x < w - 8; x++) b[(y + 5) * w + x + 8] = a[y * w + x];

  const seedState = { p: [100, 70], anchor: [18, -12], a: 0, s: 1, r: 22, c: [] };
  const xOnly = motion2.advance(a, b, w, h, seedState, 'point', 'balanced', { position: true, positionX: true, positionY: false });
  assert(!xOnly.lost && !xOnly.weak);
  approx(xOnly.p[0], 108, 0.4, 'X-only advance X');
  approx(xOnly.p[1], 70, 1e-6, 'X-only holds Y');
  approx(xOnly.searchCenter[1], 75, 0.4, 'X-only keeps internal Y tracking');

  const yOnly = motion2.advance(a, b, w, h, seedState, 'point', 'balanced', { position: true, positionX: false, positionY: true });
  approx(yOnly.p[0], 100, 1e-6, 'Y-only holds X');
  approx(yOnly.p[1], 75, 0.4, 'Y-only advance Y');

  // Anchor offset in Position + Rotation/Scale and Position-only keys
  const clip = {
    nw: 200, nh: 200, seq: { fps: 24, w: 200, h: 200 },
    motion: { pos: [100, 100], anchor: [40, 60], scale: 100, rot: 0 },
    startSec: 0, endSec: 1, inSec: 0,
  };
  const samples = [
    { p: [100, 100], anchor: [20, 0], a: 0, s: 1, c: [] },
    { p: [110, 100], anchor: [20, 0], a: Math.PI / 2, s: 1, c: [] },
  ];
  const anchoredPos = motion2.keys(samples, 0, clip, clip, 200, 200, 'similarity', false, 1, 1, { position: true, positionX: true, positionY: true, rotation: false, scale: false });
  // Ref attached point: (100+20, 100) = (120, 100); at frame 1 rotated 90deg -> (110, 120) -> delta (-10, +20)
  approx(anchoredPos[1].pos[0], 90, 1e-5, 'anchored pos X');
  approx(anchoredPos[1].pos[1], 120, 1e-5, 'anchored pos Y');
  const keysX = motion2.keys(samples, 0, clip, clip, 200, 200, 'similarity', false, 1, 1, { position: true, positionX: true, positionY: false, rotation: false, scale: false });
  approx(keysX[1].pos[0], 90, 1e-5, 'keys X-only moves X');
  approx(keysX[1].pos[1], 100, 1e-5, 'keys X-only holds Y');

  // Smooth keeps ref pinned cleanly and reduces jitter
  const jitter = [0, 1, 2, 3, 4].map(i => ({ p: [50 + i * 4, 50 + (i % 2 ? 3 : -3)], a: 0, s: 1, c: [[0,0],[1,0],[1,1],[0,1]] }));
  const smoothed = motion2.smooth(jitter, 0);
  assert.deepStrictEqual(smoothed[0].p, jitter[0].p);
  assert(Math.abs(smoothed[2].p[1] - 50) < Math.abs(jitter[2].p[1] - 50), 'Gaussian smooth damps jitter');

  // Host OT_applyBlur2D sets Anchor Point even when only Scale/Rotation are enabled
  const hostCode = fs.readFileSync(path.join(__dirname, '../plugin/host/host.jsx'), 'utf8');
  function makeParam(name, init) {
    let tv = false, val = init;
    const keys = new Map();
    return {
      displayName: name,
      getValue: () => val,
      setValue: (v) => { val = v; },
      isTimeVarying: () => tv,
      setTimeVarying: (on) => { tv = !!on; },
      getKeys: () => Array.from(keys.keys()).sort((m, n) => m - n).map(t => ({ seconds: t })),
      addKey: (t) => { const s = typeof t === 'number' ? t : t.seconds; if (!keys.has(s)) keys.set(s, val); },
      setValueAtKey: (t, v) => { keys.set(typeof t === 'number' ? t : t.seconds, v); },
      getValueAtKey: (t) => keys.get(typeof t === 'number' ? t : t.seconds),
    };
  }
  const transform = {
    displayName: 'Transform',
    properties: {
      numItems: 5,
      0: makeParam('Position', [960, 540]),
      1: makeParam('Anchor Point', [960, 540]),
      2: makeParam('Scale', 100),
      3: makeParam('Rotation', 0),
      4: makeParam('Shutter Angle', 0),
    },
  };
  const clipHost = {
    name: 'Test', nodeId: 'n1', start: { seconds: 0 }, end: { seconds: 1 }, inPoint: { seconds: 0 },
    getProjectMetadata: () => 'VideoInfo> 1920 x 1080',
    components: { numItems: 2, 0: { displayName: 'Motion', properties: { numItems: 4, 0: makeParam('Position', [960, 540]), 1: makeParam('Anchor Point', [300, 200]), 2: makeParam('Scale', 100), 3: makeParam('Rotation', 0) } }, 1: transform },
  };
  const files = {};
  const sb = vm.createContext({
    app: { project: { activeSequence: { videoTracks: { numTracks: 1, 0: { clips: { numItems: 1, 0: clipHost } } }, frameSizeHorizontal: 1920, frameSizeVertical: 1080, getSettings: () => ({ videoFrameRate: { seconds: 1 / 24 }, videoFrameWidth: 1920, videoFrameHeight: 1080 }) } }, enableQE: () => {} },
    qe: { project: {} },
    File: function (p) { return { fsName: p, exists: Boolean(files[p]), parent: { exists: true, create: () => true }, open: () => true, encoding: 'UTF-8', length: (files[p] || '').length, read: () => files[p] || '', write: (s) => { files[p] = String(s); return true; }, close: () => true }; },
    Folder: { temp: { fsName: os.tmpdir() } },
    Time: function () { this.seconds = 0; },
    $: { os: 'Windows' },
  });
  vm.runInContext(hostCode, sb);
  files['snap.json'] = JSON.stringify({ track: 0, clip: 0, identity2D: sb.OT_identity2D(sb.app.project.activeSequence, clipHost), props: [], motion: {} });
  files['pay.json'] = JSON.stringify({
    track: 0, clip: 0, identity2D: sb.OT_identity2D(sb.app.project.activeSequence, clipHost), snap: 'snap.json',
    channels: { position: false, scale: true, rotation: false }, blur: false, shutter: 180,
    base: { scale: 100, rot: 0, pos: [960, 540], anchor: [300, 200] }, seq: { w: 1920, h: 1080 },
    keys: [{ t: 0, pos: [960, 540], scale: 120, rot: 0 }],
  });
  const res = JSON.parse(sb.OT_applyBlur2D('pay.json'));
  assert(res.ok, res.error);
  assert.deepStrictEqual(Array.from(transform.properties[1].getValue()), [300, 200], 'Transform uses custom anchor even without Position keyframes');
  assert.deepStrictEqual(Array.from(transform.properties[0].getValue()), [300, 200], 'Static Position matches custom anchor so clip stays aligned');
  assert(!transform.properties[0].isTimeVarying(), 'Position stays static when unchecked');
  assert(transform.properties[2].isTimeVarying(), 'Scale keyframed');

  // Anchor Point keyframe generation (Stabilize & Paste) + host Motion/Transform Anchor Point write + FX import
  const stabAnchorKeys = motion2.keys(samples, 0, clip, clip, 200, 200, 'point', true, 1, 1, { position: false, anchor: true, rotation: false, scale: false });
  approx(stabAnchorKeys[1].anchor[0], 30, 1e-5, 'stabilize Anchor-only delta X');
  approx(stabAnchorKeys[1].anchor[1], 80, 1e-5, 'stabilize Anchor-only delta Y');
  const layerInfo = JSON.parse(sb.OT_getLayerInfo(0, 0));
  assert(layerInfo.ok && layerInfo.fx, 'OT_getLayerInfo reads existing Transform effect');
  assert.deepStrictEqual(layerInfo.fx.anchor, [300, 200], 'OT_getLayerInfo imports Transform Anchor Point');

  assert(JSON.parse(sb.OT_restore('snap.json')).ok);
  files['snap2.json'] = JSON.stringify({ track: 0, clip: 0, identity2D: sb.OT_identity2D(sb.app.project.activeSequence, clipHost), props: [], motion: {} });
  files['pay2.json'] = JSON.stringify({
    track: 0, clip: 0, identity2D: sb.OT_identity2D(sb.app.project.activeSequence, clipHost), snap: 'snap2.json',
    channels: { position: true, anchor: true, scale: false, rotation: false }, blur: false, shutter: 180,
    base: { scale: 100, rot: 0, pos: [960, 540], anchor: [300, 200] }, seq: { w: 1920, h: 1080 },
    keys: [{ t: 0, pos: [960, 540], anchor: [420, 310], scale: 100, rot: 0 }],
  });
  const resAnchor = JSON.parse(sb.OT_applyBlur2D('pay2.json'));
  assert(resAnchor.ok, resAnchor.error);
  assert(transform.properties[1].isTimeVarying(), 'Transform Anchor Point keyframed when enabled');
  assert.deepStrictEqual(Array.from(transform.properties[1].getValueAtKey(0)), [420, 310], 'Transform Anchor Point key value matches');
  assert(JSON.parse(sb.OT_restore('snap2.json')).ok);

  files['payMotionAnc.json'] = JSON.stringify({
    track: 0, clip: 0, identity2D: sb.OT_identity2D(sb.app.project.activeSequence, clipHost),
    channels: { position: false, anchor: true, scale: false, rotation: false },
    seq: { w: 1920, h: 1080 }, nw: 1920, nh: 1080,
    keys: [{ t: 0, pos: [960, 540], anchor: [450, 320], scale: 100, rot: 0 }],
  });
  const resMoAnc = JSON.parse(sb.OT_applyChannels2D('payMotionAnc.json'));
  assert(resMoAnc.ok, resMoAnc.error);
  assert(clipHost.components[0].properties[1].isTimeVarying(), 'Motion Anchor Point keyframed');
  assert.deepStrictEqual(Array.from(clipHost.components[0].properties[1].getValueAtKey(0)), [450, 320], 'Motion Anchor Point key value matches');
});

test('Tracker 2D E2E: blurry motion + abrupt stop without overshoot + 9:16 + stop-on-loss', () => {
  const ffmpeg = video.resolveBinary('ffmpeg');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentracker-2d-e2e-'));
  try {
    // 1. Gaussian blurred horizontal+vertical move that suddenly stops cleanly at frame 6
    const w = 180, h = 120, nFrames = 10;
    const rawBlurry = path.join(tmpDir, 'blurry.raw');
    const mp4Blurry = path.join(tmpDir, 'blurry.mp4');
    const truePos = i => {
      const s = Math.min(i, 5);
      return [54 + s * 6, 42 + s * 2];
    };
    const buf = Buffer.alloc(w * h * nFrames);
    // Deterministic rich texture tile + separable 5x5 Gaussian blur (sigma ~2.2 feel)
    function makeTex(sz) {
      const t = new Float64Array(sz * sz);
      let s = 1337;
      for (let i = 0; i < t.length; i++) {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        t[i] = 35 + (s >>> 24) * 0.7;
      }
      return t;
    }
    const baseTex = makeTex(48);
    for (let f = 0; f < nFrames; f++) {
      const frame = new Float64Array(w * h).fill(28);
      const [cx, cy] = truePos(f);
      for (let dy = -20; dy <= 20; dy++) {
        for (let dx = -20; dx <= 20; dx++) {
          const tx = Math.max(0, Math.min(47, dx + 24));
          const ty = Math.max(0, Math.min(47, dy + 24));
          frame[(cy + dy) * w + (cx + dx)] = baseTex[ty * 48 + tx];
        }
      }
      // Two passes of 5-tap blur to simulate strong optical defocus/motion blur
      let cur = frame;
      for (let pass = 0; pass < 3; pass++) {
        const tmp = new Float64Array(w * h), nxt = new Float64Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 2; x < w - 2; x++) {
          tmp[y * w + x] = (cur[y * w + x - 2] + 4 * cur[y * w + x - 1] + 6 * cur[y * w + x] + 4 * cur[y * w + x + 1] + cur[y * w + x + 2]) / 16;
        }
        for (let y = 2; y < h - 2; y++) for (let x = 0; x < w; x++) {
          nxt[y * w + x] = (tmp[(y - 2) * w + x] + 4 * tmp[(y - 1) * w + x] + 6 * tmp[y * w + x] + 4 * tmp[(y + 1) * w + x] + tmp[(y + 2) * w + x]) / 16;
        }
        cur = nxt;
      }
      const off = f * w * h;
      for (let i = 0; i < w * h; i++) buf[off + i] = Math.max(0, Math.min(255, Math.round(cur[i])));
    }
    fs.writeFileSync(rawBlurry, buf);
    const enc1 = spawnSync(ffmpeg, ['-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-r', '24', '-i', rawBlurry, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '14', mp4Blurry], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(enc1.status, 0, enc1.stderr);

    const job1 = path.join(tmpDir, 'job1.json');
    fs.writeFileSync(job1, JSON.stringify({
      seed: { region: { kind: 'rect', x: 1, y: 1, angle: 0, pts: [] }, p: truePos(0), r: 18, reach: 20, a: 0, s: 1, c: [] },
      start: 0, end: nFrames - 1, pivot: 0, mode: 'point',
      channels: { position: true, rotation: false, scale: false, perspective: false },
      quality: 'balanced', stop: false, recover: true, w, h, width: w, height: h, ffmpeg, input: mp4Blurry, fps: 24, inSec: 0,
    }));
    const run1 = spawnSync(process.execPath, [path.join(__dirname, '../plugin/engine/track2d.js'), job1], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(run1.status, 0, run1.stderr);
    const out1 = JSON.parse(fs.readFileSync(job1 + '.out', 'utf8'));
    for (let f = 1; f < nFrames; f++) {
      const q = out1[f];
      assert(q && !q.lost, `blurry clip frame ${f} should track without loss`);
      const [tx, ty] = truePos(f);
      const err = Math.hypot(q.p[0] - tx, q.p[1] - ty);
      assert(err < 1.5, `blurry clip frame ${f} err=${err.toFixed(2)} (no stop overshoot!)`);
    }

    // 2. Portrait 9:16 clip with Stop on loss enabled
    const pw = 108, ph = 192, pn = 8;
    const rawPortrait = path.join(tmpDir, 'portrait.raw');
    const mp4Portrait = path.join(tmpDir, 'portrait.mp4');
    const pBuf = Buffer.alloc(pw * ph * pn);
    for (let f = 0; f < pn; f++) {
      const off = f * pw * ph;
      pBuf.fill(20, off, off + pw * ph);
      if (f < 4) {
        const cx = 54, cy = 48 + f * 5;
        let s = 91;
        for (let dy = -12; dy <= 12; dy++) for (let dx = -12; dx <= 12; dx++) {
          s = (Math.imul(1664525, s) + 1013904223) >>> 0;
          pBuf[off + (cy + dy) * pw + (cx + dx)] = s >>> 24;
        }
      }
    }
    fs.writeFileSync(rawPortrait, pBuf);
    const enc2 = spawnSync(ffmpeg, ['-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${pw}x${ph}`, '-r', '24', '-i', rawPortrait, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '12', mp4Portrait], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(enc2.status, 0, enc2.stderr);

    const job2 = path.join(tmpDir, 'job2.json');
    fs.writeFileSync(job2, JSON.stringify({
      seed: { region: { kind: 'rect', x: 1, y: 1, angle: 0, pts: [] }, p: [54, 48], r: 12, reach: 16, a: 0, s: 1, c: [] },
      start: 0, end: pn - 1, pivot: 0, mode: 'point',
      channels: { position: true, rotation: false, scale: false, perspective: false },
      quality: 'balanced', stop: true, recover: true, w: pw, h: ph, width: pw, height: ph, ffmpeg, input: mp4Portrait, fps: 24, inSec: 0,
    }));
    const run2 = spawnSync(process.execPath, [path.join(__dirname, '../plugin/engine/track2d.js'), job2], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(run2.status, 0, run2.stderr);
    const out2 = JSON.parse(fs.readFileSync(job2 + '.out', 'utf8'));
    assert(out2[4] && out2[4].halted === true, 'stop-on-loss marks first lost frame halted');
    assert(!out2[5] && !out2[6], 'stop-on-loss stops analyzing subsequent frames');

    // 3. Similarity (Position + Scale + Rotation) with >40% zoom + rotation
    const zw = 200, zh = 160, zn = 8;
    const rawZoom = path.join(tmpDir, 'zoom.raw');
    const mp4Zoom = path.join(tmpDir, 'zoom.mp4');
    const zBuf = Buffer.alloc(zw * zh * zn);
    const zTex = makeTex(64);
    for (let f = 0; f < zn; f++) {
      const sc = 1 + f * 0.065; // up to 1.455x zoom (> 1.35x!)
      const ang = f * 0.04;
      const cx = 92 + f * 2, cy = 74 + f;
      const co = Math.cos(ang), si = Math.sin(ang);
      const off = f * zw * zh;
      zBuf.fill(24, off, off + zw * zh);
      for (let y = 0; y < zh; y++) for (let x = 0; x < zw; x++) {
        const dx = (x - cx) / sc, dy = (y - cy) / sc;
        const lx = dx * co + dy * si + 32, ly = -dx * si + dy * co + 32;
        if (lx >= 1 && lx < 62 && ly >= 1 && ly < 62) {
          zBuf[off + y * zw + x] = Math.round(zTex[Math.floor(ly) * 64 + Math.floor(lx)]);
        }
      }
    }
    fs.writeFileSync(rawZoom, zBuf);
    const enc3 = spawnSync(ffmpeg, ['-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${zw}x${zh}`, '-r', '24', '-i', rawZoom, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '12', mp4Zoom], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(enc3.status, 0, enc3.stderr);

    const job3 = path.join(tmpDir, 'job3.json');
    fs.writeFileSync(job3, JSON.stringify({
      seed: { region: { kind: 'rect', x: 1, y: 1, angle: 0, pts: [] }, p: [92, 74], r: 22, reach: 20, a: 0, s: 1, c: [] },
      start: 0, end: zn - 1, pivot: 0, mode: 'similarity',
      channels: { position: true, rotation: true, scale: true, perspective: false },
      quality: 'balanced', stop: false, recover: true, w: zw, h: zh, width: zw, height: zh, ffmpeg, input: mp4Zoom, fps: 24, inSec: 0,
    }));
    const run3 = spawnSync(process.execPath, [path.join(__dirname, '../plugin/engine/track2d.js'), job3], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(run3.status, 0, run3.stderr);
    const out3 = JSON.parse(fs.readFileSync(job3 + '.out', 'utf8'));
    const lastZ = out3[zn - 1];
    assert(lastZ && !lastZ.lost, 'wide zoom+rot tracked without loss');
    approx(lastZ.s, 1 + (zn - 1) * 0.065, 0.08, 'wide zoom >1.45x scale tracked');
    approx(lastZ.a, (zn - 1) * 0.04, 0.06, 'rotation tracked');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Tracker 2D UI: restored controls, 9:16 responsive CSS, monochrome Stop, scroll-to-top, axis & anchor property UI', () => {
  const html = fs.readFileSync(path.join(__dirname, '../plugin/index.html'), 'utf8');
  const css2 = fs.readFileSync(path.join(__dirname, '../plugin/css/tracker2d.css'), 'utf8');
  const studio2 = fs.readFileSync(path.join(__dirname, '../plugin/css/studio2.css'), 'utf8');
  const js2 = fs.readFileSync(path.join(__dirname, '../plugin/js/tracker2d.js'), 'utf8');

  for (const id of ['stopLost2', 'writeAnchor2', 'posAxis2']) {
    assert(html.includes(`id="${id}"`), `missing HTML control ${id}`);
    assert(js2.includes(id), `missing JS wiring for ${id}`);
  }
  for (const removed of ['anchorTool2', 'anchorReset2', 'lightPlayback2']) {
    assert(!html.includes(`id="${removed}"`), `removed HTML control ${removed}`);
    assert(!js2.includes(removed), `removed JS wiring for ${removed}`);
  }
  assert(css2.includes('align-items:center') && css2.includes('object-fit:contain') && css2.includes('.is-portrait'), '9:16 responsive canvas CSS');
  assert(!studio2.includes('251,113,133') && !studio2.includes('var(--bad)'), 'Stop button uses monochrome theme without red');
  assert(js2.includes("scroller.scrollTo({top:0") && !js2.includes('strip.scrollIntoView'), 'Track auto-scrolls stage to top');
  assert(html.indexOf('id="posAxisRow2"') > html.indexOf('id="output2"'), 'posAxisRow2 sits inside Apply section (#output2), not under Motion properties');
  assert(js2.includes('positionX:channels.position,positionY:channels.position'), 'Track analysis always tracks both X and Y');
  assert(js2.includes('drawTrail') && js2.includes('liveTrail') && js2.includes('renderLiveFrame') && js2.includes('previewStream:true') && js2.includes('stopPreview()'), 'Color YUV stream preview and theme-matched trajectory trail UI');
  assert(!js2.includes('255,191,60'), 'Trajectory trail and keyframe dots match plugin monochrome/cyan theme instead of yellow');
});

test('Tracker 2D E2E (Float32 Tether engine): smooth low-contrast zoom-in lock + perspective corner pin', () => {
  const ffmpeg = video.resolveBinary('ffmpeg');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentracker-2d-f32-'));
  try {
    // 1. Low-contrast shaded nose/facial feature push-in (1.0x -> 1.6x over 45 frames) in point mode
    // with a higher-contrast nearby distraction edge to verify no drift onto cheek/hair.
    const w = 220, h = 160, nFrames = 45;
    const rawNose = path.join(tmpDir, 'nose_pushin.raw');
    const mp4Nose = path.join(tmpDir, 'nose_pushin.mp4');
    const nBuf = Buffer.alloc(w * h * nFrames);
    const camAt = f => ({
      cx: 105 + Math.sin(f * 0.08) * 10 + f * 0.35,
      cy: 78 + Math.cos(f * 0.06) * 6 - f * 0.2,
      sc: 1.0 + (f / (nFrames - 1)) * 0.6, // 1.0x -> 1.6x camera push-in
    });
    for (let f = 0; f < nFrames; f++) {
      const { cx, cy, sc } = camAt(f);
      const off = f * w * h;
      for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const lx = (x - cx) / sc;
          const ly = (y - cy) / sc;
          // Smooth skin base
          let v = 148 + 0.15 * lx - 0.12 * ly;
          // Subtle low-contrast nose tip/nostril shading (~16-20 levels)
          v += 16 * Math.exp(-(lx * lx + ly * ly) / 42);
          v -= 11 * Math.exp(-((lx + 4.5) * (lx + 4.5) + (ly - 4) * (ly - 4)) / 9);
          v -= 11 * Math.exp(-((lx - 4.5) * (lx - 4.5) + (ly - 4) * (ly - 4)) / 9);
          v += 7 * Math.exp(-(lx * lx + (ly + 8) * (ly + 8)) / 18);
          // High-contrast nearby distraction edge (hair/collar ~22px away in object space)
          if (lx > 19) v -= 65 / (1 + Math.exp(-(lx - 22) * 1.4));
          nBuf[off + y * w + x] = Math.max(0, Math.min(255, Math.round(v)));
        }
      }
    }
    fs.writeFileSync(rawNose, nBuf);
    const encN = spawnSync(ffmpeg, ['-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${w}x${h}`, '-r', '24', '-i', rawNose, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '12', mp4Nose], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(encN.status, 0, encN.stderr);

    const jobN = path.join(tmpDir, 'job_nose.json');
    const c0 = camAt(0);
    fs.writeFileSync(jobN, JSON.stringify({
      seed: { region: { kind: 'rect', x: 1, y: 1, angle: 0, pts: [] }, p: [c0.cx, c0.cy], r: 12, reach: 16, a: 0, s: 1, c: [] },
      start: 0, end: nFrames - 1, pivot: 0, mode: 'point',
      channels: { position: true, rotation: false, scale: false, perspective: false },
      quality: 'balanced', stop: true, recover: true, w, h, width: w, height: h, ffmpeg, input: mp4Nose, fps: 24, inSec: 0,
    }));
    const runN = spawnSync(process.execPath, [path.join(__dirname, '../plugin/engine/track2d.js'), jobN], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(runN.status, 0, runN.stderr);
    const outN = JSON.parse(fs.readFileSync(jobN + '.out', 'utf8'));
    let maxNoseErr = 0;
    for (let f = 1; f < nFrames; f++) {
      const q = outN[f];
      assert(q && !q.lost, `nose push-in frame ${f} should not lose lock`);
      const t = camAt(f);
      const err = Math.hypot(q.p[0] - t.cx, q.p[1] - t.cy);
      if (err > maxNoseErr) maxNoseErr = err;
      assert(err < 1.0, `nose push-in frame ${f} drifted by ${err.toFixed(3)} px (expected < 1.0 px)`);
    }

    // 2. Perspective (corner) mode E2E with scale + rotation + trapezoidal keystone shear
    const pw = 220, ph = 180, pn = 12;
    const rawPersp = path.join(tmpDir, 'persp.raw');
    const mp4Persp = path.join(tmpDir, 'persp.mp4');
    const pTex = new Float64Array(96 * 96);
    {
      let s = 4242;
      for (let i = 0; i < pTex.length; i++) {
        s = (Math.imul(1664525, s) + 1013904223) >>> 0;
        pTex[i] = 40 + (s >>> 24) * 0.72;
      }
    }
    const baseQuad = [[-28, -24], [28, -24], [28, 24], [-28, 24]];
    const trueCornersAt = f => {
      const t = f / (pn - 1);
      const sc = 1 + t * 0.24;
      const ang = t * 0.14;
      const tx = 100 + t * 22, ty = 82 + t * 12;
      const co = Math.cos(ang), si = Math.sin(ang);
      // Forward projective keystone warp on canonical [-28..28] x [-24..24]
      return baseQuad.map(([ux, uy]) => {
        const px = ux * sc, py = uy * sc;
        const wDen = 1 + t * 0.0022 * ux - t * 0.0018 * uy;
        const rx = (px * co - py * si) / wDen + tx;
        const ry = (px * si + py * co) / wDen + ty;
        return [rx, ry];
      });
    };
    const pBuf = Buffer.alloc(pw * ph * pn);
    for (let f = 0; f < pn; f++) {
      const dst = trueCornersAt(f);
      // Fit exact 3x3 DLT inverse mapping (dst -> canonical texture coords) for rasterizing
      const A = [], B = [];
      for (let i = 0; i < 4; i++) {
        const [x, y] = dst[i];
        const [u, v] = [baseQuad[i][0] + 48, baseQuad[i][1] + 48];
        A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); B.push(u);
        A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); B.push(v);
      }
      // Gaussian elimination 8x8
      const aug = A.map((r, i) => r.concat([B[i]]));
      for (let c = 0; c < 8; c++) {
        let piv = c;
        for (let r = c + 1; r < 8; r++) if (Math.abs(aug[r][c]) > Math.abs(aug[piv][c])) piv = r;
        [aug[c], aug[piv]] = [aug[piv], aug[c]];
        const div = aug[c][c];
        for (let k = c; k < 9; k++) aug[c][k] /= div;
        for (let r = 0; r < 8; r++) if (r !== c) {
          const factor = aug[r][c];
          for (let k = c; k < 9; k++) aug[r][k] -= factor * aug[c][k];
        }
      }
      const hMat = aug.map(r => r[8]).concat([1]);
      const off = f * pw * ph;
      pBuf.fill(26, off, off + pw * ph);
      for (let y = 0; y < ph; y++) {
        for (let x = 0; x < pw; x++) {
          const wd = hMat[6] * x + hMat[7] * y + 1;
          const u = (hMat[0] * x + hMat[1] * y + hMat[2]) / wd;
          const v = (hMat[3] * x + hMat[4] * y + hMat[5]) / wd;
          if (u >= 18 && u < 78 && v >= 22 && v < 74) {
            const x0 = Math.floor(u), y0 = Math.floor(v), fx = u - x0, fy = v - y0;
            const i00 = y0 * 96 + x0;
            const val = (pTex[i00] * (1 - fx) + pTex[i00 + 1] * fx) * (1 - fy) + (pTex[i00 + 96] * (1 - fx) + pTex[i00 + 97] * fx) * fy;
            pBuf[off + y * pw + x] = Math.round(val);
          }
        }
      }
    }
    fs.writeFileSync(rawPersp, pBuf);
    const encP = spawnSync(ffmpeg, ['-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${pw}x${ph}`, '-r', '24', '-i', rawPersp, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '12', mp4Persp], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(encP.status, 0, encP.stderr);

    const c0p = trueCornersAt(0);
    const jobP = path.join(tmpDir, 'job_persp.json');
    fs.writeFileSync(jobP, JSON.stringify({
      seed: { region: { kind: 'rect', x: 1, y: 1, angle: 0, pts: [] }, p: [100, 82], r: 24, reach: 20, a: 0, s: 1, c: c0p },
      start: 0, end: pn - 1, pivot: 0, mode: 'corner',
      channels: { position: true, rotation: true, scale: true, perspective: true },
      quality: 'balanced', stop: false, recover: true, w: pw, h: ph, width: pw, height: ph, ffmpeg, input: mp4Persp, fps: 24, inSec: 0,
    }));
    const runP = spawnSync(process.execPath, [path.join(__dirname, '../plugin/engine/track2d.js'), jobP], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(runP.status, 0, runP.stderr);
    const outP = JSON.parse(fs.readFileSync(jobP + '.out', 'utf8'));
    const lastP = outP[pn - 1];
    assert(lastP && !lastP.lost && Array.isArray(lastP.c) && lastP.c.length === 4, 'perspective corner pin tracked without loss');
    const expLast = trueCornersAt(pn - 1);
    for (let i = 0; i < 4; i++) {
      const errC = Math.hypot(lastP.c[i][0] - expLast[i][0], lastP.c[i][1] - expLast[i][1]);
      assert(errC < 1.5, `perspective corner ${i} err=${errC.toFixed(3)} px (expected < 1.5 px)`);
    }

    // 2b. Verify live in-memory previewStream (color yuvj420p packPreview + trail packets) via track2d.run
    const streamCheck = `
      const fs = require('fs');
      const track2d = require(${JSON.stringify(path.join(__dirname, '../plugin/engine/track2d.js'))});
      const job = JSON.parse(fs.readFileSync(${JSON.stringify(jobP)}, 'utf8'));
      job.previewStream = true;
      const pkts = [];
      track2d.run(job, p => pkts.push(p)).then(out => {
        process.stdout.write(JSON.stringify({ keys: Object.keys(out).length, pkts }));
      }).catch(err => { console.error(err); process.exit(1); });
    `;
    const runS = spawnSync(process.execPath, ['-e', streamCheck], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(runS.status, 0, runS.stderr);
    const streamRes = JSON.parse(runS.stdout);
    assert.strictEqual(streamRes.keys, pn - 1, 'previewStream run returned all tracked frames');
    assert(streamRes.pkts.length >= 1, 'previewStream emitted live progress packets');
    const withYuv = streamRes.pkts.filter(p => p.yuv && p.pw > 0 && p.ph > 0);
    assert(withYuv.length >= 1, 'previewStream emitted base64 color yuv frames');
    for (const p of withYuv) {
      assert(p.pw % 2 === 0 && p.ph % 2 === 0, `preview yuv dims are even (got ${p.pw}x${p.ph})`);
      assert(Math.max(p.pw, p.ph) <= 360, `preview yuv long edge <= 360 (got ${p.pw}x${p.ph})`);
      const decoded = Buffer.from(p.yuv, 'base64');
      assert.strictEqual(decoded.length, (p.pw * p.ph * 3) >> 1, 'decoded YUV420p buffer size matches 1.5 * pw * ph');
    }
    const allTrailFrames = streamRes.pkts.flatMap(p => Array.isArray(p.trail) ? p.trail : []);
    assert(allTrailFrames.length >= 1 && allTrailFrames.length <= pn - 1, 'streamed trail packets carry frame coordinates');
    for (const [idx, q] of allTrailFrames) {
      assert(Number.isInteger(idx) && q && Array.isArray(q.p) && Number.isFinite(q.p[0]) && Number.isFinite(q.p[1]), 'streamed trail point has valid coordinates');
    }

    // 3. Defocused turning face/nose with overlapping blinking eye, smile change, cheek fold distraction, and temporary 2-frame blank occlusion
    const fw = 320, fh = 180, fn = 60;
    const rawFace = path.join(tmpDir, 'face_turn.raw');
    const mp4Face = path.join(tmpDir, 'face_turn.mp4');
    const fBuf = Buffer.alloc(fw * fh * fn);
    const facePos = f => {
      const t = f / (fn - 1);
      return [180 + t * 14 + Math.sin(t * Math.PI) * 5, 82 + t * 10, 1.0 + 0.12 * t, -0.09 * t];
    };
    for (let f = 0; f < fn; f++) {
      const off = f * fw * fh;
      if (f === 28 || f === 29) {
        fBuf.fill(22, off, off + fw * fh);
        continue;
      }
      const t = f / (fn - 1);
      const [nx, ny, sc, roll] = facePos(f);
      const co = Math.cos(roll), si = Math.sin(roll);
      const smile = Math.max(0, 1 - t * 1.3);
      const blink = f >= 18 && f <= 20;
      const tmpF = new Float64Array(fw * fh);
      for (let y = 0; y < fh; y++) for (let x = 0; x < fw; x++) {
        let v = 85 + 32 * Math.cos(x * 0.025) + 12 * Math.sin(y * 0.03);
        const dx0 = (x - nx) / sc, dy0 = (y - ny) / sc;
        const lx = dx0 * co + dy0 * si, ly = -dx0 * si + dy0 * co;
        const faceD = (lx * lx) / (30 * 30) + ((ly + 2) * (ly + 2)) / (42 * 42);
        if (faceD < 1.3) {
          const wSkin = 1 / (1 + Math.exp((faceD - 1.0) * 6));
          let skin = 178 - 10 * (lx / 30) - 6 * (ly / 42);
          const yawShift = t * 3.0;
          skin += 12 * Math.exp(-((lx - yawShift * 0.15) * (lx - yawShift * 0.15)) / 22 - (ly * ly) / 50);
          skin -= 9 * Math.exp(-((lx + 3.8) * (lx + 3.8)) / 7 - ((ly - 3.5) * (ly - 3.5)) / 5);
          skin -= 9 * Math.exp(-((lx - 3.8) * (lx - 3.8)) / 7 - ((ly - 3.5) * (ly - 3.5)) / 5);
          skin -= (22 + 12 * (1 - smile)) * Math.exp(-((lx - 14 + yawShift) * (lx - 14 + yawShift)) / 20 - ((ly - 2) * (ly - 2)) / 45);
          skin -= (blink ? 55 : 42) * Math.exp(-((lx - 12) * (lx - 12)) / 16 - ((ly + 13) * (ly + 13)) / (blink ? 4 : 8));
          skin -= (40 + 12 * smile) * Math.exp(-((lx - yawShift * 0.3) * (lx - yawShift * 0.3)) / 150 - ((ly - 14 + smile * 2) * (ly - 14 + smile * 2)) / 8);
          v = v * (1 - wSkin) + skin * wSkin;
        }
        tmpF[y * fw + x] = Math.max(0, Math.min(255, v));
      }
      // 1-pass soft defocus blur
      for (let y = 1; y < fh - 1; y++) for (let x = 1; x < fw - 1; x++) {
        const i = y * fw + x;
        fBuf[off + i] = Math.round((tmpF[i - fw] + tmpF[i - 1] + 4 * tmpF[i] + tmpF[i + 1] + tmpF[i + fw]) / 8);
      }
    }
    fs.writeFileSync(rawFace, fBuf);
    const encF = spawnSync(ffmpeg, ['-y', '-f', 'rawvideo', '-pix_fmt', 'gray', '-s', `${fw}x${fh}`, '-r', '24', '-i', rawFace, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '12', mp4Face], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(encF.status, 0, encF.stderr);

    const [f0x, f0y] = facePos(0);
    const jobF = path.join(tmpDir, 'job_face.json');
    fs.writeFileSync(jobF, JSON.stringify({
      seed: { region: { kind: 'rect', x: 1, y: 1, angle: 0, pts: [] }, p: [f0x, f0y], r: 15, reach: 20, a: 0, s: 1, c: [] },
      start: 0, end: fn - 1, pivot: 0, mode: 'point',
      channels: { position: true, rotation: false, scale: false, perspective: false },
      quality: 'balanced', stop: false, recover: true, w: fw, h: fh, width: fw, height: fh, ffmpeg, input: mp4Face, fps: 24, inSec: 0,
    }));
    const runF = spawnSync(process.execPath, [path.join(__dirname, '../plugin/engine/track2d.js'), jobF], { encoding: 'utf8', windowsHide: true });
    assert.strictEqual(runF.status, 0, runF.stderr);
    const outF = JSON.parse(fs.readFileSync(jobF + '.out', 'utf8'));
    assert(outF[28] && outF[28].lost && outF[29] && outF[29].lost, 'blank frames reported lost without hijacking onto cheek');
    for (let f = 30; f < fn; f++) {
      const q = outF[f];
      assert(q && !q.lost, `turning nose frame ${f} recovered after occlusion`);
      const [tx, ty] = facePos(f);
      const err = Math.hypot(q.p[0] - tx, q.p[1] - ty);
      assert(err < 3.0, `turning nose frame ${f} err=${err.toFixed(2)} px (stayed on nose, not distracted)`);
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Track 3D (Tether 3D parity): weighted plane fitting, targetAtDepth 35% preservation, horizon clipping & 3D text roll', () => {
  const W = 960, H = 540, f = 800, cx = W / 2, cy = H / 2;
  const nFrames = 24;
  const cams = [];
  for (let fr = 0; fr < nFrames; fr++) {
    const t = fr / (nFrames - 1);
    const R = linalg.expSO3([0.08 * t, 0.05 * fr, 0.25 * t]);
    const C = [0.22 * fr, -0.3 * t, 0.38 * fr];
    cams.push({ R, t: linalg.scale3(linalg.mat3Vec(R, C), -1) });
  }

  // Wall at z=12 (tighter grid) + 4 scattered outliers at z=17
  const pts = [];
  for (let i = 0; i < 30; i++) {
    const x = -1.5 + (i % 6) * 0.55;
    const y = -1.1 + Math.floor(i / 6) * 0.55;
    pts.push({ id: i + 1, p: [x, y, 12.0], a: 0, b: nFrames - 1, err: 0.2 });
  }
  const outliers = [[-0.2, -0.1, 17.0], [0.3, 0.2, 16.5], [-0.4, 0.3, 18.0], [0.1, -0.3, 15.5]];
  outliers.forEach((p, i) => pts.push({ id: 100 + i, p, a: 0, b: nFrames - 1, err: 0.3 }));
  const solve = { ok: true, width: W, height: H, frames: nFrames, f, cx, cy, k1: 0, fps: 30, cams, points: pts };

  // Collinear strip should report small ev[1]/ev[2]
  const lineFit = attach.fitPlane([[0, 0, 10], [1, 0, 10], [2, 0, 10], [3, 0, 10]], [0, 0, 0]);
  assert(lineFit.ev && lineFit.ev[1] < 0.001 * lineFit.ev[2], 'collinear points have degenerate eigenvalue ratio');

  const clickPr = attach.projectCam(cams[0], [0, 0, 12.0], f, cx, cy, 0);
  const planeTgt = attach.pickTarget(solve, clickPr.u, clickPr.v, 0);
  assert.strictEqual(planeTgt.kind, 'plane');
  assert(planeTgt.inliers >= 6, `expected >=6 tight wall inliers, got ${planeTgt.inliers}`);
  approx(Math.abs(planeTgt.normal[2]), 1.0, 0.05, 'wall normal aligned with Z despite z=17 distractors');

  const areaTgt = attach.pickTarget(solve, clickPr.u, clickPr.v, 0, { ptUse: 'area' });
  assert.strictEqual(areaTgt.kind, 'plane');
  assert(areaTgt.inliers >= 20, `expected >=20 area wall inliers excluding z=17 distractors, got ${areaTgt.inliers}`);

  // targetAtDepth agrees within 35% -> preserves 3D plane + sets depthChecked
  const kept = attach.targetAtDepth(solve, clickPr.u, clickPr.v, 0, 12.4, { prevTarget: planeTgt });
  assert.strictEqual(kept.kind, 'plane', 'agreeing depth (<35%) preserves fitted 3D plane');
  assert.strictEqual(kept.depthChecked, true, 'sets depthChecked=true');

  // targetAtDepth disagrees >35% -> falls back to exact optical-flow depth target
  const overridden = attach.targetAtDepth(solve, clickPr.u, clickPr.v, 0, 5.0, { prevTarget: planeTgt, depthMeasured: 5.0 });
  assert.strictEqual(overridden.kind, 'point', 'disagreeing depth (>35%) switches to depth target');
  approx(overridden.z, 5.0, 1e-6, 'updated depth z=5.0');

  // 3D Horizon clipping + offscreen sweep when camera moves past box
  const trWall = attach.buildTrack(planeTgt, solve, { size: 45, smooth: 0 });
  assert(Array.isArray(trWall.Cc) && Array.isArray(trWall.C3) && trWall.C3.length === 4, 'buildTrack exposes 3D Cc and C3');
  const pBox = logic.makePlaneKeysBox(trWall, solve, { seqW: 1920, seqH: 1080 });
  assert.strictEqual(pBox.keys.length, nFrames);
  assert(pBox.keys.every((k) => k.c.length === 8 && k.c.every(Number.isFinite)), 'all Corner Pin keys finite after clipping/sweep');

  // 3D Text tracks camera roll (~0.25 rad = 14.3 deg)
  const textRes = logic.makeTextKeys(trWall, solve, { seqW: 1920, seqH: 1080 });
  assert(Math.abs(textRes.keys[nFrames - 1].rot) > 8, `text tracks 3D camera roll, got rot=${textRes.keys[nFrames - 1].rot}`);
});

test('sfm: 3-tier frame bridging recovers pose across sparse 3D track gap', () => {
  const W = 960, H = 540, f = 800, cx = W / 2, cy = H / 2;
  const nFrames = 26;
  const worldPts = [];
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 6; c++) {
      worldPts.push([-3 + c * 1.2, -2 + r * 0.9, 10 + ((r + c) % 3) * 0.6]);
    }
  }
  const trueCams = [];
  for (let fr = 0; fr < nFrames; fr++) {
    const t = fr / (nFrames - 1);
    const R = linalg.expSO3([0.03 * Math.sin(t * Math.PI), 0.16 * t, 0.02 * t]);
    const C = [2.2 * t, -0.25 * Math.sin(t * Math.PI), 0.9 * t];
    trueCams.push({ R, t: linalg.scale3(linalg.mat3Vec(R, C), -1) });
  }
  // Full tracks plus short gap tracks around frames 10..20
  const tracks = worldPts.map((X, idx) => {
    const start = idx >= 22 ? 8 : 0;
    const end = idx >= 22 ? nFrames - 1 : (idx >= 18 ? 14 : nFrames - 1);
    const len = end - start + 1;
    const pts = new Float32Array(len * 2);
    for (let k = 0; k < len; k++) {
      const pr = projectPoint(trueCams[start + k], X, f, cx, cy, 0);
      pts[k * 2] = pr.u;
      pts[k * 2 + 1] = pr.v;
    }
    return { id: idx + 1, start, len, pts };
  });

  const solve = solveFast(tracks, W, H, { frames: nFrames, fov: 60 });
  assert.strictEqual(solve.ok, true);
  assert.strictEqual(solve.cams.filter(Boolean).length, nFrames, 'all 26 frames registered');
  assert(solve.stats.rms < 0.75, `expected rms < 0.75 px, got ${solve.stats.rms}`);
});

test('host.jsx: OT_nativeSize XMP image tags, OT_layerKind nested seq, and OT_listLayers overlap detection', () => {
  const jsxCode = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'host', 'host.jsx'), 'utf8');
  const sandbox = { app: { version: '24.0.0', project: null } };
  vm.runInNewContext(jsxCode, sandbox);

  const bgClip = {
    nodeId: 'bg-0',
    name: 'BG.mp4',
    start: { seconds: 2.0 },
    end: { seconds: 10.0 },
    inPoint: { seconds: 0 },
    components: { numItems: 0 },
    projectItem: { getMediaPath: () => 'C:\\media\\BG.mp4', getProjectMetadata: () => '<VideoInfo>1920 x 1080</VideoInfo>' },
  };
  const jpgPhoto = {
    nodeId: 'ph-1',
    name: 'poster.jpg',
    start: { seconds: 3.0 },
    end: { seconds: 8.0 },
    inPoint: { seconds: 0 },
    components: { numItems: 0 },
    projectItem: {
      getMediaPath: () => 'C:\\media\\poster.jpg',
      getProjectMetadata: () => '<tiff:ImageWidth>4000</tiff:ImageWidth><tiff:ImageLength>3000</tiff:ImageLength>',
    },
  };
  const exifPng = {
    components: { numItems: 0 },
    projectItem: {
      getMediaPath: () => 'C:\\media\\badge.png',
      getProjectMetadata: () => '<exif:PixelXDimension>1200</exif:PixelXDimension><exif:PixelYDimension>800</exif:PixelYDimension>',
    },
  };
  const stDimClip = {
    components: { numItems: 0 },
    projectItem: {
      getMediaPath: () => 'C:\\media\\sticker.webp',
      getProjectMetadata: () => '<stDim:w>640</stDim:w><stDim:h>480</stDim:h>',
    },
  };
  const nestSeq = {
    name: 'Nested Comp',
    components: { numItems: 0 },
    projectItem: { isSequence: () => true, getMediaPath: () => '' },
  };

  assert.deepStrictEqual(Array.from(sandbox.OT_nativeSize(jpgPhoto)), [4000, 3000]);
  assert.deepStrictEqual(Array.from(sandbox.OT_nativeSize(exifPng)), [1200, 800]);
  assert.deepStrictEqual(Array.from(sandbox.OT_nativeSize(stDimClip)), [640, 480]);
  assert.strictEqual(sandbox.OT_layerKind(jpgPhoto), 'graphic');
  assert.strictEqual(sandbox.OT_layerKind(nestSeq), 'video');

  sandbox.app.project = {
    activeSequence: {
      timebase: String(254016000000 / 30),
      frameSizeHorizontal: 1920,
      frameSizeVertical: 1080,
      videoTracks: {
        numTracks: 2,
        0: { clips: { numItems: 1, 0: bgClip } },
        1: { clips: { numItems: 1, 0: jpgPhoto } },
      },
    },
  };

  const listed = JSON.parse(sandbox.OT_listLayers(0, 0));
  assert.strictEqual(listed.ok, true);
  assert.strictEqual(listed.layers.length, 1);
  assert.strictEqual(listed.layers[0].name, 'poster.jpg');
  assert.strictEqual(listed.layers[0].above, true);
});

test('logic.js: makePointKeysBox & makeTextKeys inverse-transform scaled/offset content via motion into anchor', () => {
  const solve = {
    ok: true,
    width: 1920,
    height: 1080,
    frames: 3,
    f: 1200,
    cx: 960,
    cy: 540,
    fps: 30,
  };
  const tr = {
    refFrame: 0,
    frames: [
      { frame: 0, valid: true, cx: 1400, cy: 400, scale: 100, rot: 0, corners: [[1300, 350, 10], [1500, 350, 10], [1500, 450, 10], [1300, 450, 10]] },
      { frame: 1, valid: true, cx: 1420, cy: 410, scale: 105, rot: 5, corners: [[1315, 358, 10], [1525, 368, 10], [1515, 468, 10], [1305, 458, 10]] },
      { frame: 2, valid: true, cx: 1440, cy: 420, scale: 110, rot: 10, corners: [[1330, 366, 10], [1550, 386, 10], [1530, 486, 10], [1310, 466, 10]] },
    ],
  };

  // Text layer scaled 50% and positioned at [1100, 500]; rendered text sits centered at [1100 + 25, 500 - 50] = [1125, 450], width 100px
  // Unscaled content width = 200px; box width = 200px -> scale should stay 100%; anchor = [960 + 50, 540 - 100] = [1010, 440]
  const res = logic.makePointKeysBox(tr, solve, {
    seqW: 1920,
    seqH: 1080,
    content: [1075, 420, 1175, 480],
    motion: { pos: [1100, 500], scale: 50, rot: 0, anchor: [960, 540] },
  });
  approx(res.anchor[0], 1010, 1e-4, 'inverse motion x restores local text anchor');
  approx(res.anchor[1], 440, 1e-4, 'inverse motion y restores local text anchor');
  approx(res.keys[0].scale, 100, 1e-4, 'scale uses unscaled layer width instead of scaled width');
  approx(res.keys[0].pos[0], 1400, 1e-4);
  approx(res.keys[0].pos[1], 400, 1e-4);
});

test('Track 3D UI: 9:16 portrait canvas sizing & responsive CSS avoid wide stretching', () => {
  const css = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'css', 'style.css'), 'utf8');
  const panelSrc = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'js', 'panel.js'), 'utf8');
  const videoSrc = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'engine', 'video.js'), 'utf8');
  assert(!/\.view-canvas-box\s*\{[^}]*aspect-ratio\s*:\s*16\s*\/\s*9/i.test(css), '.view-canvas-box must not force 16/9');
  assert(/#view\.is-portrait/.test(css), 'style.css has #view.is-portrait height rule');
  assert(/canvas\.style\.aspectRatio\s*=\s*`\$\{sw\}\s*\/\s*\$\{sh\}`/.test(panelSrc), 'enterPlaceScreen sets canvas aspect ratio from solve');
  assert(/swapAxes\s*=\s*Math\.round\(rotDeg\)\s*%\s*180\s*===\s*90/.test(videoSrc), 'probeSize respects 90-degree rotation metadata');
});

test('logic.js & host.jsx: 1-stage sub-content homography avoids Stage-1 buffer blowup & stays well under 30000px', () => {
  const solve = { ok: true, width: 540, height: 960, frames: 3, f: 900, cx: 270, cy: 480, fps: 30 };
  const tr = {
    refFrame: 0,
    frames: [
      { frame: 0, valid: true, cx: 270, cy: 480, corners: [[180, 400, 10], [360, 400, 10], [360, 560, 10], [180, 560, 10]] },
      { frame: 1, valid: true, cx: 280, cy: 490, corners: [[190, 410, 10], [370, 410, 10], [370, 570, 10], [190, 570, 10]] },
      { frame: 2, valid: true, cx: 290, cy: 500, corners: [[200, 420, 10], [380, 420, 10], [380, 580, 10], [200, 580, 10]] },
    ],
  };

  // Sub-region [440..640, 860..1060] inside a 1080x1920 9:16 layer -> should resolve in 1 stage (c1 === null) without blowing up to >20000px
  const res = logic.makePlaneKeysBox(tr, solve, {
    seqW: 1080,
    seqH: 1920,
    nw: 1080,
    nh: 1920,
    content: [440, 860, 640, 1060],
  });
  assert.strictEqual(res.c1, null, 'sub-content within bounds uses 1-stage Corner Pin');
  assert(res.keys.every((k) => {
    const xs = [k.c[0], k.c[2], k.c[4], k.c[6]];
    const ys = [k.c[1], k.c[3], k.c[5], k.c[7]];
    return Math.max(...xs) - Math.min(...xs) < 15000 && Math.max(...ys) - Math.min(...ys) < 15000;
  }), 'Corner Pin buffer span remains well under Premiere 30000px limit');

  // Verify H mapping: sub-box [440, 860] -> target corner [360, 800] (frame 0 corners * 2x)
  const k0 = res.keys[0].c;
  const H = logic.homography(
    [[0, 0], [1080, 0], [1080, 1920], [0, 1920]],
    [[k0[0], k0[1]], [k0[2], k0[3]], [k0[4], k0[5]], [k0[6], k0[7]]]
  );
  const pTL = logic.hApply(H, 440, 860);
  const pBR = logic.hApply(H, 640, 1060);
  approx(pTL[0], 360, 1e-3);
  approx(pTL[1], 800, 1e-3);
  approx(pBR[0], 720, 1e-3);
  approx(pBR[1], 1120, 1e-3);

  // XMP fallback when getProjectMetadata is empty
  const jsxCode = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'host', 'host.jsx'), 'utf8');
  const sandbox = { app: { version: '24.0.0', project: null } };
  vm.runInNewContext(jsxCode, sandbox);
  const xmpOnlyClip = {
    components: { numItems: 0 },
    projectItem: {
      getProjectMetadata: () => '<xmp/>',
      getXMPMetadata: () => '<exif:PixelXDimension>2160</exif:PixelXDimension><exif:PixelYDimension>3840</exif:PixelYDimension>',
    },
  };
  assert.deepStrictEqual(Array.from(sandbox.OT_nativeSize(xmpOnlyClip)), [2160, 3840]);
});

test('Track 3D UI: targets can be removed, use compact pills, and cancel button matches monochrome theme', () => {
  const htmlSrc = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'index.html'), 'utf8');
  const panelSrc = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'js', 'panel.js'), 'utf8');
  const studio3 = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'css', 'studio3.css'), 'utf8');
  assert(/function removeTargetSlot\(idx\)/.test(panelSrc), 'removeTargetSlot exists');
  assert(/className\s*=\s*'ttab-x'/.test(panelSrc), 'target tabs render inline remove button when multiple exist');
  assert(/#app #targetsBar \.ttab\s*\{[^}]*height:\s*22px/i.test(studio3), 'target pills sized compactly (22px)');
  assert(/id="btnCancelWork"\s+class="lg-btn-secondary"/.test(htmlSrc), 'Track 3D cancel button uses monochrome secondary style');
  assert(/function cancelAnalysis\(\)/.test(panelSrc) && /btnCancelWork.*onclick\s*=\s*cancelAnalysis/.test(panelSrc), 'cancelAnalysis wired to btnCancelWork');
});

test('attach & Track 3D UI: moveBasis matches nudge translation even when rotated & hitTest uses shaft distance + axis cursor', () => {
  const solve = {
    ok: true,
    width: 640,
    height: 360,
    frames: 2,
    f: 600,
    cx: 320,
    cy: 180,
    cams: [
      { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] },
      { R: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0.1, 0, 0] },
    ],
  };
  const tgt = {
    kind: 'plane',
    refFrame: 0,
    origin: [0, 0, 10],
    u: [1, 0, 0],
    v: [0, 1, 0],
    normal: [0, 0, -1],
    z: 10,
  };
  const tr0 = attach.buildTrack(tgt, solve, { dx: 0, dy: 0, dz: 0, rx: 25, ry: -20, spin: 45 });
  const trY = attach.buildTrack(tgt, solve, { dx: 0, dy: 1.5, dz: 0, rx: 25, ry: -20, spin: 45 });
  const step = [
    trY.worldOrigin[0] - tr0.worldOrigin[0],
    trY.worldOrigin[1] - tr0.worldOrigin[1],
    trY.worldOrigin[2] - tr0.worldOrigin[2],
  ];
  approx(step[0], tr0.moveBasis.v[0] * 1.5, 1e-6, 'dy shift follows moveBasis.v X');
  approx(step[1], tr0.moveBasis.v[1] * 1.5, 1e-6, 'dy shift follows moveBasis.v Y');
  approx(step[2], tr0.moveBasis.v[2] * 1.5, 1e-6, 'dy shift follows moveBasis.v Z');

  const panelSrc = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'js', 'panel.js'), 'utf8');
  assert(/function distToSeg2D/.test(panelSrc) && /function makeAxisCursor/.test(panelSrc), 'shaft hit detection & custom axis cursor present');
  assert(/planeInv/.test(panelSrc), 'free/move box drag uses 3D surface Jacobian');
});

test('Safe Transform & Auto-update: places Transform before Corner Pin, preserves user offsets across re-attach, and spin works in keep mode', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ot-safetr-'));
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
    const opComp = { displayName: 'Opacity', properties: { numItems: 1, 0: makeParam('Opacity', 100) } };
    const comps = [moComp, opComp];
    comps.push = function () {
      for (let i = 0; i < arguments.length; i++) { comps[comps.length] = arguments[i]; comps.numItems = comps.length; }
    };
    const clipObj = {
      name: 'Overlay.png',
      start: { seconds: 0 },
      end: { seconds: 2 },
      inPoint: { seconds: 0 },
      components: {
        get numItems() { return comps.length; },
        0: moComp,
        1: opComp,
      },
      projectItem: { getProjectMetadata: () => '<VideoInfo>1920 x 1080</VideoInfo>' },
    };
    const sandbox = {
      app: {
        version: '24.0.0',
        enableQE: () => {},
        project: {
          activeSequence: {
            timebase: String(254016000000 / 30),
            frameSizeHorizontal: 1920,
            frameSizeVertical: 1080,
            videoTracks: { numTracks: 1, 0: { clips: { numItems: 1, 0: clipObj } } },
          },
        },
      },
      qe: {
        project: {
          getVideoEffectByName: (n) => ({ name: n }),
          getActiveSequence: () => ({
            getVideoTrackAt: () => ({
              numItems: 1,
              getItemAt: () => ({
                name: 'Overlay.png',
                start: { secs: 0 },
                addVideoEffect: (fx) => {
                  const idx = comps.length;
                  let nc;
                  if (fx.name === 'Transform') {
                    nc = {
                      displayName: 'Transform',
                      properties: {
                        numItems: 6,
                        0: makeParam('Position', [0.5, 0.5]),
                        1: makeParam('Anchor Point', [0.5, 0.5]),
                        2: makeParam('Scale Height', 1),
                        3: makeParam('Scale Width', 1),
                        4: makeParam('Rotation', 0),
                        5: makeParam('Uniform Scale', true),
                      },
                    };
                  } else {
                    nc = {
                      displayName: 'Corner Pin',
                      properties: {
                        numItems: 4,
                        0: makeParam('Upper Left', [0, 0]),
                        1: makeParam('Upper Right', [1, 0]),
                        2: makeParam('Lower Right', [1, 1]),
                        3: makeParam('Lower Left', [0, 1]),
                      },
                    };
                  }
                  comps[idx] = nc;
                  clipObj.components[idx] = nc;
                },
              }),
            }),
          }),
        },
      },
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
      Folder: { temp: { fsName: tmpDir } },
    };
    vm.runInNewContext(jsxCode, sandbox);

    const pPath = path.join(tmpDir, 'payload.json');
    fs.writeFileSync(pPath, JSON.stringify({
      track: 0, clip: 0, mode: 'plane', safeTransform: true, transformAnchor: [480, 270],
      nw: 1920, nh: 1080, seq: { w: 1920, h: 1080 }, opOwn: true, opBase: 100,
      keys: [{ t: 0, c: [100, 100, 1820, 100, 1820, 980, 100, 980], op: 100 }],
    }));

    const r1 = JSON.parse(sandbox.OT_applyPlane(pPath));
    assert.strictEqual(r1.ok, true);
    assert.strictEqual(r1.hasSafeTransform, true, 'Safe Transform added before Corner Pin');
    assert.strictEqual(comps[2].displayName, 'Transform');
    assert.strictEqual(comps[3].displayName, 'Corner Pin');
    approx(comps[2].properties[0].getValue()[0], 0.25, 1e-4, 'Transform centered on graphic anchor');
    approx(comps[2].properties[2].getValue(), 1, 1e-4, 'Transform Scale Height keeps native 1.0 (100%) instead of 100x blow-up');
    approx(comps[2].properties[3].getValue(), 1, 1e-4, 'Transform Scale Width keeps native 1.0 (100%)');

    // User manually moves/scales/rotates Transform inside Premiere
    comps[2].properties[0].setValue([0.65, 0.35]);
    comps[2].properties[2].setValue(1.35);
    comps[2].properties[4].setValue(22);
    const st = JSON.parse(sandbox.OT_tetherState(0, 0));
    assert.strictEqual(st.hasSafeTransform, true);
    assert.strictEqual(st.transformDirty, true);

    // Fast live Auto-update re-attach preserves user's Transform edits & updates Corner Pin cleanly
    fs.writeFileSync(pPath, JSON.stringify({
      track: 0, clip: 0, mode: 'plane', fast: true, safeTransform: true, transformAnchor: [480, 270],
      nw: 1920, nh: 1080, seq: { w: 1920, h: 1080 }, opOwn: true, opBase: 100,
      keys: [
        { t: 0, c: [120, 120, 1800, 120, 1800, 960, 120, 960], op: 100 },
        { t: 0.5, c: [140, 140, 1820, 140, 1820, 980, 140, 980], op: 100 },
      ],
    }));
    const r2 = JSON.parse(sandbox.OT_applyPlane(pPath));
    assert.strictEqual(r2.ok, true);
    approx(comps[2].properties[0].getValue()[0], 0.65, 1e-4, 'Transform X preserved across fast re-attach');
    approx(comps[2].properties[2].getValue(), 1.35, 1e-4, 'Transform Scale Height preserved across fast re-attach');
    approx(comps[2].properties[4].getValue(), 22, 1e-4, 'Transform rotation preserved across fast re-attach');
    assert.strictEqual(comps[3].properties[0].getKeys().length, 2, 'Fast Corner Pin re-attach writes updated keys');

    // OT_clear resets Transform back to neutral native units (Scale = 1.0, Rotation = 0)
    sandbox.OT_clear(0, 0);
    approx(comps[2].properties[2].getValue(), 1, 1e-4, 'OT_clear resets Transform Scale Height to 1.0');
    approx(comps[2].properties[4].getValue(), 0, 1e-4, 'OT_clear resets Transform rotation');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  // thinKeys keeps accuracy and visibility transitions while pruning linear runs
  const linKeys = [];
  for (let i = 0; i <= 20; i++) {
    linKeys.push({
      t: i / 30,
      c: [100 + i * 5, 200, 300 + i * 5, 200, 300 + i * 5, 400, 100 + i * 5, 400],
      op: i >= 12 ? 0 : 100,
      hide: i >= 12,
    });
  }
  const thinnedLin = logic.thinKeys(linKeys, 0.25);
  assert(thinnedLin.length <= 5, `Linear run with visibility step thins cleanly (${thinnedLin.length})`);
  assert.strictEqual(thinnedLin[0].t, linKeys[0].t);
  assert.strictEqual(thinnedLin[thinnedLin.length - 1].t, linKeys[20].t);
  assert(thinnedLin.some((k) => k.hide === false && Math.abs(k.t - 11 / 30) < 1e-6), 'Last visible key kept');
  assert(thinnedLin.some((k) => k.hide === true && Math.abs(k.t - 12 / 30) < 1e-6), 'First hidden key kept');

  const curveKeys = [];
  for (let i = 0; i <= 20; i++) {
    const bump = Math.sin((i / 20) * Math.PI) * 18;
    curveKeys.push({ t: i / 30, pos: [500 + i * 3, 500 + bump], scale: 100, rot: 0, op: 100 });
  }
  const thinnedCurve = logic.thinKeys(curveKeys, 0.25);
  assert(thinnedCurve.length > 4 && thinnedCurve.length < curveKeys.length, 'Curved motion keeps intermediate keys');

  // makePointKeysKeep respects spin offset
  const solve = { ok: true, width: 1920, height: 1080, frames: 2, f: 1200, cx: 960, cy: 540, fps: 30 };
  const tr = {
    refFrame: 0,
    frames: [
      { frame: 0, valid: true, cx: 960, cy: 540, scale: 100, rot: 0 },
      { frame: 1, valid: true, cx: 970, cy: 540, scale: 100, rot: 3 },
    ],
  };
  const keepRes = logic.makePointKeysKeep(tr, solve, { seqW: 1920, seqH: 1080, spin: 25 });
  approx(keepRes.keys[0].rot, 25, 1e-6);
  approx(keepRes.keys[1].rot, 28, 1e-6);

  const panelSrc = fs.readFileSync(path.join(__dirname, '..', 'plugin', 'js', 'panel.js'), 'utf8');
  assert(/scheduleLiveUpdate/.test(panelSrc) && /safeTransform/.test(panelSrc), 'Auto-update & Safe Transform wired');
  assert(/attachCache/.test(panelSrc) && /thinKeys/.test(panelSrc) && /opts\.fast === true/.test(panelSrc), 'Fast Auto-update path wired in panel.js');
  assert(!/pollPremiere\(false\)/.test(panelSrc), 'Track 3D must not auto-load clips via pollPremiere(false)');
});

console.log(`\nTotal passed: ${passed}`);
