(function (global) {
  'use strict';

  const STORAGE_START = 'ot.tour.start';
  const STORAGE_PLACE = 'ot.tour.place';

  const TOURS = {
    start: [
      {
        sel: '#cardSelection',
        title: '1. Pick Timeline Footage',
        body: 'Select the video clip you want to track on the Premiere Pro timeline. Nested sequences are automatically unwrapped to source media.',
      },
      {
        sel: '#qPills',
        title: '2. Choose Tracking Resolution',
        body: 'Balanced (960 px wide) balances speed and precision. Enable radial lens distortion calibration for wide-angle or action cameras.',
      },
      {
        sel: '#btnTrack',
        title: '3. Solve 3D Camera Offline',
        body: 'Click Track 3D Camera. Keep Premiere open while the clip is processed locally.',
      },
    ],
    place: [
      {
        sel: '#viewWrap',
        title: '1. Inspect Solved 3D Points',
        body: 'Green crosses show solved 3D landmarks. Click any surface in Auto Surface mode, or drag the 3D gizmo arrows & rings to adjust orientation.',
      },
      {
        sel: '#methodPills',
        title: '2. Placement Tools',
        body: 'Switch between Auto Surface, Draw Box, Polygon, or Points selection modes depending on the surface geometry.',
      },
      {
        sel: '#ignorePanel',
        title: '3. Ignore Moving Subjects',
        body: 'Mask out walking people or cars around a frame or across the whole clip, then click Re-solve Camera without re-decoding video.',
      },
      {
        sel: '#layerSel',
        title: '4. Choose a Layer Above Footage',
        body: 'Select any graphic, video, or text clip above your tracked footage, pick 3D Plane or 2D Stick, and click Attach.',
      },
    ],
  };

  let curName = null;
  let curIdx = 0;

  function el(id) {
    return document.getElementById(id);
  }

  function render() {
    const steps = TOURS[curName];
    if (!steps || curIdx < 0 || curIdx >= steps.length) return stop();
    const step = steps[curIdx];
    if (step.sel === '#qPills') el('cardQuality').open = true;
    const target = document.querySelector(step.sel);
    const hl = el('tourHighlight');
    if (target && hl) {
      target.scrollIntoView({ behavior: 'auto', block: 'nearest' });
      const r = target.getBoundingClientRect();
      const card = document.querySelector('.tour-card');
      const above = r.top > window.innerHeight / 2;
      card.style.top = above ? '8px' : 'auto';
      card.style.bottom = above ? 'auto' : '8px';
      hl.style.left = Math.max(4, r.left - 3) + 'px';
      hl.style.top = Math.max(4, r.top - 3) + 'px';
      hl.style.width = Math.max(20, r.width + 6) + 'px';
      hl.style.height = Math.max(20, r.height + 6) + 'px';
      hl.style.display = 'block';
    } else if (hl) {
      hl.style.display = 'none';
    }

    el('tourStep').textContent = `STEP ${curIdx + 1} OF ${steps.length}`;
    el('tourTitle').textContent = step.title;
    el('tourBody').textContent = step.body;
    el('tourPrev').disabled = curIdx === 0;
    el('tourNext').textContent = curIdx === steps.length - 1 ? 'Finish' : 'Next';
    el('tourOverlay').hidden = false;
    document.querySelector('.tour-card').scrollTop = 0;
  }

  function start(name, force = false) {
    const key = name === 'place' ? STORAGE_PLACE : STORAGE_START;
    if (!force && localStorage.getItem(key) === '1') return;
    if (!TOURS[name]) return;
    curName = name;
    curIdx = 0;
    render();
  }

  function stop() {
    if (curName) {
      const key = curName === 'place' ? STORAGE_PLACE : STORAGE_START;
      localStorage.setItem(key, '1');
    }
    curName = null;
    el('tourOverlay').hidden = true;
  }

  function init() {
    window.addEventListener("resize", () => { if (curName) render(); });
    el('tourSkip').onclick = stop;
    el('tourPrev').onclick = () => {
      if (curIdx > 0) { curIdx--; render(); }
    };
    el('tourNext').onclick = () => {
      const steps = TOURS[curName] || [];
      if (curIdx + 1 < steps.length) { curIdx++; render(); }
      else stop();
    };
  }

  function maybe(name) {
    start(name, false);
  }

  global.OtTour = { start, maybe, stop, init };
})(window);
