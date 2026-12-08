/*
 * Calls into the ExtendScript side (jsx/eavesdrop.jsx). Every host function
 * takes one JSON argument and returns {ok, data} or {ok:false, error}.
 */
(function () {
  'use strict';

  var Host = {
    mock: null, // set by mock.js in a browser preview

    call: function (fn, args) {
      if (Host.mock) return Host.mock(fn, args || {});
      var payload = JSON.stringify(JSON.stringify(args || {}));
      var script = 'typeof EV_call === "function" ? EV_call(' + JSON.stringify(fn) + ',' + payload + ') : "{\\"ok\\":false,\\"error\\":\\"Eavesdrop host script not loaded\\"}"';
      return CEP.evalScript(script).then(function (res) {
        var parsed;
        try { parsed = JSON.parse(res); } catch (e) {
          throw new Error('Premiere returned: ' + String(res).slice(0, 200));
        }
        if (!parsed.ok) throw new Error(parsed.error || 'Premiere scripting error');
        return parsed.data;
      });
    },

    /** Load the host script explicitly (the manifest also loads it). */
    boot: function () {
      if (Host.mock || !CEP.available) return Promise.resolve();
      var p = CEP.extensionPath().replace(/\\/g, '/') + '/jsx/eavesdrop.jsx';
      return CEP.evalScript('try{ if (typeof EV_call !== "function") $.evalFile("' + p + '"); "ok" }catch(e){ String(e) }');
    }
  };

  window.EVHost = Host;
})();
