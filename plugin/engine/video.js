'use strict';

const fs = require('fs');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const {profile}=require('./workflow2');

// Assemble each frame once. A partial pipe read should never copy the
// entire growing frame again. Each consumer gets an independent buffer.
function collectFrames(child,frameBytes,outW,outH,onFrame){
  let pending=Buffer.allocUnsafe(frameBytes),filled=0,count=0;
  child.stdout.on('data',chunk=>{
    for(let at=0;at<chunk.length;){
      const size=Math.min(chunk.length-at,frameBytes-filled);
      chunk.copy(pending,filled,at,at+size);
      filled+=size;at+=size;
      if(filled===frameBytes){
        if(onFrame)onFrame(new Uint8Array(pending.buffer,pending.byteOffset,frameBytes),count,outW,outH);
        count++;filled=0;pending=Buffer.allocUnsafe(frameBytes);
      }
    }
  });
  return ()=>count;
}
function decoderOptions(info,opts){
  const args=['-threads',String(profile().threads)];
  if(process.platform==='win32'&&opts.gpu!==false&&Math.max(info.width,info.height)>=1920)
    args.push('-hwaccel','d3d11va');
  return args;
}

function resolveBinary(name) {
  const isWin = process.platform === 'win32';
  const exeName = isWin ? `${name}.exe` : name;
  const subDir = isWin ? 'win' : process.platform === 'darwin' ? 'mac' : 'linux';
  const pluginRoot = path.resolve(__dirname, '..');
  const bundled = path.join(pluginRoot, 'bin', subDir, exeName);
  if (fs.existsSync(bundled)) return bundled;

  const envKey = `OPENTRACKER_${name.toUpperCase()}`;
  if (process.env[envKey] && fs.existsSync(process.env[envKey])) {
    return process.env[envKey];
  }

  if (name === 'node' && path.basename(process.execPath).toLowerCase().startsWith('node')) {
    return process.execPath;
  }

  if (isWin && name === 'ffmpeg') {
    const localWinGet = path.join(
      process.env.LOCALAPPDATA || '',
      'Microsoft',
      'WinGet',
      'Links',
      'ffmpeg.exe'
    );
    if (fs.existsSync(localWinGet)) return localWinGet;
  }

  return exeName;
}

function probeSize(inputPath) {
  const ffmpeg = resolveBinary('ffmpeg');
  const res = spawnSync(ffmpeg, ['-hide_banner', '-i', inputPath], {
    encoding: 'utf8',
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
  if (res.error) {
    throw new Error(res.error.code === 'ENOENT'
      ? 'FFmpeg is missing. Install FFmpeg in the plugin bin folder or set OPENTRACKER_FFMPEG.'
      : 'Could not start FFmpeg: ' + res.error.message);
  }
  const text = (res.stderr || '') + '\n' + (res.stdout || '');
  const dimMatch = text.match(/Video:\s+[^\r\n]*?(\d{2,5})x(\d{2,5})/i);
  const fpsMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:fps|tbr)/i);
  const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);

  if (!dimMatch) {
    throw new Error('Cannot read video dimensions. ' + (text.trim().split('\n').pop() || inputPath));
  }
  const rotMatch = text.match(/displaymatrix:\s*rotation\s+of\s+(-?\d+(?:\.\d+)?)\s*deg|rotate\s*:\s*(-?\d+)/i);
  const rotDeg = rotMatch ? Math.abs(parseFloat(rotMatch[1] || rotMatch[2])) : 0;
  const swapAxes = Math.round(rotDeg) % 180 === 90;
  const width = parseInt(swapAxes ? dimMatch[2] : dimMatch[1], 10);
  const height = parseInt(swapAxes ? dimMatch[1] : dimMatch[2], 10);
  const fps = fpsMatch ? parseFloat(fpsMatch[1]) : 30;
  let duration = 0;
  if (durMatch) {
    duration =
      parseInt(durMatch[1], 10) * 3600 +
      parseInt(durMatch[2], 10) * 60 +
      parseFloat(durMatch[3]);
  }
  return { width, height, fps, duration, ffmpeg };
}

function buildFilter(opts) {
  const filters = [];
  if (opts.fps && opts.fps > 0) {
    filters.push(`fps=${opts.fps}`);
  }
  if (opts.maxWidth && opts.maxWidth > 0) {
    filters.push(`scale='min(${opts.maxWidth},iw)':-2`);
  }
  return filters.length ? filters.join(',') : null;
}

/**
 * Decode scaled 8-bit grayscale frames via FFmpeg stdout pipe.
 */
function decodeGray(inputPath, opts = {}, onFrame) {
  return new Promise((resolve, reject) => {
    let info;
    try {
      info = probeSize(inputPath);
    } catch (e) {
      reject(e);
      return;
    }

    const maxW = opts.width || 960;
    const scale = info.width > maxW ? maxW / info.width : 1;
    const outW = Math.max(16, Math.round((info.width * scale) / 2) * 2);
    const outH = Math.max(16, Math.round((info.height * scale) / 2) * 2);
    const frameBytes = outW * outH;

    const args = ['-hide_banner', '-loglevel', 'error'];
    if (opts.start != null && opts.start > 0) {
      args.push('-ss', String(opts.start));
    }
    args.push(...decoderOptions(info,opts),'-i', inputPath);
    if (opts.duration != null && opts.duration > 0) {
      args.push('-t', String(opts.duration));
    }
    const vfParts = [];
    if (opts.fps && opts.fps > 0) vfParts.push(`fps=${opts.fps}`);
    vfParts.push(`scale=${outW}:${outH}:flags=area`);
    args.push('-vf', vfParts.join(','));
    args.push('-f', 'rawvideo', '-pix_fmt', 'gray', '-');

    const child = spawn(info.ffmpeg, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const frames=collectFrames(child,frameBytes,outW,outH,onFrame);
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      const frameCount=frames();
      if(!frameCount&&args.includes('-hwaccel')){
        resolve(decodeGray(inputPath,{...opts,gpu:false},onFrame));
        return;
      }
      if (code !== 0 || !frameCount) {
        reject(new Error(`FFmpeg failed (${code}): ${stderr.trim()}`));
        return;
      }
      resolve({
        width: outW,
        height: outH,
        srcWidth: info.width,
        srcHeight: info.height,
        fps: opts.fps || info.fps,
        frames: frameCount,
      });
    });
  });
}

/**
 * Extract JPEG preview sequence (max 640px wide, q:v 5) for canvas scrubbing.
 */
function extractPreviews(inputPath, outDir, opts = {}) {
  return new Promise((resolve, reject) => {
    const ffmpeg = resolveBinary('ffmpeg');
    fs.mkdirSync(outDir, { recursive: true });

    const maxSide = opts.maxSide || 640;
    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (opts.start != null && opts.start > 0) {
      args.push('-ss', String(opts.start));
    }
    args.push('-i', inputPath);
    if (opts.duration != null && opts.duration > 0) {
      args.push('-t', String(opts.duration));
    }
    const vfParts = [];
    if (opts.fps && opts.fps > 0) vfParts.push(`fps=${opts.fps}`);
    vfParts.push(`scale='if(gte(iw,ih),min(${maxSide},iw),-2)':'if(gte(iw,ih),-2,min(${maxSide},ih))'`);
    args.push('-vf', vfParts.join(','));
    args.push('-q:v', '5', '-start_number', '0', path.join(outDir, 'p%05d.jpg'));

    const child = spawn(ffmpeg, args, {
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });

    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });
    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`Preview extraction failed (${code}): ${stderr.trim()}`));
        return;
      }
      const files = fs
        .readdirSync(outDir)
        .filter((f) => /^p\d+\.jpg$/i.test(f))
        .sort();
      resolve({ count: files.length, dir: outDir });
    });
  });
}

function extractThumb(inputPath, startSec, outJpg) {
  return new Promise((resolve, reject) => {
    const ffmpeg = resolveBinary('ffmpeg');
    fs.mkdirSync(path.dirname(outJpg), { recursive: true });
    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (startSec != null && startSec > 0) args.push('-ss', String(startSec));
    args.push('-i', inputPath, '-frames:v', '1', '-vf', "scale='min(640,iw)':-2", '-q:v', '4', outJpg);
    const ch = spawn(ffmpeg, args, { windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
    let err = '';
    ch.stderr.on('data', (d) => { err += d; });
    ch.on('error', reject);
    ch.on('close', (code) => {
      if (code !== 0 || !fs.existsSync(outJpg)) {
        reject(new Error(err.trim() || `Thumbnail failed (${code})`));
        return;
      }
      resolve(outJpg);
    });
  });
}

/**
 * Single-pass FFmpeg decode: extracts both 8-bit grayscale frames (stdout pipe)
 * and preview JPEGs (disk) from one video decoder instance for 2x efficiency on low-end CPUs.
 */
function decodeAndPreview(inputPath, opts = {}, onFrame) {
  if (!opts.previewsDir) {
    return decodeGray(inputPath, opts, onFrame);
  }
  return new Promise((resolve, reject) => {
    let info;
    try {
      info = probeSize(inputPath);
    } catch (e) {
      reject(e);
      return;
    }

    const maxW = opts.width || 960;
    const scale = info.width > maxW ? maxW / info.width : 1;
    const outW = Math.max(16, Math.round((info.width * scale) / 2) * 2);
    const outH = Math.max(16, Math.round((info.height * scale) / 2) * 2);
    const frameBytes = outW * outH;
    const maxSide = opts.maxSide || 640;

    fs.mkdirSync(opts.previewsDir, { recursive: true });

    const args = ['-hide_banner', '-loglevel', 'error', '-y'];
    if (opts.start != null && opts.start > 0) {
      args.push('-ss', String(opts.start));
    }
    args.push(...decoderOptions(info,opts),'-i', inputPath);
    if (opts.duration != null && opts.duration > 0) {
      args.push('-t', String(opts.duration));
    }

    const fpsFilter = opts.fps && opts.fps > 0 ? `fps=${opts.fps},` : '';
    const filterGraph =
      `[0:v]${fpsFilter}split=2[fg][fp];` +
      `[fg]scale=${outW}:${outH}:flags=area,format=gray[outg];` +
      `[fp]scale='if(gte(iw,ih),min(${maxSide},iw),-2)':'if(gte(iw,ih),-2,min(${maxSide},ih))'[outp]`;

    args.push(
      '-filter_complex', filterGraph,
      '-map', '[outg]', '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1',
      '-map', '[outp]', ...(opts.duration>0?['-t',String(opts.duration)]:[]), '-q:v', '5', '-start_number', '0', path.join(opts.previewsDir, 'p%05d.jpg')
    );

    const child = spawn(info.ffmpeg, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const frames=collectFrames(child,frameBytes,outW,outH,onFrame);
    let stderr = '';
    child.stderr.on('data', (d) => {
      stderr += d.toString('utf8');
    });

    child.on('error', (err) => reject(err));
    child.on('close', (code) => {
      const frameCount=frames();
      if(!frameCount&&args.includes('-hwaccel')){
        resolve(decodeAndPreview(inputPath,{...opts,gpu:false},onFrame));
        return;
      }
      if (code !== 0 || !frameCount) {
        reject(new Error(`FFmpeg single-pass decode failed (${code}): ${stderr.trim()}`));
        return;
      }
      resolve({
        width: outW,
        height: outH,
        srcWidth: info.width,
        srcHeight: info.height,
        fps: opts.fps || info.fps,
        frames: frameCount,
      });
    });
  });
}

module.exports = {
  resolveBinary,
  probeSize,
  decodeGray,
  decodeAndPreview,
  extractPreviews,
  extractThumb,
};
