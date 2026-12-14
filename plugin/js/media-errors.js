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
    if (/Source ended before the selected range/i.test(text)) return 'The video ended before the last preview frame. Reload the clip to refresh its frame range.';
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

(() => {
  const toast = document.getElementById('errorToast');
  const label = document.getElementById('errorText');
  const copy = document.getElementById('copyError');
  const actions = document.querySelector('.output-actions2');
  const duration = 1200;
  let timer, revision = 0;
  function dismiss() {
    revision++;
    clearTimeout(timer);
    toast.hidden = true;
  }
  function positionToast() {
    if (toast.hidden) return;
    toast.style.bottom = (actions.offsetHeight + 8) + 'px';
  }
  const observer = new ResizeObserver(positionToast);
  observer.observe(actions);
  document.getElementById('closeError').onclick = dismiss;
  toast.onkeydown = event => { if (event.key === 'Escape') dismiss(); };
  window.otMediaErrors.show = text => {
    revision++;
    copy.textContent = 'Copy';
    toast.hidden = false;
    label.textContent = text || 'Could not complete this action. Please retry.';
    positionToast();
    clearTimeout(timer);
    timer = setTimeout(dismiss, duration);
  };
  copy.onclick = async () => {
    const current = revision;
    const text = label.textContent;
    let copied = false;
    try {
      await navigator.clipboard.writeText(text);
      copied = true;
    } catch (_) {
      // Older Premiere panels may only support the legacy clipboard command.
      const field = document.createElement('textarea');
      field.value = text;
      field.style.cssText = 'position:fixed;left:-9999px';
      document.body.appendChild(field);
      try {
        field.select();
        copied = document.execCommand('copy');
      } catch (_) {} finally { field.remove(); }
    }
    if (current !== revision) return;
    copy.textContent = copied ? 'Copied' : 'Retry';
    clearTimeout(timer);
    timer = setTimeout(dismiss, copied ? 400 : duration);
  };
})();
