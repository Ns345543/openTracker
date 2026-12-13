# openTracker

Windows extension for **Adobe Premiere Pro** with 3D camera tracking, 2D motion tracking and stabilization. Tracking runs locally. The update checker uses the internet.

## Features
- **Offline 3D Camera Tracking:** Uses FFmpeg frame decoding, `@techstark/opencv-js` GFTT + forward-backward Lucas-Kanade optical flow, incremental Structure-from-Motion (8-point Essential RANSAC + PnP), optional radial lens distortion calibration (`--lens`), and sparse Levenberg-Marquardt Bundle Adjustment with Schur complement elimination.
- **Interactive 3D Target Placement & Gizmo:** Place targets via **Auto Surface**, **Draw Box**, **Polygon**, or **Points** (`pick`, `one`, `best6`, `auto`) with live 3D XYZ translation arrows, rotation/spin controls, Auto Max-Size search, upright floor mode (`stand`), and temporal smoothing.
- **Ignore Moving Objects:** Mask moving foreground subjects per-frame or clip-wide and re-solve camera motion cleanly without re-decoding media.
- **Native Premiere Pro Keyframe Output:**
  - **3D Plane (`Corner Pin`):** Automatically handles horizon crossings via 2-stage Corner Pin pre-transforms (`c1`) and letterbox/framing auto-alignment.
  - **2D Stick (`Motion`):** Drives Position, Scale, Rotation, Anchor Point, and Opacity (with 5× growth cap for Text layers).
  - **Drop Shadow:** Keyframes `Drop Shadow` Direction & Distance in Ground or Simple mode.
  - **Smart Layer Measurement:** Automatically solos Text/cropped layers via `exportFramePNG` to measure exact opaque pixel bounds.
  - **60-Step Undo/Redo & Multi-Target Tabs:** Manage up to 6 targets per clip with Premiere property snapshot backups.

## Installation (Windows / Premiere Pro Dev Install)
1. Install engine dependencies once:
   ```powershell
   cd plugin\engine
   npm install
   ```
2. Ensure `node` and `ffmpeg` are on your `PATH` (or run `scripts\package-zxp.ps1 -BundleBinaries` to bundle `node.exe`/`ffmpeg.exe` into `plugin\bin\win\`).
3. Install into Premiere Pro's CEP folder with debug mode enabled:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\scripts\install-cep.ps1
   ```
4. Launch Adobe Premiere Pro and open **Window -> Extensions -> openTracker 3D**.

## Running Automated Tests
```powershell
npm test
```
