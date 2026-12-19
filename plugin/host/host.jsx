/* openTracker ExtendScript Host Bridge for Adobe Premiere Pro (ES3) */

function OT_esc(s) {
  return String(s)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(/\t/g, '\\t');
}

function OT_stringify(v) {
  if (v === null || v === undefined) return 'null';
  var t = typeof v;
  if (t === 'number') return isFinite(v) ? String(v) : 'null';
  if (t === 'boolean') return v ? 'true' : 'false';
  if (t === 'string') return '"' + OT_esc(v) + '"';
  if (v instanceof Array) {
    var arr = [];
    for (var i = 0; i < v.length; i++) arr.push(OT_stringify(v[i]));
    return '[' + arr.join(',') + ']';
  }
  var parts = [];
  for (var k in v) {
    if (v.hasOwnProperty(k) && v[k] !== undefined && typeof v[k] !== 'function') {
      parts.push('"' + OT_esc(k) + '":' + OT_stringify(v[k]));
    }
  }
  return '{' + parts.join(',') + '}';
}

function OT_parse(txt) {
  return eval('(' + txt + ')');
}

function OT_readFile(p) {
  var f = new File(p);
  if (!f.exists) return null;
  f.encoding = 'UTF-8';
  if (!f.open('r')) return null;
  var s = f.read();
  f.close();
  return s;
}

function OT_writeFile(p, text) {
  var f = new File(p);
  if (f.parent && !f.parent.exists) f.parent.create();
  f.encoding = 'UTF-8';
  if (!f.open('w')) return false;
  var ok = f.write(text);
  f.close();
  return ok;
}

function OT_res(obj) {
  return OT_stringify(obj);
}

function OT_ping() {
  return OT_res({ ok: true, host: 'PPRO', appVersion: app.version });
}

function OT_fpsFromSeq(seq) {
  try {
    var tb = parseFloat(seq.timebase);
    if (tb > 0) return 254016000000 / tb;
  } catch (e1) {}
  try {
    var st = seq.getSettings();
    if (st && st.videoFrameRate && st.videoFrameRate.seconds > 0) {
      return 1 / st.videoFrameRate.seconds;
    }
  } catch (e2) {}
  return 30;
}

function OT_seqInfo(seq) {
  var st = null;
  try { st = seq.getSettings(); } catch (e) {}
  var w = (st && st.videoFrameWidth) ? st.videoFrameWidth : parseInt(seq.frameSizeHorizontal, 10) || 1920;
  var h = (st && st.videoFrameHeight) ? st.videoFrameHeight : parseInt(seq.frameSizeVertical, 10) || 1080;
  return { w: w, h: h, fps: OT_fpsFromSeq(seq) };
}

function OT_clipAt(trackIdx, clipIdx) {
  var seq = app.project ? app.project.activeSequence : null;
  if (!seq) return { err: 'No active sequence.' };
  if (trackIdx < 0 || trackIdx >= seq.videoTracks.numTracks) return { err: 'Track index out of range.' };
  var tr = seq.videoTracks[trackIdx];
  if (clipIdx < 0 || clipIdx >= tr.clips.numItems) return { err: 'Clip index out of range.' };
  return { seq: seq, track: tr, clip: tr.clips[clipIdx] };
}

function OT_innerSourceInfo(item, depth) {
  if (!item || (depth || 0) > 6) return null;
  var pi = null;
  try { pi = item.projectItem; } catch (e0) { return null; }
  if (!pi) return null;
  try {
    var mp = pi.getMediaPath();
    if (mp && mp.length > 0) {
      return {
        mediaPath: mp,
        inSec: item.inPoint ? item.inPoint.seconds : 0,
        outSec: item.outPoint ? item.outPoint.seconds : 0
      };
    }
  } catch (e1) {}

  try {
    var ns = null;
    var seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) {
      var s = seqs[i];
      try {
        if (s.projectItem && s.projectItem.nodeId && pi.nodeId && s.projectItem.nodeId === pi.nodeId) {
          ns = s;
          break;
        }
      } catch (e2) {}
    }
    if (!ns) {
      for (var j = 0; j < seqs.numSequences; j++) {
        if (seqs[j].name === pi.name || seqs[j].name === item.name) {
          ns = seqs[j];
          break;
        }
      }
    }
    if (!ns) return null;
    var a = item.inPoint ? item.inPoint.seconds : 0;
    var b = item.outPoint ? item.outPoint.seconds : 1e9;
    for (var t = 0; t < ns.videoTracks.numTracks; t++) {
      var vt = ns.videoTracks[t];
      for (var c = 0; c < vt.clips.numItems; c++) {
        var cl = vt.clips[c];
        if (cl.end.seconds <= a || cl.start.seconds >= b) continue;
        var sub = OT_innerSourceInfo(cl, (depth || 0) + 1);
        if (sub && sub.mediaPath) {
          var subIn = sub.inSec + Math.max(0, a - cl.start.seconds);
          var subOut = sub.inSec + Math.min(cl.end.seconds, b) - cl.start.seconds;
          return { mediaPath: sub.mediaPath, inSec: subIn, outSec: subOut };
        }
      }
    }
  } catch (e3) {}
  return null;
}

function OT_innerSource(projItem, depth) {
  if (!projItem || (depth || 0) > 6) return '';
  try {
    var mp = projItem.getMediaPath();
    if (mp && mp.length > 0) return mp;
  } catch (e) {}
  try {
    var seqs = app.project.sequences;
    for (var i = 0; i < seqs.numSequences; i++) {
      if (seqs[i].projectItem && seqs[i].projectItem.nodeId === projItem.nodeId) {
        var s = seqs[i];
        for (var t = 0; t < s.videoTracks.numTracks; t++) {
          var vt = s.videoTracks[t];
          for (var c = 0; c < vt.clips.numItems; c++) {
            var inner = OT_innerSource(vt.clips[c].projectItem, (depth || 0) + 1);
            if (inner) return inner;
          }
        }
      }
    }
  } catch (e2) {}
  return '';
}

function OT_identity2D(seq, cl) {
  return [seq.sequenceID, cl.nodeId, cl.projectItem ? cl.projectItem.nodeId : '', cl.start.ticks || cl.start.seconds, cl.end.ticks || cl.end.seconds, cl.inPoint ? (cl.inPoint.ticks || cl.inPoint.seconds) : 0].join('|');
}
function OT_getSelection(allowPlayhead, previousIdentity) {
  var seq = app.project ? app.project.activeSequence : null;
  if (!seq) return OT_res({ ok: true, none: true, error: 'Open a sequence in Premiere Pro.' });

  var sel = seq.getSelection ? seq.getSelection() : [];
  var si = OT_seqInfo(seq);

  var found = null, previous = null;
  // Load Clip can be clicked with the old source still selected.
  // Prefer another selected timeline instance, even if it uses the same media.
  function selectedVideo(track,index,item) {
    var candidate = {track:track,clip:index,item:item};
    if (previousIdentity && OT_identity2D(seq,item) === previousIdentity) previous = candidate;
    else found = candidate;
  }
  // Pass 1: native TrackItem.isSelected() across all video tracks
  for (var t = 0; t < seq.videoTracks.numTracks && !found; t++) {
    var vt = seq.videoTracks[t];
    for (var c = 0; c < vt.clips.numItems; c++) {
      var cl = vt.clips[c];
      try {
        if (cl.isSelected && cl.isSelected()) {
          selectedVideo(t,c,cl);
          if (found) break;
        }
      } catch (eSel) {}
    }
  }

  // Pass 2: match ANY item in seq.getSelection() (handles linked audio/video & older builds)
  if (!found && sel && sel.length > 0) {
    for (var t2 = 0; t2 < seq.videoTracks.numTracks && !found; t2++) {
      var vt2 = seq.videoTracks[t2];
      for (var c2 = 0; c2 < vt2.clips.numItems && !found; c2++) {
        var cl2 = vt2.clips[c2];
        for (var sIdx = 0; sIdx < sel.length; sIdx++) {
          var sItem = sel[sIdx];
          if (!sItem) continue;
          try {
            if (cl2 === sItem || (cl2.nodeId && sItem.nodeId && cl2.nodeId === sItem.nodeId)) {
              selectedVideo(t2,c2,cl2);
              break;
            }
            if (sItem.start && cl2.start && Math.abs(cl2.start.seconds - sItem.start.seconds) < 0.01 && cl2.name === sItem.name) {
              selectedVideo(t2,c2,cl2);
              break;
            }
          } catch (eId) {}
        }
      }
    }
  }

  if (!found) found = previous;
  // Pass 3: optional playhead fallback when user explicitly clicks Load Clip / Refresh
  var fromPlayhead = false;
  if (!found && allowPlayhead && seq.getPlayerPosition) {
    try {
      var phSec = seq.getPlayerPosition().seconds;
      for (var tp = seq.videoTracks.numTracks - 1; tp >= 0 && !found; tp--) {
        var vtp = seq.videoTracks[tp];
        for (var cp = 0; cp < vtp.clips.numItems; cp++) {
          var clp = vtp.clips[cp];
          if (clp.start && clp.end && phSec >= clp.start.seconds - 0.01 && phSec <= clp.end.seconds + 0.01) {
            found = { track: tp, clip: cp, item: clp };
            fromPlayhead = true;
            break;
          }
        }
      }
    } catch (ePh) {}
  }

  if (!found) {
    return OT_res({ ok: true, none: true, seqW: si.w, seqH: si.h, fps: si.fps });
  }

  var clItem = found.item;
  var startSec = clItem.start ? clItem.start.seconds : 0;
  var endSec = clItem.end ? clItem.end.seconds : 0;
  var inSec = clItem.inPoint ? clItem.inPoint.seconds : 0;
  var durSec = Math.max(0, endSec - startSec);
  var srcInfo = OT_innerSourceInfo(clItem, 0);
  var mediaPath = srcInfo ? srcInfo.mediaPath : '';
  var srcInSec = srcInfo ? srcInfo.inSec : inSec;

  return OT_res({
    ok: true,
    none: false,
    identity2D: OT_identity2D(seq, clItem),
    fromPlayhead: fromPlayhead,
    track: found.track,
    clip: found.clip,
    name: clItem.name || 'Clip',
    mediaPath: mediaPath,
    startSec: startSec,
    endSec: endSec,
    inSec: inSec,
    srcInSec: srcInSec,
    durSec: durSec,
    fps: si.fps,
    seq: { w: si.w, h: si.h, fps: si.fps }
  });
}

function OT_clipInfo(trackIdx, clipIdx) {
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return OT_res({ ok: false, error: ref.err });
  var cl = ref.clip;
  var si = OT_seqInfo(ref.seq);
  var srcInfo = OT_innerSourceInfo(cl, 0);
  return OT_res({
    ok: true,
    track: trackIdx,
    clip: clipIdx,
    name: cl.name,
    startSec: cl.start.seconds,
    endSec: cl.end.seconds,
    inSec: cl.inPoint ? cl.inPoint.seconds : 0,
    durSec: Math.max(0, cl.end.seconds - cl.start.seconds),
    fps: si.fps,
    mediaPath: srcInfo ? srcInfo.mediaPath : '',
    seq: { w: si.w, h: si.h, fps: si.fps }
  });
}

function OT_listLayers(bgTrack, bgClip, includeSelection) {
  var seq = app.project ? app.project.activeSequence : null;
  if (!seq) return OT_res({ ok: false, error: 'No active sequence.' });
  var bgRef = OT_clipAt(bgTrack, bgClip);
  var bgStart = bgRef.clip ? bgRef.clip.start.seconds : 0;
  var bgEnd = bgRef.clip ? bgRef.clip.end.seconds : 1e9;

  var layers = [];
  var selection = includeSelection && seq.getSelection ? seq.getSelection() : [];
  var sourceSelected = false;
  var nonOverlappingSelected = false;
  for (var t = 0; t < seq.videoTracks.numTracks; t++) {
    var vt = seq.videoTracks[t];
    for (var c = 0; c < vt.clips.numItems; c++) {
      var cl = vt.clips[c];
      var cs = cl.start.seconds;
      var ce = cl.end.seconds;
      var selected = false;
      if (includeSelection) {
        try { selected = !!(cl.isSelected && cl.isSelected()); } catch (eSel) {}
        for (var i = 0; !selected && selection && i < selection.length; i++) {
          var item = selection[i];
          selected = !!(item && (item === cl || (cl.nodeId && item.nodeId === cl.nodeId)));
        }
      }
      if (t === bgTrack && c === bgClip) {
        sourceSelected = selected;
        continue;
      }
      if (ce <= bgStart || cs >= bgEnd) {
        if (selected) nonOverlappingSelected = true;
        continue;
      }
      layers.push({
        track: t,
        clip: c,
        name: cl.name || ('Clip ' + (c + 1)),
        identity2D: OT_identity2D(seq, cl),
        selected: selected,
        above: t > bgTrack,
        startSec: cs,
        endSec: ce,
        inSec: cl.inPoint ? cl.inPoint.seconds : 0
      });
    }
  }
  return OT_res({ ok: true, layers: layers, sourceSelected: sourceSelected, nonOverlappingSelected: nonOverlappingSelected });
}

function OT_checkTrackingPaste(payload, ref) {
  if (payload.operation !== 'paste') return;
  if (!payload.sourceIdentity2D) throw new Error('Reload the tracked clip before pasting.');
  if (payload.sourceIdentity2D === OT_identity2D(ref.seq, ref.clip))
    throw new Error('Use Stabilize on the tracked clip. Select another clip to paste tracking.');
}

function OT_findComp(cl, nameExact) {
  for (var i = 0; i < cl.components.numItems; i++) {
    if (cl.components[i].displayName === nameExact) return cl.components[i];
  }
  return null;
}

function OT_findComps(cl, nameExact) {
  var out = [];
  for (var i = 0; i < cl.components.numItems; i++) {
    if (cl.components[i].displayName === nameExact) out.push(cl.components[i]);
  }
  return out;
}

function OT_findProp(comp, nameExact) {
  if (!comp) return null;
  for (var i = 0; i < comp.properties.numItems; i++) {
    if (comp.properties[i].displayName === nameExact) return comp.properties[i];
  }
  return null;
}

function OT_layerKind(cl) {
  try {
    var hasShape = false;
    for (var i = 0; i < cl.components.numItems; i++) {
      var dn = String(cl.components[i].displayName || '');
      var mn = '';
      try { mn = String(cl.components[i].matchName || ''); } catch (e0) {}
      if (/^Text\b/i.test(dn) || (/Text/i.test(mn) && /Graphic|ADBE/i.test(mn))) return 'text';
      if (/^(Shape|Ellipse|Rectangle|Polygon)\b/i.test(dn)) hasShape = true;
    }
    if (hasShape) return 'graphic';
    if (cl.projectItem && cl.projectItem.isSequence && cl.projectItem.isSequence()) return 'video';
    var mp = OT_innerSource(cl.projectItem, 0).toLowerCase();
    if (/\.(png|jpe?g|gif|bmp|tiff?|psd|ai|eps|svg|webp|heic|tga|exr|dpx)$/.test(mp)) return 'graphic';
    if (/\.(mp4|mov|mxf|avi|m4v|mkv|webm|r3d|braw|mts|m2ts|wmv|mpg|mpeg|3gp|ts)$/.test(mp)) return 'video';
    if (/Graphic/i.test(String(cl.name || ''))) return 'graphic';
  } catch (e2) {}
  return 'graphic';
}

function OT_extractXmpDim(meta, reW, reH) {
  var mw = reW.exec(meta);
  var mh = reH.exec(meta);
  if (mw && mw[1] && mh && mh[1]) {
    var w = parseInt(mw[1], 10);
    var h = parseInt(mh[1], 10);
    if (w > 4 && h > 4) return [w, h];
  }
  return null;
}

function OT_nativeSize(cl) {
  try {
    if (cl.projectItem) {
      var metas = [];
      if (cl.projectItem.getProjectMetadata) {
        try { metas.push(String(cl.projectItem.getProjectMetadata() || '')); } catch (eM1) {}
      }
      if (cl.projectItem.getXMPMetadata) {
        try { metas.push(String(cl.projectItem.getXMPMetadata() || '')); } catch (eM2) {}
      }
      for (var mi = 0; mi < metas.length; mi++) {
        var meta = metas[mi];
        if (!meta) continue;
        var m = /VideoInfo[^0-9]{0,120}([0-9]{2,5})\s*x\s*([0-9]{2,5})/.exec(meta);
        if (m && m[1]) return [parseInt(m[1], 10), parseInt(m[2], 10)];
        var d = OT_extractXmpDim(meta, /tiff:ImageWidth[^>]*>([0-9]{2,5})</, /tiff:Image(?:Length|Height)[^>]*>([0-9]{2,5})</) ||
          OT_extractXmpDim(meta, /tiff:ImageWidth=["']([0-9]{2,5})["']/, /tiff:Image(?:Length|Height)=["']([0-9]{2,5})["']/) ||
          OT_extractXmpDim(meta, /exif:PixelXDimension[^>]*>([0-9]{2,5})</, /exif:PixelYDimension[^>]*>([0-9]{2,5})</) ||
          OT_extractXmpDim(meta, /exif:PixelXDimension=["']([0-9]{2,5})["']/, /exif:PixelYDimension=["']([0-9]{2,5})["']/) ||
          OT_extractXmpDim(meta, /stDim:w[^>]*>([0-9]{2,5})</, /stDim:h[^>]*>([0-9]{2,5})</) ||
          OT_extractXmpDim(meta, /stDim:w=["']([0-9]{2,5})["']/, /stDim:h=["']([0-9]{2,5})["']/);
        if (d) return d;
      }
    }
  } catch (e) {}
  return [0, 0];
}

function OT_getLayerInfo(trackIdx, clipIdx) {
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return OT_res({ ok: false, error: ref.err });
  var cl = ref.clip;
  var si = OT_seqInfo(ref.seq);
  var seqW = si.w, seqH = si.h;

  var ns = OT_nativeSize(cl);
  var nw = ns[0] > 4 ? ns[0] : seqW;
  var nh = ns[1] > 4 ? ns[1] : seqH;

  var motion = OT_findComp(cl, 'Motion');
  var posProp = OT_findProp(motion, 'Position');
  var scaleProp = OT_findProp(motion, 'Scale');
  var rotProp = OT_findProp(motion, 'Rotation');
  var anchorProp = OT_findProp(motion, 'Anchor Point');

  var pos = [seqW * 0.5, seqH * 0.5];
  var scale = 100;
  var rot = 0;
  var anchor = [nw * 0.5, nh * 0.5];

  if (posProp) {
    var pv = posProp.getValue();
    if (pv && pv.length >= 2) {
      var isPx = Math.abs(pv[0]) > 2 || Math.abs(pv[1]) > 2;
      pos = isPx ? [pv[0], pv[1]] : [pv[0] * seqW, pv[1] * seqH];
    }
  }
  if (scaleProp) {
    var sv = scaleProp.getValue();
    if (typeof sv === 'number') scale = sv;
  }
  if (rotProp) {
    var rv = rotProp.getValue();
    if (typeof rv === 'number') rot = rv;
  }
  if (anchorProp) {
    var av = anchorProp.getValue();
    if (av && av.length >= 2) {
      var aPx = Math.abs(av[0]) > 2 || Math.abs(av[1]) > 2;
      anchor = aPx ? [av[0], av[1]] : [av[0] * nw, av[1] * nh];
    }
  }

  var opacityComp = OT_findComp(cl, 'Opacity');
  var opProp = OT_findProp(opacityComp, 'Opacity');
  var opBase = opProp ? Number(opProp.getValue()) : 100;
  var opKeyed = false;
  try { opKeyed = !!(opProp && opProp.isTimeVarying()); } catch (eOpK) {}
  var posKeyed = false, scKeyed = false, rotKeyed = false;
  try { posKeyed = !!(posProp && posProp.isTimeVarying()); } catch (ePK) {}
  try { scKeyed = !!(scaleProp && scaleProp.isTimeVarying()); } catch (eSK) {}
  try { rotKeyed = !!(rotProp && rotProp.isTimeVarying()); } catch (eRK) {}
  var hasMask = false;
  if (opacityComp) {
    for (var pi = 0; pi < opacityComp.properties.numItems; pi++) {
      if (String(opacityComp.properties[pi].displayName).indexOf('Mask Path') >= 0) {
        hasMask = true;
        break;
      }
    }
  }

  var cropComp = OT_findComp(cl, 'Crop');
  var crop = null;
  var cropv = [0, 0, 0, 0];
  if (cropComp) {
    var l = OT_findProp(cropComp, 'Left'), t = OT_findProp(cropComp, 'Top');
    var r = OT_findProp(cropComp, 'Right'), b = OT_findProp(cropComp, 'Bottom');
    crop = {
      l: l ? Number(l.getValue()) : 0,
      t: t ? Number(t.getValue()) : 0,
      r: r ? Number(r.getValue()) : 0,
      b: b ? Number(b.getValue()) : 0
    };
    cropv = [crop.l, crop.t, crop.r, crop.b];
  }

  var fxComp = OT_findComp(cl, 'Transform');
  var fx = null;
  if (fxComp) {
    var fxPosProp = OT_findProp(fxComp, 'Position');
    var fxAncProp = OT_findProp(fxComp, 'Anchor Point');
    var fxScProp = OT_findProp(fxComp, 'Scale') || OT_findProp(fxComp, 'Scale Height');
    var fxRotProp = OT_findProp(fxComp, 'Rotation');
    var fxp = [nw * 0.5, nh * 0.5], fxa = [nw * 0.5, nh * 0.5], fxs = 100, fxr = 0;
    if (fxPosProp) {
      var fpv = fxPosProp.getValue();
      if (fpv && fpv.length >= 2) {
        var fpx = Math.abs(fpv[0]) > 2 || Math.abs(fpv[1]) > 2;
        fxp = fpx ? [fpv[0], fpv[1]] : [fpv[0] * nw, fpv[1] * nh];
      }
    }
    if (fxAncProp) {
      var fav = fxAncProp.getValue();
      if (fav && fav.length >= 2) {
        var fax = Math.abs(fav[0]) > 2 || Math.abs(fav[1]) > 2;
        fxa = fax ? [fav[0], fav[1]] : [fav[0] * nw, fav[1] * nh];
      }
    }
    if (fxScProp) {
      var fsv = fxScProp.getValue();
      if (typeof fsv === 'number') fxs = fsv;
    }
    if (fxRotProp) {
      var frv = fxRotProp.getValue();
      if (typeof frv === 'number') fxr = frv;
    }
    fx = { pos: fxp, anchor: fxa, scale: fxs, rot: fxr };
  }

  return OT_res({
    ok: true,
    name: cl.name,
    identity2D: OT_identity2D(ref.seq, cl),
    kind: OT_layerKind(cl),
    mediaPath: OT_innerSource(cl.projectItem, 0),
    nw: ns[0],
    nh: ns[1],
    playhead: ref.seq.getPlayerPosition ? ref.seq.getPlayerPosition().seconds : 0,
    startSec: cl.start ? cl.start.seconds : 0,
    endSec: cl.end ? cl.end.seconds : 0,
    inSec: cl.inPoint ? cl.inPoint.seconds : 0,
    seq: { w: seqW, h: seqH, fps: si.fps },
    mask: hasMask,
    keyed: (posKeyed || scKeyed || rotKeyed),
    opKeyed: opKeyed,
    motion: { pos: pos, scale: scale, rot: rot, anchor: anchor, opBase: opBase, opOwn: !hasMask },
    fx: fx,
    crop: crop,
    cropv: cropv
  });
}

function OT_fastClearKeys(prop, resetVal) {
  if (!prop) return;
  try {
    if (prop.isTimeVarying && prop.isTimeVarying()) {
      prop.setTimeVarying(false);
    }
    var stillTv = false;
    try { stillTv = !!(prop.isTimeVarying && prop.isTimeVarying()); } catch (e0) {}
    if (!stillTv && prop.getKeys) {
      var rem = null;
      try { rem = prop.getKeys(); } catch (e1) {}
      if (rem && rem.length > 0) {
        OT_clearPropKeys(prop, resetVal);
        return;
      }
    } else if (stillTv) {
      OT_clearPropKeys(prop, resetVal);
      return;
    }
    if (resetVal !== undefined) prop.setValue(resetVal, true);
  } catch (e) {
    OT_clearPropKeys(prop, resetVal);
  }
}

function OT_writeKeyFast(prop, tm, tSec, val, updateUI) {
  try {
    var time = new Time();
    time.seconds = tSec;
    var a = prop.addKey(time);
    var w = prop.setValueAtKey(time, val, !!updateUI);
    if (typeof a !== 'number' || a === 0) {
      if (typeof w !== 'number' || w === 0) return;
    }
  } catch (e1) {}
  OT_addKey(prop, tSec);
  OT_setKey(prop, tSec, val);
}
function OT_tsec(k) {
  return typeof k === 'number' ? k : k.seconds;
}

function OT_addKey(prop, tSec) {
  try {
    prop.addKey(tSec);
  } catch (e) {
    var tm = new Time();
    tm.seconds = tSec;
    prop.addKey(tm.seconds);
  }
}

function OT_setKey(prop, tSec, v) {
  try {
    prop.setValueAtKey(tSec, v, false);
  } catch (e) {
    var tm = new Time();
    tm.seconds = tSec;
    prop.setValueAtKey(tm.seconds, v, false);
  }
}

function OT_writeTrackingKey(prop, seconds, value, updateUI) {
  var time = new Time();
  time.seconds = seconds;
  var added = prop.addKey(time);
  if (typeof added === 'number' && added !== 0)
    throw new Error('Premiere rejected a ' + prop.displayName + ' keyframe.');
  var written = prop.setValueAtKey(time, value, updateUI);
  if (typeof written === 'number' && written !== 0)
    throw new Error('Premiere could not set the ' + prop.displayName + ' keyframe value.');
}

function OT_clearPropKeys(prop, resetVal) {
  if (!prop) return;
  try {
    if (prop.isTimeVarying() && prop.getKeys) {
      var ks = prop.getKeys();
      if (ks) {
        for (var i = ks.length - 1; i >= 0; i--) prop.removeKey(ks[i]);
      }
    }
    prop.setTimeVarying(false);
    if (resetVal !== undefined) prop.setValue(resetVal, true);
  } catch (e) {}
}

function OT_dumpProp(prop) {
  var tv = false;
  try { tv = !!prop.isTimeVarying(); } catch (e0) {}
  var out = { name: prop.displayName, tv: tv, val: prop.getValue(), keys: [] };
  if (tv && prop.getKeys) {
    try {
      var ks = prop.getKeys();
      if (ks) {
        for (var i = 0; i < ks.length; i++) {
          var ts = OT_tsec(ks[i]);
          out.keys.push({ t: ts, v: prop.getValueAtKey(ts) });
        }
      }
    } catch (e1) {}
  }
  return out;
}

function OT_restoreProp(prop, saved) {
  if (!prop || !saved) return;
  try {
    if (prop.isTimeVarying()) prop.setTimeVarying(false);
    if (saved.tv && saved.keys && saved.keys.length > 0) {
      prop.setTimeVarying(true);
      for (var k = 0; k < saved.keys.length; k++) {
        OT_addKey(prop, saved.keys[k].t);
        OT_setKey(prop, saved.keys[k].t, saved.keys[k].v);
      }
    } else if (saved.val !== null && saved.val !== undefined) {
      prop.setValue(saved.val, true);
    }
  } catch (e) {}
}

function OT_snapshot(trackIdx, clipIdx, snapPath, identity) {
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return OT_res({ ok: false, error: ref.err });
  var cl = ref.clip;
  if (identity && identity !== OT_identity2D(ref.seq, cl)) return OT_res({ok:false,error:'Clip changed before snapshot.'});
  var data = { track: trackIdx, clip: clipIdx, motion: [], opacity: null, cornerPins: [] };
  if (identity) data.identity2D = identity;

  var motion = OT_findComp(cl, 'Motion');
  if (motion) {
    var mNames = ['Position', 'Scale', 'Rotation', 'Uniform Scale', 'Anchor Point'];
    for (var i = 0; i < mNames.length; i++) {
      var mp = OT_findProp(motion, mNames[i]);
      if (mp) data.motion.push(OT_dumpProp(mp));
    }
  }

  var opComp = OT_findComp(cl, 'Opacity');
  var opProp = OT_findProp(opComp, 'Opacity');
  if (opProp) data.opacity = OT_dumpProp(opProp);

  var cps = OT_findComps(cl, 'Corner Pin');
  for (var c = 0; c < cps.length; c++) {
    var cpProps = [];
    for (var p = 0; p < cps[c].properties.numItems; p++) {
      cpProps.push(OT_dumpProp(cps[c].properties[p]));
    }
    data.cornerPins.push(cpProps);
  }

  if (!OT_writeFile(snapPath, OT_stringify(data))) return OT_res({ok:false, error:'Unable to save the undo snapshot.'});
  return OT_res({ ok: true, snapPath: snapPath });
}

function OT_restore(snapPath) {
  var txt = OT_readFile(snapPath);
  if (!txt) return OT_res({ ok: false, error: 'Snapshot missing: ' + snapPath });
  var data = OT_parse(txt);
  var ref = OT_clipAt(data.track, data.clip);
  if (ref.err) return OT_res({ ok: false, error: ref.err });
  var cl = ref.clip;
  if (data.identity2D && data.identity2D !== OT_identity2D(ref.seq, cl)) return OT_res({ok:false,error:'The original clip has changed.'});
  if (data.blurProps) {
    var fx = OT_findComps(cl, 'Transform');
    var index = data.transformIndex == null ? 0 : data.transformIndex;
    if (fx.length !== index + 1) return OT_res({ok:false,error:'The Transform effect stack changed. Check the clip before undoing.'});
    for (var b = 0; b < data.blurProps.length; b++) {
      OT_restoreProp(OT_findProp(fx[index], data.blurProps[b].name), data.blurProps[b]);
    }
    return OT_res({ok:true});
  }

  var motion = OT_findComp(cl, 'Motion');
  if (motion && data.motion) {
    for (var i = 0; i < data.motion.length; i++) {
      OT_restoreProp(OT_findProp(motion, data.motion[i].name), data.motion[i]);
    }
  }
  if (data.opacity) {
    OT_restoreProp(OT_findProp(OT_findComp(cl, 'Opacity'), 'Opacity'), data.opacity);
  }

  var existingCps = OT_findComps(cl, 'Corner Pin');
  for (var j = 0; j < existingCps.length; j++) {
    if (j < data.cornerPins.length) {
      for (var p = 0; p < data.cornerPins[j].length; p++) {
        OT_restoreProp(OT_findProp(existingCps[j], data.cornerPins[j][p].name), data.cornerPins[j][p]);
      }
    } else {
      OT_cpNeutralComp(existingCps[j], cl, ref.seq);
    }
  }
  return OT_res({ ok: true });
}

var OT_CP_PROPS = ['Upper Left', 'Upper Right', 'Lower Right', 'Lower Left'];

function OT_cpUnits(cp) {
  var p = OT_findProp(cp, 'Lower Right');
  var q = OT_findProp(cp, 'Upper Right');
  var v = [0, 0], w = [0, 0];
  try { if (p) v = p.getValue(); } catch (e1) {}
  try { if (q) w = q.getValue(); } catch (e2) {}
  return Math.max(Math.abs(v[0]), Math.abs(v[1]), Math.abs(w[0]), Math.abs(w[1])) > 18;
}

function OT_cpNeutralComp(cp, cl, seq) {
  var si = OT_seqInfo(seq);
  var ns = OT_nativeSize(cl);
  var nw = ns[0] > 4 ? ns[0] : si.w;
  var nh = ns[1] > 4 ? ns[1] : si.h;
  var px = OT_cpUnits(cp);
  var d = px ? [0, 0, nw, 0, nw, nh, 0, nh] : [0, 0, 1, 0, 1, 1, 0, 1];
  for (var i = 0; i < OT_CP_PROPS.length; i++) {
    OT_clearPropKeys(OT_findProp(cp, OT_CP_PROPS[i]), [d[i * 2], d[i * 2 + 1]]);
  }
}

function OT_findPreTransform(cl) {
  var firstCp = cl.components.numItems;
  var tr = null;
  for (var i = 0; i < cl.components.numItems; i++) {
    var dn = String(cl.components[i].displayName || '');
    if (dn === 'Corner Pin' && i < firstCp) firstCp = i;
    if (dn === 'Transform' && !tr && i < firstCp) tr = cl.components[i];
  }
  return tr;
}

function OT_isTransformDirty(comp, lw, lh) {
  if (!comp) return false;
  var posP = OT_findProp(comp, 'Position');
  var ancP = OT_findProp(comp, 'Anchor Point');
  var scP = OT_findProp(comp, 'Scale Height') || OT_findProp(comp, 'Scale');
  var rotP = OT_findProp(comp, 'Rotation');
  var swP = OT_findProp(comp, 'Scale Width');
  try {
    if (scP) {
      var sv = Number(scP.getValue());
      if (Math.abs(sv - 1) > 0.002 && Math.abs(sv - 100) > 0.15) return true;
    }
    if (swP) {
      var swv = Number(swP.getValue());
      if (Math.abs(swv - 1) > 0.002 && Math.abs(swv - 100) > 0.15) return true;
    }
    if (rotP && Math.abs(Number(rotP.getValue())) > 0.1) return true;
    if (posP && ancP) {
      var pv = posP.getValue(), av = ancP.getValue();
      var pPx = (Math.abs(pv[0]) > 2 || Math.abs(pv[1]) > 2) ? [pv[0], pv[1]] : [pv[0] * lw, pv[1] * lh];
      var aPx = (Math.abs(av[0]) > 2 || Math.abs(av[1]) > 2) ? [av[0], av[1]] : [av[0] * lw, av[1] * lh];
      if (Math.abs(pPx[0] - aPx[0]) > 1.5 || Math.abs(pPx[1] - aPx[1]) > 1.5) return true;
    }
  } catch (eTD) {}
  return false;
}

function OT_initTransformComp(comp, lw, lh, ax, ay, resetScale) {
  if (!comp) return;
  var posP = OT_findProp(comp, 'Position');
  var ancP = OT_findProp(comp, 'Anchor Point');
  var scP = OT_findProp(comp, 'Scale Height') || OT_findProp(comp, 'Scale');
  var swP = OT_findProp(comp, 'Scale Width');
  var rotP = OT_findProp(comp, 'Rotation');
  if (resetScale) {
    if (scP) {
      var curSc = Number(scP.getValue());
      OT_fastClearKeys(scP, Math.abs(curSc) <= 12 ? 1 : 100);
    }
    if (swP) {
      var curSw = Number(swP.getValue());
      OT_fastClearKeys(swP, Math.abs(curSw) <= 12 ? 1 : 100);
    }
  }
  if (rotP) OT_fastClearKeys(rotP, 0);
  var cax = Math.max(0, Math.min(lw, ax));
  var cay = Math.max(0, Math.min(lh, ay));
  var skipCenter = Math.abs(cax / lw - 0.5) < 0.005 && Math.abs(cay / lh - 0.5) < 0.005;
  if (ancP) {
    var cav = ancP.getValue();
    var aPx = cav && cav.length >= 2 && (Math.abs(cav[0]) > 2 || Math.abs(cav[1]) > 2);
    if (!skipCenter || resetScale) OT_fastClearKeys(ancP, aPx ? [cax, cay] : [cax / lw, cay / lh]);
  }
  if (posP) {
    var cpv = posP.getValue();
    var pPx = cpv && cpv.length >= 2 && (Math.abs(cpv[0]) > 2 || Math.abs(cpv[1]) > 2);
    if (!skipCenter || resetScale) OT_fastClearKeys(posP, pPx ? [cax, cay] : [cax / lw, cay / lh]);
  }
}

function OT_ensureSafeTransform(trackIdx, clipIdx, lw, lh, ax, ay, requireBeforeCp) {
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return { ok: false, hasTransform: false };
  var cl = ref.clip;
  var existingPre = OT_findPreTransform(cl);
  if (existingPre) {
    return { ok: true, added: false, hasTransform: true, preserved: true };
  }
  if (requireBeforeCp && OT_findComps(cl, 'Corner Pin').length > 0) {
    try {
      var qRm = OT_qeTrackItem(trackIdx, clipIdx);
      if (qRm && typeof qRm.numComponents === 'number' && qRm.getComponentAt) {
        for (var qi = qRm.numComponents - 1; qi >= 0; qi--) {
          var qc = qRm.getComponentAt(qi);
          if (qc && qc.name === 'Corner Pin' && typeof qc.remove === 'function') {
            qc.remove();
          }
        }
      }
    } catch (eRm) {}
    if (OT_findComps(cl, 'Corner Pin').length > 0) {
      return { ok: true, added: false, hasTransform: false };
    }
  }
  try {
    var qItem = OT_qeTrackItem(trackIdx, clipIdx);
    var fx = qe.project.getVideoEffectByName('Transform');
    if (!qItem || !fx) return { ok: true, added: false, hasTransform: false };
    var beforeCount = OT_findComps(cl, 'Transform').length;
    qItem.addVideoEffect(fx);
    var allTr = OT_findComps(cl, 'Transform');
    if (allTr.length > beforeCount) {
      var added = allTr[allTr.length - 1];
      OT_initTransformComp(added, lw, lh, ax, ay);
      return { ok: true, added: true, hasTransform: true };
    }
  } catch (eST) {}
  return { ok: true, added: false, hasTransform: false };
}

function OT_tetherState(trackIdx, clipIdx) {
  try {
    var ref = OT_clipAt(trackIdx, clipIdx);
    if (ref.err) return OT_res({ ok: false, error: ref.err });
    var cl = ref.clip;
    var si = OT_seqInfo(ref.seq);
    var ns = OT_nativeSize(cl);
    var nw = ns[0] > 4 ? ns[0] : si.w;
    var nh = ns[1] > 4 ? ns[1] : si.h;

    var preTr = OT_findPreTransform(cl);
    var out = {
      ok: true,
      dirty: false,
      cp: 0,
      cpKeyed: false,
      cpOff: false,
      motionKeyed: false,
      hasSafeTransform: !!preTr,
      transformDirty: OT_isTransformDirty(preTr, nw, nh),
      nw: ns[0],
      nh: ns[1],
      mediaPath: OT_innerSource(cl.projectItem, 0)
    };

    var cps = OT_findComps(cl, 'Corner Pin');
    out.cp = cps.length;
    for (var j = 0; j < cps.length; j++) {
      var px = OT_cpUnits(cps[j]);
      var d = px ? [0, 0, nw, 0, nw, nh, 0, nh] : [0, 0, 1, 0, 1, 1, 0, 1];
      var tol = px ? 1.5 : 0.002;
      for (var i = 0; i < OT_CP_PROPS.length; i++) {
        var p = OT_findProp(cps[j], OT_CP_PROPS[i]);
        if (!p) continue;
        try { if (p.isTimeVarying()) out.cpKeyed = true; } catch (e1) {}
        try {
          var v = p.getValue();
          if (Math.abs(v[0] - d[i * 2]) > tol || Math.abs(v[1] - d[i * 2 + 1]) > tol) {
            out.cpOff = true;
          }
        } catch (e2) {}
      }
    }

    var mo = OT_findComp(cl, 'Motion');
    var mn = ['Position', 'Scale', 'Rotation'];
    if (mo) {
      for (var m = 0; m < mn.length; m++) {
        var mp = OT_findProp(mo, mn[m]);
        try { if (mp && mp.isTimeVarying()) out.motionKeyed = true; } catch (e3) {}
      }
    }
    out.dirty = out.cpKeyed || out.cpOff || out.motionKeyed;
    return OT_res(out);
  } catch (e) {
    return OT_res({ ok: false, error: String(e) });
  }
}

function OT_neutralize(trackIdx, clipIdx) {
  try {
    var ref = OT_clipAt(trackIdx, clipIdx);
    if (ref.err) return OT_res({ ok: false, error: ref.err });
    var cl = ref.clip;
    var si = OT_seqInfo(ref.seq);
    var ns = OT_nativeSize(cl);
    var nw = ns[0] > 4 ? ns[0] : si.w;
    var nh = ns[1] > 4 ? ns[1] : si.h;

    OT_resetAllCornerPins(trackIdx, clipIdx);
    var mo = OT_findComp(cl, 'Motion');
    var mn = ['Position', 'Scale', 'Rotation'];
    var keyed = false;
    if (mo) {
      for (var i = 0; i < mn.length; i++) {
        var mp = OT_findProp(mo, mn[i]);
        try { if (mp && mp.isTimeVarying()) keyed = true; } catch (e1) {}
      }
    }
    if (keyed) OT_resetMotion(trackIdx, clipIdx, si.w, si.h, nw, nh);
    return OT_res({ ok: true, motionReset: keyed });
  } catch (e) {
    return OT_res({ ok: false, error: String(e) });
  }
}

function OT_isMotionDirty(cl, sw, sh, nw, nh) {
  var mo = OT_findComp(cl, 'Motion');
  if (!mo) return false;
  try {
    var posP = OT_findProp(mo, 'Position');
    var scP = OT_findProp(mo, 'Scale');
    var rotP = OT_findProp(mo, 'Rotation');
    var ancP = OT_findProp(mo, 'Anchor Point');
    if (posP && posP.isTimeVarying && posP.isTimeVarying()) return true;
    if (scP && scP.isTimeVarying && scP.isTimeVarying()) return true;
    if (rotP && rotP.isTimeVarying && rotP.isTimeVarying()) return true;
    if (ancP && ancP.isTimeVarying && ancP.isTimeVarying()) return true;
    if (scP && Math.abs(Number(scP.getValue()) - 100) > 0.15) return true;
    if (rotP && Math.abs(Number(rotP.getValue())) > 0.1) return true;
    if (posP) {
      var pv = posP.getValue();
      var pPx = Math.abs(pv[0]) > 2 || Math.abs(pv[1]) > 2;
      var tx = pPx ? sw * 0.5 : 0.5, ty = pPx ? sh * 0.5 : 0.5;
      var tol = pPx ? 1.5 : 0.002;
      if (Math.abs(pv[0] - tx) > tol || Math.abs(pv[1] - ty) > tol) return true;
    }
    if (ancP) {
      var av = ancP.getValue();
      var aPx = Math.abs(av[0]) > 2 || Math.abs(av[1]) > 2;
      var lw = nw > 4 ? nw : sw, lh = nh > 4 ? nh : sh;
      var ax = aPx ? lw * 0.5 : 0.5, ay = aPx ? lh * 0.5 : 0.5;
      var atol = aPx ? 1.5 : 0.002;
      if (Math.abs(av[0] - ax) > atol || Math.abs(av[1] - ay) > atol) return true;
    }
  } catch (eMD) {
    return true;
  }
  return false;
}

function OT_resetMotion(trackIdx, clipIdx, sw, sh, nw, nh) {
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return OT_res({ ok: false, error: ref.err });
  var si = OT_seqInfo(ref.seq);
  var seqW = sw || si.w, seqH = sh || si.h;
  var lw = nw > 4 ? nw : seqW, lh = nh > 4 ? nh : seqH;
  var motion = OT_findComp(ref.clip, 'Motion');
  if (motion) {
    var posP = OT_findProp(motion, 'Position');
    var scP = OT_findProp(motion, 'Scale');
    var rotP = OT_findProp(motion, 'Rotation');
    var uniP = OT_findProp(motion, 'Uniform Scale');
    var ancP = OT_findProp(motion, 'Anchor Point');

    var curPos = posP ? posP.getValue() : [0.5, 0.5];
    var posPixels = Math.abs(curPos[0]) > 2 || Math.abs(curPos[1]) > 2;
    OT_clearPropKeys(posP, posPixels ? [seqW / 2, seqH / 2] : [0.5, 0.5]);
    OT_clearPropKeys(scP, 100);
    OT_clearPropKeys(rotP, 0);
    if (uniP) { try { uniP.setValue(true, true); } catch (eU) {} }
    if (ancP) {
      var curAnc = ancP.getValue();
      var ancPixels = Math.abs(curAnc[0]) > 2 || Math.abs(curAnc[1]) > 2;
      OT_clearPropKeys(ancP, ancPixels ? [lw / 2, lh / 2] : [0.5, 0.5]);
    }
  }
  return OT_res({ ok: true });
}

function OT_resetAllCornerPins(trackIdx, clipIdx) {
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return OT_res({ ok: false, error: ref.err });
  var cps = OT_findComps(ref.clip, 'Corner Pin');
  for (var c = 0; c < cps.length; c++) {
    OT_cpNeutralComp(cps[c], ref.clip, ref.seq);
  }
  return OT_res({ ok: true });
}

function OT_clear(trackIdx, clipIdx) {
  OT_resetMotion(trackIdx, clipIdx);
  OT_resetAllCornerPins(trackIdx, clipIdx);
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (!ref.err) {
    var si = OT_seqInfo(ref.seq);
    var ns = OT_nativeSize(ref.clip);
    var lw = ns[0] > 4 ? ns[0] : si.w;
    var lh = ns[1] > 4 ? ns[1] : si.h;
    var preTr = OT_findPreTransform(ref.clip);
    if (preTr) {
      var posP = OT_findProp(preTr, 'Position');
      var isTv = false;
      try { isTv = !!(posP && posP.isTimeVarying()); } catch (eC) {}
      if (!isTv) OT_initTransformComp(preTr, lw, lh, lw * 0.5, lh * 0.5, true);
    }
    var opProp = OT_findProp(OT_findComp(ref.clip, 'Opacity'), 'Opacity');
    OT_clearPropKeys(opProp, 100);
  }
  return OT_res({ ok: true });
}

function OT_qeTrackItem(trackIdx, clipIdx) {
  app.enableQE();
  var qSeq = qe.project.getActiveSequence();
  if (!qSeq) return null;
  var qTr = qSeq.getVideoTrackAt(trackIdx);
  if (!qTr) return null;
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return null;
  var targetSec = ref.clip.start.seconds;
  var targetName = ref.clip.name;

  for (var i = 0; i < qTr.numItems; i++) {
    var qi = qTr.getItemAt(i);
    if (!qi) continue;
    try {
      if (Math.abs(qi.start.secs - targetSec) < 0.02 && qi.name === targetName) return qi;
    } catch (e1) {}
  }
  for (var j = 0; j < qTr.numItems; j++) {
    var qj = qTr.getItemAt(j);
    if (!qj) continue;
    try {
      if (Math.abs(qj.start.secs - targetSec) < 0.5 && qj.name === targetName) return qj;
    } catch (e2) {}
  }
  return null;
}

function OT_ensureCornerPins(trackIdx, clipIdx, needed) {
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return [];
  var cl = ref.clip;
  var cps = OT_findComps(cl, 'Corner Pin');
  if (cps.length < needed) {
    var qItem = OT_qeTrackItem(trackIdx, clipIdx);
    var fx = qe.project.getVideoEffectByName('Corner Pin');
    while (cps.length < needed && qItem && fx) {
      qItem.addVideoEffect(fx);
      cps = OT_findComps(cl, 'Corner Pin');
      if (cps.length === 0) break;
    }
  }
  return cps;
}

function OT_applyPlane(payloadPath) {
  try {
    var txt = OT_readFile(payloadPath);
    if (!txt) return OT_res({ ok: false, error: 'Missing payload JSON' });
    var p = OT_parse(txt);
    var ref = OT_clipAt(p.track, p.clip);
    if (p.identity2D && !ref.err && p.identity2D !== OT_identity2D(ref.seq, ref.clip)) {
      return OT_res({ok:false, error:'Timeline changed. Reload the clip.'});
    }
    if (ref.err) return OT_res({ ok: false, error: ref.err });
    OT_checkTrackingPaste(p, ref);
    var item = ref.clip;

    var si = OT_seqInfo(ref.seq);
    var sw = (p.seq && p.seq.w) || si.w;
    var sh = (p.seq && p.seq.h) || si.h;

    var need = p.c1 ? 2 : 1;
    var existing = OT_findComps(item, 'Corner Pin');
    var fresh = existing.length === 0;
    var initW = p.nw > 4 ? p.nw : sw;
    var initH = p.nh > 4 ? p.nh : sh;
    var tx = (p.transformAnchor && p.transformAnchor.length >= 2) ? p.transformAnchor[0] : initW * 0.5;
    var ty = (p.transformAnchor && p.transformAnchor.length >= 2) ? p.transformAnchor[1] : initH * 0.5;
    var safeTrRes = p.safeTransform ? OT_ensureSafeTransform(p.track, p.clip, initW, initH, tx, ty, true) : { hasTransform: !!OT_findPreTransform(item) };
    var cps = OT_ensureCornerPins(p.track, p.clip, need);
    if (cps.length < need) {
      return OT_res({ ok: false, error: 'Could not add Corner Pin effect via QE DOM (is Premiere set to English?).' });
    }

    var nw = p.nw > 4 ? p.nw : 0;
    var nh = p.nh > 4 ? p.nh : 0;
    var main = cps[cps.length - 1];
    var pUL = OT_findProp(main, 'Upper Left');
    var pUR = OT_findProp(main, 'Upper Right');
    var pLR = OT_findProp(main, 'Lower Right');
    var pLL = OT_findProp(main, 'Lower Left');
    if (!pUL || !pUR || !pLR || !pLL) {
      return OT_res({ ok: false, error: 'Corner Pin properties missing.' });
    }

    var pixels = OT_cpUnits(main);
    var cpUnkeyed = fresh;
    if (!cpUnkeyed) { try { cpUnkeyed = !pUL.isTimeVarying(); } catch (eCpU) {} }
    if (!(nw > 4 && nh > 4) && cpUnkeyed && pixels) {
      var uv = pUL.getValue(), rv = pLR.getValue();
      if (rv[0] - uv[0] > 4 && rv[1] - uv[1] > 4) {
        nw = rv[0] - uv[0];
        nh = rv[1] - uv[1];
      }
    }
    if (!(nw > 4 && nh > 4)) {
      nw = sw;
      nh = sh;
    }

    if (!p.channels && !(p.fast && !fresh && !OT_isMotionDirty(item, sw, sh, nw, nh))) {
      OT_resetMotion(p.track, p.clip, sw, sh, nw, nh);
    }
    for (var j = 0; j < cps.length - 1; j++) {
      if (!(p.fast && p.c1 && j === 0)) OT_cpNeutralComp(cps[j], item, ref.seq);
    }

    // Clear stale keyframes on main Corner Pin before applying fresh attach keys
    OT_fastClearKeys(pUL, pixels ? [0, 0] : [0, 0]);
    OT_fastClearKeys(pUR, pixels ? [nw, 0] : [1, 0]);
    OT_fastClearKeys(pLR, pixels ? [nw, nh] : [1, 1]);
    OT_fastClearKeys(pLL, pixels ? [0, nh] : [0, 1]);

    function cl(v, lim) {
      return Math.max(-lim, Math.min(lim, v));
    }
    function mapPx(xPx, yPx) {
      var lx = p.channels ? xPx : xPx - sw / 2 + nw / 2;
      var ly = p.channels ? yPx : yPx - sh / 2 + nh / 2;
      return pixels ? [cl(lx, 10000), cl(ly, 10000)] : [cl(lx / nw, 10000 / nw), cl(ly / nh, 10000 / nh)];
    }

    if (p.c1) {
      var cp0 = cps[0];
      OT_fastClearKeys(OT_findProp(cp0, 'Upper Left'), mapPx(p.c1[0], p.c1[1]));
      OT_fastClearKeys(OT_findProp(cp0, 'Upper Right'), mapPx(p.c1[2], p.c1[3]));
      OT_fastClearKeys(OT_findProp(cp0, 'Lower Right'), mapPx(p.c1[4], p.c1[5]));
      OT_fastClearKeys(OT_findProp(cp0, 'Lower Left'), mapPx(p.c1[6], p.c1[7]));
    }

    pUL.setTimeVarying(true);
    pUR.setTimeVarying(true);
    pLR.setTimeVarying(true);
    pLL.setTimeVarying(true);

    var hasOpFade = false;
    if (p.touchOpacity) {
      for (var hi = 0; hi < p.keys.length; hi++) {
        if (p.keys[hi].hide) { hasOpFade = true; break; }
      }
    }
    var opComp = OT_findComp(item, 'Opacity');
    var opPropAll = p.opOwn && opComp ? OT_findProp(opComp, 'Opacity') : null;
    var opProp = (p.touchOpacity && hasOpFade && opPropAll) ? opPropAll : null;
    if (opProp) {
      OT_fastClearKeys(opProp, p.opBase != null ? p.opBase : 100);
      opProp.setTimeVarying(true);
    } else if (opPropAll) {
      try {
        if (opPropAll.isTimeVarying && opPropAll.isTimeVarying()) {
          OT_fastClearKeys(opPropAll, p.opBase != null ? p.opBase : 100);
        }
      } catch (eOpC) {}
    }

    var tm = null;
    try { tm = new Time(); } catch (eTm) {}
    var prevHide = null;
    for (var i = 0; i < p.keys.length; i++) {
      var k = p.keys[i];
      var refreshUI = i === p.keys.length - 1;
      if (p.channels) {
        OT_writeTrackingKey(pUL, k.t, mapPx(k.c[0], k.c[1]), refreshUI);
        OT_writeTrackingKey(pUR, k.t, mapPx(k.c[2], k.c[3]), refreshUI);
        OT_writeTrackingKey(pLR, k.t, mapPx(k.c[4], k.c[5]), refreshUI);
        OT_writeTrackingKey(pLL, k.t, mapPx(k.c[6], k.c[7]), refreshUI);
      } else {
        OT_writeKeyFast(pUL, tm, k.t, mapPx(k.c[0], k.c[1]), refreshUI);
        OT_writeKeyFast(pUR, tm, k.t, mapPx(k.c[2], k.c[3]), refreshUI);
        OT_writeKeyFast(pLR, tm, k.t, mapPx(k.c[4], k.c[5]), refreshUI);
        OT_writeKeyFast(pLL, tm, k.t, mapPx(k.c[6], k.c[7]), refreshUI);
      }
      if (opProp) {
        var curHide = !!k.hide;
        if (prevHide === null || curHide !== prevHide || refreshUI) {
          OT_writeKeyFast(opProp, tm, k.t, curHide ? 0 : (p.opBase != null ? p.opBase : 100), refreshUI);
        }
        prevHide = curHide;
      }
    }

    return OT_res({ ok: true, keys: p.keys.length, units: pixels ? 'pixels' : 'normalised', layer: [nw, nh], hasSafeTransform: !!(safeTrRes && safeTrRes.hasTransform) });
  } catch (e) {
    return OT_res({ ok: false, error: String(e) });
  }
}

// Transform runs before the clip's static Motion. Convert sequence positions
// back to layer coordinates and use Motion's anchor as the local pivot.
function OT_applyChannels2D(payloadPath) {
  try {
    var p = OT_parse(OT_readFile(payloadPath));
    var ref = OT_clipAt(p.track,p.clip);
    if (ref.err || !p.identity2D || p.identity2D !== OT_identity2D(ref.seq,ref.clip))
      return OT_res({ok:false,error:'The target changed. Refresh layers.'});
    OT_checkTrackingPaste(p, ref);
    var motion = OT_findComp(ref.clip,'Motion');
    var fields = [], c = p.channels;
    if (c.position) fields.push(['Position','pos']);
    if (c.anchor) fields.push(['Anchor Point','anchor']);
    if (c.rotation) fields.push(['Rotation','rot']);
    if (c.scale) fields.push(['Scale','scale']);
    if (!fields.length) return OT_res({ok:false,error:'Select a property first.'});
    var nw = p.nw > 4 ? p.nw : p.seq.w, nh = p.nh > 4 ? p.nh : p.seq.h;
    var j,i,prop;
    for(j=0;j<fields.length;j++){
      prop=OT_findProp(motion,fields[j][0]);
      if(!prop || prop.isTimeVarying())return OT_res({ok:false,error:fields[j][0]+' is missing or already animated.'});
    }
    for(j=0;j<fields.length;j++){
      prop=OT_findProp(motion,fields[j][0]);
      var before=prop.getValue();
      var vec=fields[j][1]==='pos' || fields[j][1]==='anchor';
      var normalized=vec && Math.abs(before[0])<=2 && Math.abs(before[1])<=2;
      var dimW=fields[j][1]==='anchor' ? nw : p.seq.w;
      var dimH=fields[j][1]==='anchor' ? nh : p.seq.h;
      prop.setTimeVarying(true);
      for(i=0;i<p.keys.length;i++){
        var key=p.keys[i],val=key[fields[j][1]];
        if(normalized)val=[val[0]/dimW,val[1]/dimH];
        OT_writeTrackingKey(prop,key.t,val,i===p.keys.length-1);
      }
    }
    return OT_res({ok:true,keys:p.keys.length});
  } catch(e){return OT_res({ok:false,error:String(e)});}
}

function OT_applyBlur2D(payloadPath) {
  try {
    var p = OT_parse(OT_readFile(payloadPath));
    var ref = OT_clipAt(p.track, p.clip);
    if (ref.err || !p.identity2D || p.identity2D !== OT_identity2D(ref.seq, ref.clip))
      return OT_res({ok:false,error:'Reload the original clip.'});
    OT_checkTrackingPaste(p, ref);
    var fields=p.channels || {position:true,rotation:true,scale:true};
    var base = p.base;
    if (!(base.scale > 0)) return OT_res({ok:false,error:'Motion scale must be positive.'});
    var stack=OT_findComps(ref.clip,'Transform');
    var fx=stack.length ? stack[stack.length-1] : null;
    // Preserve edited effects. Only reuse a neutral, unanimated final Transform.
    function neutral(comp) {
      if(!comp)return false;
      try {
        var a=OT_findProp(comp,'Anchor Point').getValue(),v=OT_findProp(comp,'Position').getValue();
        var scale=OT_findProp(comp,'Scale') || OT_findProp(comp,'Scale Height');
        var uniform=OT_findProp(comp,'Uniform Scale');
        if(Math.abs(scale.getValue()-100)>.01 || Math.abs(OT_findProp(comp,'Rotation').getValue())>.01 ||
           Math.abs(v[0]-a[0])+Math.abs(v[1]-a[1])>.0001 || (uniform && !uniform.getValue()))return false;
        for(var j=0;j<comp.properties.numItems;j++){
          var prop=comp.properties[j];
          if(prop.isTimeVarying && prop.isTimeVarying())return false;
        }
        return true;
      }catch(ignore){return false;}
    }
    if(!neutral(fx)){
      var qi=OT_qeTrackItem(p.track,p.clip);
      var effect=qe.project.getVideoEffectByName('Transform');
      if(!qi || !effect)return OT_res({ok:false,error:'Premiere could not add Transform. Try the Motion output.'});
      var beforeCount=stack.length;
      qi.addVideoEffect(effect);
      stack=OT_findComps(ref.clip,'Transform');
      if(stack.length!==beforeCount+1)return OT_res({ok:false,error:'Premiere did not add a new Transform. Try the Motion output.'});
      fx=stack[beforeCount];
    }
    var pos=OT_findProp(fx,'Position'), anc=OT_findProp(fx,'Anchor Point');
    var sc=OT_findProp(fx,'Scale') || OT_findProp(fx,'Scale Height');
    var rot=OT_findProp(fx,'Rotation'), shutter=OT_findProp(fx,'Shutter Angle');
    var use=OT_findProp(fx,"Use Composition's Shutter Angle") || OT_findProp(fx,'Use Composition Shutter Angle');
    var uni=OT_findProp(fx,'Uniform Scale');
    if (!pos || !anc || !sc || !rot || (p.blur && !shutter))
      return OT_res({ok:false,error:'Transform properties unavailable. Try Motion.'});
    var props=[anc,pos,sc,rot];
    if(shutter)props.push(shutter);
    if (use) props.push(use);
    if (uni) props.push(uni);
    var snap=OT_parse(OT_readFile(p.snap));
    snap.transformIndex=stack.length-1;
    snap.blurProps=[];
    var i;
    for(i=0;i<props.length;i++){
      var saved=OT_dumpProp(props[i]);
      if(saved.tv) return OT_res({ok:false,error:'Transform already has animation. Nest the layer first.'});
      snap.blurProps.push(saved);
    }
    var pv=pos.getValue(), av=anc.getValue();
    var unitScale=Number(sc.getValue());
    if(!(unitScale>0))return OT_res({ok:false,error:'Premiere returned an invalid Transform scale.'});
    if(!OT_writeFile(p.snap,OT_stringify(snap)))return OT_res({ok:false,error:'Unable to back up Transform.'});
    var w=p.nw>4?p.nw:p.seq.w, h=p.nh>4?p.nh:p.seq.h;
    var pixel=Math.abs(pv[0])>2 || Math.abs(pv[1])>2;
    var theta=-base.rot*Math.PI/180, co=Math.cos(theta)*100/base.scale, si=Math.sin(theta)*100/base.scale;
    var ax=base.anchor[0], ay=base.anchor[1];
    var anchorPixels=Math.abs(av[0])>2 || Math.abs(av[1])>2;
    if(fields.scale && uni && !uni.getValue())uni.setValue(true,true);
    if(!fields.anchor && (fields.position||fields.scale||fields.rotation))anc.setValue(anchorPixels?[ax,ay]:[ax/w,ay/h],true);
    if(!fields.position && (fields.anchor||fields.scale||fields.rotation))pos.setValue(pixel?[ax,ay]:[ax/w,ay/h],true);
    if(use)use.setValue(false,true);
    if(shutter)shutter.setValue(p.blur===false?0:p.shutter,true);
    if(fields.position)pos.setTimeVarying(true);
    if(fields.anchor)anc.setTimeVarying(true);
    if(fields.scale)sc.setTimeVarying(true);
    if(fields.rotation)rot.setTimeVarying(true);
    for(i=0;i<p.keys.length;i++){
      var k=p.keys[i],dx=k.pos[0]-base.pos[0],dy=k.pos[1]-base.pos[1];
      var x=ax+co*dx-si*dy,y=ay+si*dx+co*dy;
      var ka=k.anchor || [ax,ay];
      var updateUI=i===p.keys.length-1;
      if(fields.position)OT_writeTrackingKey(pos,k.t,pixel?[x,y]:[x/w,y/h],updateUI);
      if(fields.anchor)OT_writeTrackingKey(anc,k.t,anchorPixels?[ka[0],ka[1]]:[ka[0]/w,ka[1]/h],updateUI);
      if(fields.scale)OT_writeTrackingKey(sc,k.t,unitScale*k.scale/base.scale,updateUI);
      if(fields.rotation)OT_writeTrackingKey(rot,k.t,k.rot-base.rot,updateUI);
    }
    return OT_res({ok:true,keys:p.keys.length});
  } catch(e){return OT_res({ok:false,error:String(e)});}
}

function OT_applyPoint(payloadPath) {
  try {
    var txt = OT_readFile(payloadPath);
    if (!txt) return OT_res({ ok: false, error: 'Missing payload JSON' });
    var p = OT_parse(txt);
    var ref = OT_clipAt(p.track, p.clip);
    if (p.identity2D && !ref.err && p.identity2D !== OT_identity2D(ref.seq, ref.clip)) {
      return OT_res({ok:false, error:'Timeline changed. Reload the clip.'});
    }
    if (ref.err) return OT_res({ ok: false, error: ref.err });

    var si = OT_seqInfo(ref.seq);
    var sw = (p.seq && p.seq.w) || si.w;
    var sh = (p.seq && p.seq.h) || si.h;
    var lw = p.nw > 4 ? p.nw : sw;
    var lh = p.nh > 4 ? p.nh : sh;
    var tx = (p.transformAnchor && p.transformAnchor.length >= 2) ? p.transformAnchor[0] : lw * 0.5;
    var ty = (p.transformAnchor && p.transformAnchor.length >= 2) ? p.transformAnchor[1] : lh * 0.5;
    var safeTrRes = p.safeTransform ? OT_ensureSafeTransform(p.track, p.clip, lw, lh, tx, ty, false) : { hasTransform: !!OT_findPreTransform(ref.clip) };
    OT_resetAllCornerPins(p.track, p.clip);

    var motion = OT_findComp(ref.clip, 'Motion');
    if (!motion) return OT_res({ ok: false, error: 'Motion effect not found.' });
    var posProp = OT_findProp(motion, 'Position');
    var scaleProp = OT_findProp(motion, 'Scale');
    var rotProp = OT_findProp(motion, 'Rotation');
    var uniProp = OT_findProp(motion, 'Uniform Scale');
    var anchorProp = OT_findProp(motion, 'Anchor Point');

    if (uniProp) { try { uniProp.setValue(true, true); } catch (eU) {} }

    var curPos = posProp.getValue();
    var pixels = Math.abs(curPos[0]) > 2 || Math.abs(curPos[1]) > 2;

    if (p.anchor && anchorProp) {
      var curAnc = anchorProp.getValue();
      var ancPixels = Math.abs(curAnc[0]) > 2 || Math.abs(curAnc[1]) > 2;
      OT_fastClearKeys(
        anchorProp,
        ancPixels ? [p.anchor[0], p.anchor[1]] : [p.anchor[0] / lw, p.anchor[1] / lh]
      );
    }

    OT_fastClearKeys(posProp);
    OT_fastClearKeys(scaleProp);
    OT_fastClearKeys(rotProp);

    posProp.setTimeVarying(true);
    scaleProp.setTimeVarying(true);
    rotProp.setTimeVarying(true);

    var hasOpFade = false;
    if (p.touchOpacity) {
      for (var hi = 0; hi < p.keys.length; hi++) {
        if (p.keys[hi].hide) { hasOpFade = true; break; }
      }
    }
    var opCompPt = OT_findComp(ref.clip, 'Opacity');
    var opPropPtAll = p.opOwn && opCompPt ? OT_findProp(opCompPt, 'Opacity') : null;
    var opProp = (p.touchOpacity && hasOpFade && opPropPtAll) ? opPropPtAll : null;
    if (opProp) {
      OT_fastClearKeys(opProp, p.opBase != null ? p.opBase : 100);
      opProp.setTimeVarying(true);
    } else if (opPropPtAll) {
      try {
        if (opPropPtAll.isTimeVarying && opPropPtAll.isTimeVarying()) {
          OT_fastClearKeys(opPropPtAll, p.opBase != null ? p.opBase : 100);
        }
      } catch (eOpPtC) {}
    }

    var tm = null;
    try { tm = new Time(); } catch (eTm2) {}
    var prevHide = null;
    for (var i = 0; i < p.keys.length; i++) {
      var k = p.keys[i];
      var refreshUI = i === p.keys.length - 1;
      OT_writeKeyFast(posProp, tm, k.t, pixels ? [k.pos[0], k.pos[1]] : [k.pos[0] / sw, k.pos[1] / sh], refreshUI);
      OT_writeKeyFast(scaleProp, tm, k.t, k.scale, refreshUI);
      OT_writeKeyFast(rotProp, tm, k.t, k.rot, refreshUI);
      if (opProp) {
        var curHide = !!k.hide;
        if (prevHide === null || curHide !== prevHide || refreshUI) {
          OT_writeKeyFast(opProp, tm, k.t, curHide ? 0 : (p.opBase != null ? p.opBase : 100), refreshUI);
        }
        prevHide = curHide;
      }
    }
    return OT_res({ ok: true, keys: p.keys.length, units: pixels ? 'pixels' : 'normalised', hasSafeTransform: !!(safeTrRes && safeTrRes.hasTransform) });
  } catch (e) {
    return OT_res({ ok: false, error: String(e) });
  }
}

function OT_applyShadow(shadowPath) {
  try {
    var txt = OT_readFile(shadowPath);
    if (!txt) return OT_res({ ok: false, error: 'Missing shadow JSON' });
    var p = OT_parse(txt);
    var ref = OT_clipAt(p.track, p.clip);
    if (p.identity2D && !ref.err && p.identity2D !== OT_identity2D(ref.seq, ref.clip)) {
      return OT_res({ok:false, error:'Timeline changed. Reload the clip.'});
    }
    if (ref.err) return OT_res({ ok: false, error: ref.err });

    var cl = ref.clip;
    var ds = OT_findComp(cl, 'Drop Shadow');
    if (!p.shadow.on) {
      if (ds) {
        OT_clearPropKeys(OT_findProp(ds, 'Opacity'), 0);
      }
      return OT_res({ ok: true });
    }

    if (!ds) {
      var qItem = OT_qeTrackItem(p.track, p.clip);
      var fx = qe.project.getVideoEffectByName('Drop Shadow');
      if (qItem && fx) {
        qItem.addVideoEffect(fx);
        ds = OT_findComp(cl, 'Drop Shadow');
      }
    }
    if (!ds) return OT_res({ ok: false, error: 'Could not add Drop Shadow effect.' });

    var opProp = OT_findProp(ds, 'Opacity');
    var softProp = OT_findProp(ds, 'Softness');
    var dirProp = OT_findProp(ds, 'Direction');
    var distProp = OT_findProp(ds, 'Distance');
    OT_clearPropKeys(opProp, p.shadow.op || 55);
    OT_clearPropKeys(softProp, p.shadow.soft || 25);

    dirProp.setTimeVarying(true);
    distProp.setTimeVarying(true);
    for (var i = 0; i < p.shadow.keys.length; i++) {
      var k = p.shadow.keys[i];
      OT_addKey(dirProp, k.t);
      OT_setKey(dirProp, k.t, k.dir);
      OT_addKey(distProp, k.t);
      OT_setKey(distProp, k.t, k.dist);
    }
    return OT_res({ ok: true });
  } catch (e) {
    return OT_res({ ok: false, error: String(e) });
  }
}

function OT_layerSnapshot(trackIdx, clipIdx, sec, outBase, mode) {
  var seq = app.project ? app.project.activeSequence : null;
  if (!seq) return OT_res({ ok: false, error: 'No active sequence.' });
  var tr = seq.videoTracks;
  var savedMutes = [];
  var oldPos = null;
  var moved = false;
  try {
    var cl = tr[trackIdx].clips[clipIdx];
    var ph = seq.getPlayerPosition ? seq.getPlayerPosition() : null;
    if (!ph || !(ph.seconds >= cl.start.seconds && ph.seconds < cl.end.seconds)) {
      oldPos = ph ? ph.ticks : null;
      var mid = sec != null ? sec : (cl.start.seconds + cl.end.seconds) * 0.5;
      if (mid < cl.start.seconds || mid >= cl.end.seconds) {
        mid = (cl.start.seconds + cl.end.seconds) * 0.5;
      }
      var pTime = new Time();
      pTime.seconds = mid;
      seq.setPlayerPosition(pTime.ticks);
      moved = true;
    }

    for (var t = 0; t < tr.numTracks; t++) {
      var m = 0;
      try { m = tr[t].isMuted() ? 1 : 0; } catch (eM) {}
      savedMutes.push(m);
      if (mode === 'on') continue;
      try {
        if (mode === 'off') { if (t === trackIdx) tr[t].setMute(1); }
        else tr[t].setMute(t === trackIdx ? 0 : 1);
      } catch (eSet) {}
    }
    OT_writeFile(Folder.temp.fsName + '/opentracker-tracks.json', OT_stringify({ mutes: savedMutes }));

    app.enableQE();
    var qSeq = qe.project.getActiveSequence();
    if (!qSeq) return OT_res({ ok: false, error: 'QE sequence unavailable.' });
    var tc = (qSeq.CTI && qSeq.CTI.timecode) ? qSeq.CTI.timecode : (seq.CTI ? seq.CTI.timecode : '');
    var f = new File(outBase);
    if (f.parent && !f.parent.exists) f.parent.create();
    if (f.exists) f.remove();
    var fPng = new File(outBase + '.png');
    if (fPng.exists) fPng.remove();
    qSeq.exportFramePNG(tc, outBase);
    return OT_res({ ok: true, out: outBase, mutes: savedMutes, oldPos: moved ? oldPos : null });
  } catch (e) {
    OT_restoreTracks();
    if (moved && oldPos !== null) { try { seq.setPlayerPosition(oldPos); } catch (ePos) {} }
    return OT_res({ ok: false, error: String(e) });
  }
}

function OT_layerSnapshotDone(mutesStr, oldPos) {
  try {
    var seq = app.project ? app.project.activeSequence : null;
    if (seq && mutesStr) {
      var tr = seq.videoTracks;
      var parts = String(mutesStr).split(',');
      for (var t = 0; t < parts.length && t < tr.numTracks; t++) {
        try { tr[t].setMute(parseInt(parts[t], 10)); } catch (e1) {}
      }
    }
    var p = Folder.temp.fsName + '/opentracker-tracks.json';
    var f = new File(p);
    if (f.exists) f.remove();
    if (seq && oldPos) { try { seq.setPlayerPosition(oldPos); } catch (e2) {} }
  } catch (e) {}
  return OT_res({ ok: true });
}

function OT_restoreTracks() {
  var p = Folder.temp.fsName + '/opentracker-tracks.json';
  var txt = OT_readFile(p);
  if (!txt) return OT_res({ ok: true });
  try {
    var data = OT_parse(txt);
    var seq = app.project ? app.project.activeSequence : null;
    if (seq && data && data.mutes) {
      var tr = seq.videoTracks;
      for (var t = 0; t < data.mutes.length && t < tr.numTracks; t++) {
        try { tr[t].setMute(parseInt(data.mutes[t], 10)); } catch (e1) {}
      }
    }
    var f = new File(p);
    if (f.exists) f.remove();
  } catch (e) {}
  return OT_res({ ok: true });
}

function OT_selfTest(trackIdx, clipIdx, snapPath) {
  var lines = [];
  var pass = true;
  var ref = OT_clipAt(trackIdx, clipIdx);
  if (ref.err) return OT_res({ ok: false, error: ref.err });

  OT_snapshot(trackIdx, clipIdx, snapPath);
  try {
    app.enableQE();
    var qSeq = qe.project.getActiveSequence();
    lines.push({ ok: !!qSeq, t: qSeq ? 'QE DOM active sequence ready' : 'QE DOM unavailable' });
    if (!qSeq) pass = false;

    var fx = qe.project.getVideoEffectByName('Corner Pin');
    lines.push({ ok: !!fx, t: fx ? 'Corner Pin effect resolved' : 'Corner Pin effect missing' });
    if (!fx) pass = false;

    var cps = OT_ensureCornerPins(trackIdx, clipIdx, 1);
    var pUL = cps.length ? OT_findProp(cps[0], 'Upper Left') : null;
    var units = cps.length ? (OT_cpUnits(cps[0]) ? 'pixels' : 'normalised') : 'unknown';
    lines.push({ ok: !!pUL, t: pUL ? ('Corner Pin ready (units: ' + units + ')') : 'Corner Pin property missing' });
    if (!pUL) pass = false;

    if (pUL) {
      var kOk = false;
      try {
        pUL.setTimeVarying(true);
        OT_addKey(pUL, 0);
        OT_setKey(pUL, 0, [0.1, 0.1]);
        kOk = true;
      } catch (ek) {
        kOk = false;
      }
      lines.push({ ok: kOk, t: kOk ? 'Keyframe write test passed' : 'Keyframe write test failed' });
      if (!kOk) pass = false;
    }
  } catch (e) {
    pass = false;
    lines.push({ ok: false, t: 'Exception: ' + e.message });
  }
  OT_restore(snapPath);
  return OT_res({ ok: true, pass: pass, lines: lines });
}
