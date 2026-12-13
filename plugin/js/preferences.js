(function () {
  'use strict';

  const prefix = 'openTracker.preferences.';

  function get(key) {
    try {
      return JSON.parse(window.localStorage.getItem(prefix + key));
    } catch (_) {
      return null;
    }
  }

  function set(key, value) {
    try {
      window.localStorage.setItem(prefix + key, JSON.stringify(value));
    } catch (_) {
      // The panel still works if persistent storage is unavailable.
    }
  }

  function bindFields(ids) {
    ids.forEach((id) => {
      const field = document.getElementById(id);
      const saved = get(id);
      const checkbox = field.type === 'checkbox';
      if (checkbox && typeof saved === 'boolean') {
        field.checked = saved;
      } else if (typeof saved === 'string') {
        if (field.tagName === 'SELECT') {
          if (Array.from(field.options).some((option) => option.value === saved)) field.value = saved;
        } else if (saved !== '' && Number.isFinite(Number(saved))) {
          const value = Math.min(Number(field.max), Math.max(Number(field.min), Number(saved)));
          field.value = String(value);
        }
      }
      if (saved !== null) field.dispatchEvent(new Event('change'));
      const save = () => {
        if (checkbox || field.value !== '') set(id, checkbox ? field.checked : field.value);
      };
      field.addEventListener('change', save);
      if (field.type === 'range') field.addEventListener('input', save);
    });
  }

  window.otPreferences = {get, set, bindFields};
})();
