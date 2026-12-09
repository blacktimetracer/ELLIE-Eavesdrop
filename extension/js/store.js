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

    /** Default drop folder for bulk MOGRTs: Documents\Eavesdrop MOGRTs (created on first use). */
    defaultDropDir: function () {
      if (!fs) return '';
      var docs = path.join(os.homedir(), 'Documents');
      var dir = path.join(fs.existsSync(docs) ? docs : os.homedir(), 'Eavesdrop MOGRTs');
      mkdirp(dir);
      return dir;
    },

    ensureDir: function (abs) { mkdirp(abs); return abs; },

    /**
     * .mogrt files in dir: [{path, folder, size, mtime}]. With subfolders on, every nested
     * folder is searched too (up to 12 levels) and folder is the name of the folder the file
     * sits in; folder is '' at the top level.
     */
    listMogrts: function (dir, subfolders) {
      if (!fs || !dir || !fs.existsSync(dir)) return [];
      var out = [];
      var maxDepth = subfolders === false ? 0 : 12;
      function walk(d, folders, depth) {
        var names = [];
        try { names = fs.readdirSync(d); } catch (e) { return; }
        names.forEach(function (n) {
          if (n.charAt(0) === '.' || n.charAt(0) === '~') return;
          var full = path.join(d, n), st;
          try { st = fs.statSync(full); } catch (e) { return; }
          if (st.isDirectory()) { if (depth < maxDepth) walk(full, folders.concat([n]), depth + 1); }
          else if (/\.mogrt$/i.test(n)) out.push({ path: full, folder: folders.length ? folders[folders.length - 1] : '', folders: folders.slice(), size: st.size, mtime: Math.round(st.mtimeMs) });
        });
      }
      walk(dir, [], 0);
      return out;
    },

    /** Watch a folder (and its subfolders) for changes. Returns a stop function. */
    watch: function (dir, fn) {
      if (!fs || !dir) return function () {};
      try {
        var w = fs.watch(dir, { recursive: true }, function (ev, name) { if (!name || /\.mogrt$/i.test(String(name))) fn(); });
        w.on('error', function () { /* folder removed */ });
        return function () { try { w.close(); } catch (e) { /* closed */ } };
      } catch (e) {
        return function () {};
      }
    },

    /** Show a folder in Explorer / Finder. */
    reveal: function (dir) {
      if (!fs || !dir) return;
      try {
        var cp = CEP.node('child_process');
        var proc = CEP.node('process');
        var cmd = proc.platform === 'win32' ? 'explorer' : 'open';
        cp.spawn(cmd, [dir], { detached: true, stdio: 'ignore' }).unref();
      } catch (e) { /* ignore */ }
    },

    /**
     * Save a data: URL (a MOGRT thumbnail) as a file under the data folder and return a file:// URL,
     * so library.json stays small. In a browser preview the data URL is returned as it is.
     */
    saveDataUrl: function (dataUrl, name) {
      var m = /^data:image\/([a-z0-9+]+);base64,(.*)$/i.exec(String(dataUrl || ''));
      if (!fs || !m) return dataUrl || null;
      try {
        var ext = m[1].toLowerCase().replace('jpeg', 'jpg').replace('svg+xml', 'svg');
        var abs = Store.path(name + '.' + ext);
        mkdirp(path.dirname(abs));
        fs.writeFileSync(abs, CEP.node('buffer').Buffer.from(m[2], 'base64'));
        return 'file:///' + encodeURI(abs.replace(/\\/g, '/').replace(/^\/+/, '')) + '?v=' + Date.now();
      } catch (e) {
        return dataUrl;
      }
    },

    exists: function (abs) { return fs ? fs.existsSync(abs) : false; },
    basename: function (p) { return String(p).split(/[\\/]/).pop(); },
    safeName: safeName
  };

  window.EVStore = Store;
})();
