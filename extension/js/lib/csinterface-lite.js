/*
 * Minimal CEP bridge (the parts of Adobe's CSInterface.js that Eavesdrop uses).
 * Outside Premiere (a plain browser preview) CEP.available is false and the
 * panel switches to its built-in demo data.
 */
(function () {
  'use strict';
  var cep = window.__adobe_cep__;
  var nodeRequire = null;
  try {
    nodeRequire = (window.cep_node && window.cep_node.require) || (typeof require === 'function' ? require : null);
  } catch (e) { nodeRequire = null; }

  function fileUrlToPath(u) {
    if (!u) return '';
    var p = decodeURIComponent(String(u).replace(/^file:\/{2,3}/, ''));
    if (/^[A-Za-z]:/.test(p)) p = p.replace(/\//g, '\\');
    else if (p[0] !== '/') p = '/' + p;
    return p;
  }

  window.CEP = {
    available: !!cep,
    node: nodeRequire,

    evalScript: function (script) {
      return new Promise(function (resolve) {
        if (!cep) { resolve('EvalScript error.'); return; }
        cep.evalScript(script, function (res) { resolve(res); });
      });
    },

    extensionPath: function () {
      return cep ? fileUrlToPath(cep.getSystemPath('extension')) : '';
    },

    userDataPath: function () {
      return cep ? fileUrlToPath(cep.getSystemPath('userData')) : '';
    },

    hostEnv: function () {
      try { return cep ? JSON.parse(cep.getHostEnvironment()) : null; } catch (e) { return null; }
    },

    openURL: function (url) {
      if (window.cep && window.cep.util && window.cep.util.openURLInDefaultBrowser) window.cep.util.openURLInDefaultBrowser(url);
      else window.open(url, '_blank');
    },

    /** Native open dialog. Returns an array of paths (empty if cancelled). */
    openDialog: function (opts) {
      opts = opts || {};
      if (!(window.cep && window.cep.fs)) return Promise.resolve([]);
      var r = window.cep.fs.showOpenDialogEx(!!opts.multiple, !!opts.folder, opts.title || 'Open', opts.initialPath || '', opts.types || [], opts.label || '');
      return Promise.resolve(r && r.err === 0 ? (r.data || []) : []);
    },

    /** Native save dialog. Returns a path or ''. */
    saveDialog: function (opts) {
      opts = opts || {};
      if (!(window.cep && window.cep.fs)) return Promise.resolve('');
      var r = window.cep.fs.showSaveDialogEx(opts.title || 'Save', opts.initialPath || '', opts.types || [], opts.defaultName || '');
      return Promise.resolve(r && r.err === 0 ? (r.data || '') : '');
    },

    /** Subscribe to Premiere/CEP events (e.g. 'com.adobe.csxs.events.ThemeColorChanged'). */
    on: function (type, fn) {
      if (cep) cep.addEventListener(type, fn);
    }
  };
})();
