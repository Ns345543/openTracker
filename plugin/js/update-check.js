(function () {
  'use strict';
  const req = (window.cep_node && window.cep_node.require) || window.require;
  if (!req || !window.__adobe_cep__) return;
  const https = req('https');
  const fs = req('fs');
  const path = req('path');
  const os = req('os');
  const crypto = req('crypto');
  const cp = req('child_process');
  const current = '1.1.0';
  const api = 'https://api.github.com/repos/Ns345543/openTracker/releases/latest';
  const notice = document.getElementById('updateNotice');
  const message = document.getElementById('updateText');
  const button = document.getElementById('updateDownload');
  const dismiss = document.getElementById('updateDismiss');

  function newer(version) {
    const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(version || '');
    if (!match) return false;
    const a = match.slice(1).map(Number), b = current.split('.').map(Number);
    for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
    return false;
  }

  function get(url, redirects, callback) {
    if (!/^https:\/\/(api\.github\.com|github\.com|objects\.githubusercontent\.com|release-assets\.githubusercontent\.com)\//i.test(url)) return callback(new Error('Untrusted download address'));
    const request = https.get(url, {headers: {'User-Agent': 'openTracker-updater', 'Accept': 'application/vnd.github+json'}}, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && redirects > 0) {
        res.resume(); return get(res.headers.location, redirects - 1, callback);
      }
      if (res.statusCode !== 200) { res.resume(); return callback(new Error('Update server unavailable')); }
      callback(null, res);
    });
    request.setTimeout(15000, () => request.destroy(new Error('Update request timed out')));
    request.on('error', callback);
  }

  dismiss.addEventListener('click', () => { notice.hidden = true; });
  get(api, 3, (error, response) => {
    if (error) return;
    let data = '';
    response.on('data', (chunk) => { data += chunk; if (data.length > 1024 * 1024) response.destroy(); });
    response.on('end', () => {
      let release;
      try { release = JSON.parse(data); } catch (_) { return; }
      if (!newer(release.tag_name) || release.draft || release.prerelease) return;
      const asset = (release.assets || []).find((a) => a.name === 'openTracker-win.zxp');
      if (!asset || !asset.browser_download_url || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest || '')) return;
      message.textContent = 'openTracker ' + release.tag_name.replace(/^v/, '') + ' is available.';
      const available = message.textContent;
      function reportFailure(text) {
        message.textContent = available;
        button.disabled = false;
        button.hidden = false;
        window.otMediaErrors.show(text);
      }
      notice.hidden = false;
      button.addEventListener('click', () => {
        button.disabled = true;
        message.textContent = 'Downloading update…';
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'opentracker-update-'));
        const target = path.join(dir, 'update.zip');
        get(asset.browser_download_url, 5, (err, stream) => {
          if (err) { reportFailure('Update download failed. Please try again.'); return; }
          const file = fs.createWriteStream(target, {flags: 'wx'});
          const hash = crypto.createHash('sha256');
          stream.on('data', (chunk) => hash.update(chunk));
          file.on('error', () => { stream.destroy(); reportFailure('Could not save update. Check your Downloads folder.'); });
          stream.on('error', () => { file.destroy(); reportFailure('Update download failed. Please try again.'); });
          file.on('finish', () => {
            if ('sha256:' + hash.digest('hex') !== asset.digest.toLowerCase()) { reportFailure('Update verification failed.'); return; }
            if (process.platform !== 'win32') { message.textContent = 'Automatic updates are available on Windows only.'; return; }
            let root = window.__adobe_cep__.getSystemPath('extension') || '';
            root = decodeURIComponent(root.replace(/^file:\/\//i, '')).replace(/^\/([A-Za-z]:)/, '$1');
            const expected = path.join(process.env.APPDATA, 'Adobe', 'CEP', 'extensions', 'openTracker');
            if (path.resolve(root).toLowerCase() !== path.resolve(expected).toLowerCase()) { message.textContent = 'Development installation detected. Update it manually.'; return; }
            try {
              if (fs.lstatSync(expected).isSymbolicLink()) { message.textContent = 'Development installation detected. Update it manually.'; return; }
              const helper = path.join(root, 'js', 'install-update.ps1');
              const child = cp.spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', helper, '-Archive', target, '-ExpectedHash', asset.digest.slice(7)], {detached:true, windowsHide:true, stdio:'ignore'});
              child.on('error', () => { reportFailure('Could not start the updater.'); });
              child.unref();
              message.textContent = 'Update ready. Close Premiere Pro to finish installation.';
              button.hidden = true;
            } catch (_) { reportFailure('Could not start the updater.'); }
          });
          stream.pipe(file);
        });
      });
    });
  });
})();
