/*
 * Talks to the local Python engine (backend/eavesdrop) on 127.0.0.1:31774.
 * In Premiere the panel starts the engine itself if it isn't running.
 */
(function () {
  'use strict';
  var PORT = 31774;
  var BASE = 'http://127.0.0.1:' + PORT;
  var child = null;

  function request(method, url, body, timeoutMs) {
    if (Backend.mock) return Backend.mock(method, url, body);
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      xhr.open(method, BASE + url, true);
      xhr.timeout = timeoutMs || 15000;
      xhr.setRequestHeader('Content-Type', 'application/json');
      xhr.onload = function () {
        var data = null;
        try { data = JSON.parse(xhr.responseText || 'null'); } catch (e) { data = null; }
        if (xhr.status >= 200 && xhr.status < 300) resolve(data);
        else reject(new Error((data && data.error) || ('Engine error ' + xhr.status)));
      };
      xhr.onerror = function () { reject(new Error('Engine offline')); };
      xhr.ontimeout = function () { reject(new Error('Engine timed out')); };
      xhr.send(body ? JSON.stringify(body) : null);
    });
  }

  function installInfo() {
    // install.ps1 writes %APPDATA%\Eavesdrop\install.json with the repo + venv paths
    return window.EVStore ? EVStore.get('install', null) : null;
  }

  var Backend = {
    mock: null,
    base: BASE,
    online: false,
    info: null,

    get: function (url) { return request('GET', url); },
    post: function (url, body, t) { return request('POST', url, body || {}, t); },

    status: function () {
      return request('GET', '/status', null, 3000).then(function (s) {
        Backend.online = true; Backend.info = s; return s;
      }, function (e) {
        Backend.online = false; throw e;
      });
    },

    /** Start pythonw -m eavesdrop.server from the installed venv. */
    start: function () {
      if (Backend.mock) return Promise.resolve(true);
      var info = installInfo();
      if (!CEP.node || !info || !info.python) {
        return Promise.reject(new Error('Engine not installed yet. Run install\\Install Eavesdrop.bat once.'));
      }
      var cp = CEP.node('child_process');
      var fs = CEP.node('fs');
      if (!fs.existsSync(info.python)) return Promise.reject(new Error('Python not found at ' + info.python + '. Re-run the installer.'));
      try {
        child = cp.spawn(info.python, ['-m', 'eavesdrop.server', '--port', String(PORT), '--parent-pid', String(CEP.node('process').pid)], {
          cwd: info.backend,
          detached: true,
          windowsHide: true,
          stdio: 'ignore'
        });
        child.unref();
      } catch (e) {
        return Promise.reject(e);
      }
      return Backend.waitOnline(25000);
    },

    waitOnline: function (ms) {
      var until = Date.now() + (ms || 20000);
      return new Promise(function (resolve, reject) {
        (function tick() {
          Backend.status().then(function () { resolve(true); }, function () {
            if (Date.now() > until) reject(new Error('Engine did not start. See %APPDATA%\\Eavesdrop\\backend.log'));
            else setTimeout(tick, 700);
          });
        })();
      });
    },

    ensure: function () {
      return Backend.status().then(function () { return true; }, function () { return Backend.start(); });
    },

    restart: function () {
      return request('POST', '/shutdown', {}, 2000).catch(function () {}).then(function () {
        return new Promise(function (r) { setTimeout(r, 800); });
      }).then(Backend.start);
    },

    /** Start a job and poll it. onProgress(job) is called on every tick. */
    run: function (url, body, onProgress, signal) {
      return Backend.post(url, body).then(function (job) {
        return Backend.poll(job.id, onProgress, signal);
      });
    },

    poll: function (jobId, onProgress, signal) {
      return new Promise(function (resolve, reject) {
        (function tick() {
          if (signal && signal.cancelled) {
            Backend.post('/jobs/' + jobId + '/cancel').catch(function () {});
            reject(new Error('Stopped'));
            return;
          }
          Backend.get('/jobs/' + jobId).then(function (job) {
            if (onProgress) onProgress(job);
            if (job.state === 'done') resolve(job.result);
            else if (job.state === 'error') reject(new Error(job.error || 'Engine job failed'));
            else if (job.state === 'cancelled') reject(new Error('Stopped'));
            else setTimeout(tick, 400);
          }, function (e) { reject(e); });
        })();
      });
    }
  };

  window.EVBackend = Backend;
})();
