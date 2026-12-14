# openTracker local preview

Open the panel again after updating. Click Load Clip to bring a selected clip into either tracker. Changing the timeline selection alone does not load footage. Open Paste to in Tracker 2D to refresh the available overlays.

## Tracker 2D

1. Choose a reference frame, then drag the target onto a textured detail. Resize the rectangle or ellipse with the side handles. Use the top arm to rotate. Zoom with the wheel and click the zoom percentage to fit the frame.
2. For an irregular area, choose Freeform. Drag vertices and Alt-click to add or remove them. Keep the outline simple and avoid crossing edges. Use Perspective for four independent corner tracks.
3. Ctrl-drag to move the cyan attachment anchor independently. Search distance follows the selected quality automatically.
4. Start with Balanced. Fast, Balanced, Accurate and Ultra read the original clip at up to 720, 1080, 1440 and 2160 pixels on the long side. The canvas remains a lightweight preview. The 2D worker uses the bundled Node, FFmpeg and OpenCV WebAssembly components offline. No Python installation or model download is required.
5. Choose forward, backward or both from the current frame. Auto recovery widens the search after a loss. Stop on loss ends each direction at its first lost frame. Smooth reduces jitter between adjacent tracked frames.
6. Click the confidence strip to review. Green marks accepted frames, amber marks uncertain frames and red marks lost frames. Skipped frames are blank. Review the result before applying.
7. Set the start and end of a bad section, move to a clear frame inside it and drag the target back into place. Track the range or repair one direction. Undo fix restores the prior result.

## Optional 3D solver on Windows

The built-in 3D solver works offline. The separate COLMAP option requires the Python environment created by scripts/setup-engines.ps1. This setup is unrelated to Tracker 2D.
