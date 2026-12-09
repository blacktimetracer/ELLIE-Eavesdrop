/*
 * Persistent JSON storage shared with the backend:
 *   %APPDATA%\Eavesdrop\{settings,library,presets,rules}.json
 *   %APPDATA%\Eavesdrop\transcripts\<sequence>.json
 *   %APPDATA%\Eavesdrop\library\<style>\<file>.mogrt
 * Falls back to localStorage in a browser preview.
 */
(function () {
  'use strict';
  var fs = null, path = null, os = null;
  if (window.CEP && CEP.node) {
    try { fs = CEP.node('fs'); path = CEP.node('path'); os = CEP.node('os'); } catch (e) { fs = null; }
  }

  function baseDir() {
    if (!fs) return '';
    var env = CEP.node('process') ? CEP.node('process').env : {};
    var root = env.EAVESDROP_HOME || (env.APPDATA ? path.join(env.APPDATA, 'Eavesdrop') : path.join(os.homedir(), '.eavesdrop'));
    mkdirp(root);
    return root;
  }

  function mkdirp(dir) {
    if (!fs) return;
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { /* exists */ }
  }

  function safeName(s) { return String(s).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120); }

  var Store = {
    persistent: !!fs,
    dir: baseDir,

    path: function () {
      if (!fs) return '';
      var parts = Array.prototype.slice.call(arguments);
      return path.join.apply(path, [baseDir()].concat(parts));
    },

    get: function (name, fallback) {
      try {
        if (fs) {
          var p = Store.path(name + '.json');
          if (!fs.existsSync(p)) return fallback;
          var text = fs.readFileSync(p, 'utf8');
          // Windows PowerShell 5.1 writes UTF-8 with a byte-order mark, which JSON.parse rejects.
          if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
          return JSON.parse(text);
        }
        var raw = window.localStorage.getItem('eavesdrop:' + name);
        return raw ? JSON.parse(raw) : fallback;
      } catch (e) {
        console.warn('store.get', name, e);
        return fallback;
      }
    },

    set: function (name, value) {
      try {
        var json = JSON.stringify(value, null, 1);
        if (fs) {
          var p = Store.path(name + '.json');
          mkdirp(path.dirname(p));
          var tmp = p + '.tmp';
          fs.writeFileSync(tmp, json, 'utf8');
          fs.renameSync(tmp, p);
        } else {
          window.localStorage.setItem('eavesdrop:' + name, json);
        }
      } catch (e) {
        console.warn('store.set', name, e);
      }
    },

    transcriptKey: function (seqId) { return 'transcripts/' + safeName(seqId || 'none'); },

    /** Copy a file into the library folder. Returns the new absolute path. */
    importFile: function (src, subdir) {
      if (!fs) return src;
      var dir = Store.path('library', safeName(subdir));
      mkdirp(dir);
      var dest = path.join(dir, path.basename(src));
      if (path.resolve(src) !== path.resolve(dest)) fs.copyFileSync(src, dest);
      return dest;
    },

    removeDir: function (abs) {
      if (!fs || !abs) return;
      try { fs.rmSync(abs, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    },

    writeText: function (abs, text) {
      if (!fs) return false;
      mkdirp(path.dirname(abs));
      fs.writeFileSync(abs, text, 'utf8');
      return true;
    },

    readText: function (abs) {
      if (!fs) return null;
      return fs.readFileSync(abs, 'utf8');
    },

    tempFile: function (name) {
      if (!fs) return name;
      var dir = Store.path('cache');
      mkdirp(dir);
      return path.join(dir, safeName(name));
    },

    exists: function (abs) { return fs ? fs.existsSync(abs) : false; },
    basename: function (p) { return String(p).split(/[\\/]/).pop(); },
    safeName: safeName
  };

  window.EVStore = Store;
})();
