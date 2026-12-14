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
  const root = decodeURIComponent(window.__adobe_cep__.getSystemPath('extension').replace(/^file:\/\//i, '')).replace(/^\/([A-Za-z]:)/, '$1');
  // A linked development checkout gets updates from disk, never from releases.
  const roaming = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming');
  const localPath = path.join(roaming, 'Adobe', 'CEP', 'extensions', 'openTracker');
  let linked = false;
  try {
    linked = fs.lstatSync(localPath).isSymbolicLink() &&
      fs.realpathSync(localPath).toLowerCase() === fs.realpathSync(root).toLowerCase();
  } catch (_) {}
  if (linked) {
    const brand = document.querySelector('.brand');
    const label = brand.querySelector('.brand-name');
    const watchers = [];
    let pending = false, delay;
    brand.title = 'Local build · Changes sync from ' + fs.realpathSync(root);
    brand.setAttribute('aria-label', brand.title);
    function reloadWhenSafe() {
      clearTimeout(delay);
      if (!pending) return;
      if (document.hidden || !window.otCanReload || !window.otCanReload()) {
        label.textContent = 'Reload pending';
        brand.title = 'Local edits saved. Reopen the panel after finishing your work.';
        return;
      }
      pending = false;
      window.location.reload();
    }
    function changed(event, file) {
      if (!file || !/\.(?:html|js|css|svg|png)$/i.test(String(file))) return;
      pending = true;
      clearTimeout(delay);
      delay = setTimeout(reloadWhenSafe, 950);
    }
    for (const dir of ['', 'js', 'css', 'icons']) {
      try {
        const watcher = fs.watch(path.join(root,dir), {persistent:false}, changed);
        watcher.on('error', () => watcher.close());
        watchers.push(watcher);
      } catch (_) {}
    }
    document.addEventListener('visibilitychange', reloadWhenSafe);
    window.addEventListener('beforeunload', () => {
      clearTimeout(delay);
      watchers.forEach(w => w.close());
    });
    return;
  }
  const manifest = fs.readFileSync(path.join(root, 'CSXS', 'manifest.xml'), 'utf8');
  const current = manifest.match(/ExtensionBundleVersion="([\d.]+)"/)[1];
  const api = 'https://api.github.com/repos/Ns345543/openTracker/releases/latest';
  const notice = document.getElementById('updateNotice');
  const message = document.getElementById('updateText');
  const button = document.getElementById('updateDownload');
  const dismiss = document.getElementById('updateDismiss');
  const progress = document.getElementById('updateProgress');
  const percent = document.getElementById('updatePercent');
  const meter = document.getElementById('updateMeter');
  function showProgress(value) {
    meter.hidden = value === null;
    if (value === null) return;
    if (value < 0) progress.removeAttribute('value');
    else progress.value = value;
    percent.textContent = value < 0 ? '' : value + '%';
  }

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

  let checking = false, dismissed = false, offered = '', timer;
  const checkButton = document.querySelector('.brand');
  checkButton.title = 'openTracker ' + current + ' · Check for updates';
  checkButton.setAttribute('aria-label', checkButton.title);
  checkButton.onclick = () => {
    dismissed = false;
    if (button.disabled || checking) notice.hidden = false;
    else check(true);
  };
  dismiss.onclick = () => { dismissed = true; notice.hidden = true; };
  notice.onkeydown = event => { if (event.key === 'Escape') dismiss.click(); };

  function latest() {
    return new Promise((resolve, reject) => {
      get(api, 3, (error, response) => {
        if (error) return reject(error);
        let data = '';
        response.setEncoding('utf8');
        response.on('error', reject);
        response.on('aborted', () => reject(new Error('Incomplete response')));
        response.on('data', chunk => {
          data += chunk;
          if (data.length > 1024 * 1024) response.destroy(new Error('Response too large'));
        });
        response.on('end', () => {
          try { resolve(JSON.parse(data)); } catch (err) { reject(err); }
        });
      });
    });
  }

  async function check(manual = false) {
    if (checking || button.disabled || dismissed) return;
    checking = true;
    clearTimeout(timer);
    let delay = 30 * 60 * 1000;
    if (manual) {
      notice.hidden = false;
      button.hidden = true;
      message.textContent = 'Checking for updates…';
    }
    try {
      const release = await latest();
      if (dismissed || button.disabled) return;
      if (!newer(release.tag_name) || release.draft || release.prerelease) {
        if (manual) message.textContent = 'openTracker ' + current + ' is up to date.';
        else notice.hidden = true;
        return;
      }
      const asset = (release.assets || []).find((a) => a.name === 'openTracker-win.zxp');
      if (!asset || !asset.browser_download_url || !/^sha256:[a-f0-9]{64}$/i.test(asset.digest || '')) throw new Error('Missing verified package');
      offered = release.tag_name;
      button.hidden = false;
      button.textContent = 'Download update';
      message.textContent = 'openTracker ' + release.tag_name.replace(/^v/, '') + ' is available.';

      const version = release.tag_name.replace(/^v/, '');
      const digest = asset.digest.slice(7).toLowerCase();
      const dir = path.join(os.tmpdir(), 'opentracker-update-' + digest);
      const target = path.join(dir, 'openTracker-win.zxp');
      const partial = target + '.part';
      function reportFailure(text) {
        showProgress(null);
        button.disabled = false;
        button.hidden = false;
        message.textContent = text;
        button.textContent = fs.existsSync(target) ? 'Retry installation' : 'Retry download';
      }
      function install() {
        showProgress(100);
        message.textContent = 'Installing openTracker ' + version + '…';
        try {
          const expected = path.join(req('process').env.APPDATA, 'Adobe', 'CEP', 'extensions', 'openTracker');
          if (path.resolve(root).toLowerCase() !== path.resolve(expected).toLowerCase() || fs.lstatSync(expected).isSymbolicLink()) {
            message.textContent = 'Install the downloaded ZXP manually for this location.';
            cp.execFile('explorer.exe', [dir], () => {});
            return;
          }
          const helper = path.join(root, 'js', 'install-update.ps1');
          cp.execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
            '-WindowStyle', 'Hidden', '-File', helper, '-Archive', target, '-ExpectedHash', digest,
            '-ExpectedVersion', version], {cwd:dir, windowsHide:true}, (error, stdout, stderr) => {
            let installed = false;
            try {
              const xml = fs.readFileSync(path.join(root, 'CSXS', 'manifest.xml'), 'utf8');
              installed = xml.includes('ExtensionBundleVersion="' + version + '"');
            } catch (_) {}
            if (!installed) {
              if (/Hash mismatch/i.test(stderr || '')) {
                fs.unlink(target, () => reportFailure('Package verification failed. Download again.'));
              } else reportFailure('Installation failed. Finish tracking and retry.');
              return;
            }
            clearTimeout(timer);
            message.textContent = 'openTracker ' + version + ' installed. Restart Premiere Pro to use it.';
            fs.unlink(target, () => {});
          });
        } catch (_) { reportFailure('Could not start the installer.'); }
      }
      const cached = fs.existsSync(target);
      if (cached) {
        button.textContent = 'Install update';
        message.textContent = 'openTracker ' + version + ' is downloaded and ready to install.';
      }
      notice.hidden = false;
      button.onclick = () => {
        if (button.disabled) return;
        button.disabled = true;
        button.hidden = true;
        if (fs.existsSync(target)) { install(); return; }
        showProgress(0);
        message.textContent = 'Downloading update…';
        try { fs.mkdirSync(dir, {recursive:true}); }
        catch (_) { reportFailure('Could not create the update folder.'); return; }
        get(asset.browser_download_url, 5, (err, stream) => {
          if (err) { reportFailure('Update download failed. Please try again.'); return; }
          const file = fs.createWriteStream(partial);
          const hash = crypto.createHash('sha256');
          const total = Number(stream.headers['content-length']) || Number(asset.size);
          let received = 0, previous = -2;
          stream.on('data', chunk => {
            hash.update(chunk);
            received += chunk.length;
            const value = total > 0 ? Math.min(99, Math.floor(received * 100 / total)) : -1;
            if (value !== previous) showProgress(value);
            previous = value;
          });
          req('stream').pipeline(stream, file, error => {
            if (error) { reportFailure('Download interrupted. Please retry.'); return; }
            if (hash.digest('hex') !== digest) { reportFailure('Update verification failed.'); return; }
            fs.rename(partial, target, renameError => {
              if (renameError) reportFailure('Could not save the update.');
              else install();
            });
          });
        });
      };
    } catch (error) {
      delay = 5 * 60 * 1000;
      if (!dismissed && !button.disabled && (manual || !offered)) {
        notice.hidden = false;
        message.textContent = 'Could not check for updates.';
        button.hidden = false;
        button.textContent = 'Retry';
        button.onclick = () => check(true);
      }
    } finally {
      checking = false;
      timer = setTimeout(check, delay);
    }
  }
  check();
})();
