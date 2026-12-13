window.otMediaErrors = {
  sourceIssue(clip) {
    if (!clip || clip.none) return 'Select a video clip in the Premiere timeline.';
    if (!clip.mediaPath) return 'Select a video clip with online media.';
    if (/\.(avif|bmp|dng|exr|heic|heif|ico|jpe?g|jfif|png|psd|svg|tga|tiff?|webp)$/i.test(clip.mediaPath)) {
      return 'Select moving video to track. You can paste tracking onto a still image.';
    }
    return '';
  },

  brief(details, fallback) {
    const text = String(details || '');
    if (/FFmpeg is missing|spawn.*ffmpeg.*ENOENT/i.test(text)) return 'FFmpeg is unavailable. Check the openTracker installation.';
    if (/no such file or directory|file not found/i.test(text)) return 'Media file is missing. Relink the clip in Premiere and try again.';
    if (/cannot read video dimensions|matches no streams|does not contain any stream/i.test(text)) {
      return 'No readable video found. Select an online video clip.';
    }
    if (/\[[^\]\r\n]* @ [^\]]+\]|could not open encoder|error opening input|invalid data found|ENOENT|EACCES|\bCommand failed\b/i.test(text) ||
        /[\r\n]/.test(text) || text.length > 180) return fallback;
    return text || fallback;
  },
};
