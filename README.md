![openTracker — 3D camera tracking, 2D motion and stabilization for Premiere Pro on Windows](docs/banner.svg)

<p align="center">
  <a href="https://github.com/Ns345543/openTracker/releases/latest/download/openTracker-win.zxp"><strong>Download for Windows ↓</strong></a> &nbsp; · &nbsp;
  <a href="#installation">Installation</a> &nbsp; · &nbsp;
  <a href="https://github.com/Ns345543/openTracker/releases">Release notes</a>
</p>

# openTracker

Pin a title to a wall as the camera moves. Keep a label beside a runner. Steady a handheld close-up. **openTracker** turns movement in your footage into editable keyframes inside Adobe Premiere Pro.

Tracking runs locally. Your footage stays on your computer. The panel connects to GitHub to check for updates.

## Pick the right tracker

| Track 3D | Tracker 2D |
| :--- | :--- |
| ![Track 3D with Balanced quality selected and optional lens correction](docs/track-3d.png) | ![Tracker 2D with Position and Rotation selected](docs/tracker-2d.png) |
| **Anchor a layer in the scene.** Solve the camera, choose a surface and place a graphic, title or video. | **Follow a moving detail.** Transfer its motion to another clip or stabilize the source. |

## Installation

1. Close Premiere Pro and [download openTracker-win.zxp](https://github.com/Ns345543/openTracker/releases/latest/download/openTracker-win.zxp). The Windows package includes Node.js, FFmpeg and OpenCV.js.
2. Install the package with a CEP installer that accepts unsigned ZXP files. If your installer requires a signature, use the source setup below.
3. Launch Premiere Pro and open **Window → Extensions → openTracker 3D**.
4. Select a video clip in the timeline. If the preview stays empty, click **Load Clip**.

### Updating openTracker

Starting with **1.1.1**, click the **openTracker** name to check for updates. If you dismiss the popup, the panel checks again when it reopens.

1. Choose **Download update**. The progress bar shows the download percentage.
2. Wait for the **installed** message. If installation fails, choose **Retry installation** to reuse the downloaded package.
3. Restart Premiere Pro to load the new version.

Automatic installation works in the regular Windows user folder `%APPDATA%\Adobe\CEP\extensions\openTracker`. System installations use manual updates. Linked development checkouts follow local changes and skip release downloads.

> **Still seeing the same update on an older build?** [Download the latest ZXP](https://github.com/Ns345543/openTracker/releases/latest/download/openTracker-win.zxp) and install it manually once. Earlier releases use the previous updater.

## Your first shot

### Pin a title to a wall

1. Put the footage on **V1** and a title above it on **V2**. Make sure they overlap.
2. Select the footage. In **Track 3D**, click **Load Clip**, start with **Balanced** and click **Track 3D Camera**.
3. Find a frame where the wall is clearly visible. Choose **Draw Surface**, hold the left mouse button and trace around a textured patch. Release to finish.
4. Select the title, choose **3D Plane** and click **Attach Layer**. Scrub the shot to check the alignment.

Use **Auto Surface** for a quick placement or **Points** to pick features by hand. If people cross the shot, open **Exclude moving objects** and re-solve the camera.

### Follow a subject or steady the shot

1. Select the footage, open **Tracker 2D**, click **Load Clip** and scrub to a frame with a clear detail. A jacket logo is easier to follow than a plain sleeve.
2. Place the target over that detail. **Position** is included automatically. Add **Rotation** if the subject turns or **Scale** if it moves toward the camera. For a flat screen or sign, choose **Perspective** and place the four handles.
3. Choose a direction and start tracking. To repair a section, set its start and end, reposition the target on a clear frame inside that range and click **Retrack**. See the [tracking guide](docs/tracker-preview.md).

| To do this | Use |
| --- | --- |
| Move a graphic with the subject | Select a different overlapping clip or image and click **Paste tracking**. |
| Reduce movement in the original shot | Click **Stabilize**. Adjust zoom if the frame edges become visible. |
| Control motion blur | Choose **Transform**, enable **Motion blur** and set the shutter angle. |
| Reduce keyframe density | Choose **Smart** under **Keyframes**. |

## Editing shortcuts

| Key | In the 3D preview |
| --- | --- |
| <kbd>W</kbd> / <kbd>E</kbd> / <kbd>R</kbd> | Move, rotate or adjust the plane freely |
| <kbd>←</kbd> / <kbd>→</kbd> | Step through frames |
| <kbd>Esc</kbd> | Cancel a surface drawing |
| <kbd>Ctrl</kbd> + <kbd>Z</kbd> | Undo |

<details>
<summary><strong>How tracking works</strong></summary>

FFmpeg decodes the clip locally. The 3D engine follows image features with forward and backward Lucas–Kanade optical flow, estimates camera motion and refines the solution with bundle adjustment. Optional lens correction compares distortion settings.

**3D Plane** uses Corner Pin to follow perspective. **2D Stick** uses Motion for a layer that follows a point. The placement inspector includes position offsets, tilt, spin, smoothing and shadow controls. You can work with up to six targets per clip.

</details>

<details>
<summary><strong>Build from source on Windows</strong></summary>

Install Node.js with npm and put FFmpeg on your PATH. From the repository root, run the following in PowerShell.

```powershell
npm ci --prefix plugin/engine
powershell -ExecutionPolicy Bypass -File .\scripts\install-cep.ps1
```

The install script replaces the existing openTracker installation, creates a junction to the local plugin folder and enables CEP debug mode. Back up an existing installation first.

Run the project tests with `npm test`. To bundle the Windows runtimes, use the packaging script with a fresh output path.

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\package-zxp.ps1 -BundleBinaries -OutFile .\dist\local\openTracker-win.zxp
```

</details>

[Report a problem](https://github.com/Ns345543/openTracker/issues) · Include the Premiere version, tracking mode and the message from the popup’s **Copy** button.
