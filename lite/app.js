/* OXYGEN Lite — app shell, sign-in and API client.
   ───────────────────────────────────────────────────────────────
   Talks to the Apps Script web app as a JSON API from a different
   origin. Two things make that work, and both are load-bearing:

   1. Content-Type is text/plain. Apps Script does not answer CORS
      preflight requests, and text/plain is a "simple" type, so the
      browser sends the POST directly without one. Switching this to
      application/json WILL break every call.

   2. The POST is answered with a 302 to script.googleusercontent.com
      which the browser follows itself. So every call is two round
      trips — fetch each dataset once and keep it, rather than calling
      per keystroke.

   Verified against the live /exec from https://cdoa.github.io before
   this file was written.                                           */

(function () {
  'use strict';

  // ▼▼▼ APP URL — must match the deployment the website embeds ▼▼▼
  var EXEC = 'https://script.google.com/macros/s/AKfycbzrnL4jWaOYxUiyrco-lJTeb3Txvi471xl6SBI7p_tQW-NGighahdVNywhEGpGh4Ndr/exec';
  // ▲▲▲ APP URL ▲▲▲

  var STORE = 'oxygen_lite_session';

  // ── Session ────────────────────────────────────────────────
  // localStorage, not sessionStorage: the whole point of Lite is that
  // you open it twice a week and it still knows you. The server keeps
  // the matching record for 30 days (AuthService.SESSION_TTL_SEC), so
  // the two expiries are deliberately the same length.
  function loadSession() {
    try {
      var raw = localStorage.getItem(STORE);
      if (!raw) return null;
      var s = JSON.parse(raw);
      if (!s || !s.token) return null;
      if (s.exp && Number(s.exp) <= Date.now()) { clearSession(); return null; }
      return s;
    } catch (e) { return null; }
  }
  function saveSession(s) {
    try { localStorage.setItem(STORE, JSON.stringify(s)); } catch (e) {}
  }
  function clearSession() {
    try { localStorage.removeItem(STORE); } catch (e) {}
  }

  // ── API ────────────────────────────────────────────────────
  function api(action, data) {
    var s = loadSession();
    return fetch(EXEC, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: action,
        data: data || {},
        token: s ? s.token : ''
      })
    }).then(function (res) {
      if (!res.ok) throw new Error('The server replied ' + res.status + '.');
      return res.json();
    }).then(function (out) {
      if (!out || out.success !== true) {
        var msg = (out && out.error) || 'The request failed.';
        var err = new Error(msg);
        if (/Access denied/i.test(msg)) err.signedOut = true;
        throw err;
      }
      return out.data;
    });
  }

  // ── Elements ───────────────────────────────────────────────
  var $ = function (id) { return document.getElementById(id); };
  var signin = $('signin'), app = $('app'), view = $('view');
  var pin = $('pin'), msg = $('pin-msg'), submit = $('pin-submit');
  var title = $('view-title'), sub = $('view-sub');
  var installEvent = null;

  // ── Sign in ────────────────────────────────────────────────
  $('pin-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var value = pin.value.trim();
    if (!value) { say('Enter your PIN.', true); pin.focus(); return; }
    submit.disabled = true;
    say('Checking\u2026', false);

    api('auth.verifyPin', { pin: value }).then(function (d) {
      saveSession({
        token: d.token, email: d.email, role: d.role,
        exp: Date.now() + 30 * 24 * 60 * 60 * 1000
      });
      pin.value = ''; say('', false);
      enterApp();
    }).catch(function (err) {
      say(err.message, true);
      pin.select();
    }).then(function () { submit.disabled = false; });
  });

  function say(text, isError) {
    msg.textContent = text;
    msg.className = 'msg' + (isError ? ' err' : '');
  }

  // ── Shell ──────────────────────────────────────────────────
  function enterApp() {
    signin.hidden = true;
    app.hidden = false;
    show('home');
  }
  function leaveApp() {
    clearSession();
    app.hidden = true;
    signin.hidden = false;
    say('', false);
    pin.focus();
  }

  var TABS = {
    home:     { title: 'Home',     sub: 'Confident Daffodils', render: renderHome },
    flats:    { title: 'Flats',    sub: 'Owners and residents', render: stub('units.getAll', 'Search 136 flats by number or owner, and open one for dues, contact and vehicles.') },
    lpg:      { title: 'LPG',      sub: 'Monthly readings',     render: stub('lpg.getMonth', 'Readings by month with consumption and amount, searchable by flat.') },
    vehicles: { title: 'Vehicles', sub: 'Number plate lookup',  render: stub('forms.getVehicleRegistry', 'Type any part of a plate and get the flat, the owner and a call button.') },
    more:     { title: 'More',     sub: 'Forms and account',    render: renderMore }
  };

  function show(name) {
    var t = TABS[name]; if (!t) return;
    title.textContent = t.title;
    sub.textContent = t.sub;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('is-active', on);
      if (on) { b.setAttribute('aria-current', 'page'); } else { b.removeAttribute('aria-current'); }
    });
    view.innerHTML = '';
    t.render(view);
  }

  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
    b.addEventListener('click', function () { show(b.getAttribute('data-tab')); });
  });

  // ── Views ──────────────────────────────────────────────────
  function el(html) { var d = document.createElement('div'); d.innerHTML = html.trim(); return d.firstChild; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }

  function loading(node, what) {
    node.appendChild(el('<div class="state"><div class="spinner"></div><p>' + esc(what) + '</p></div>'));
  }
  function failed(node, err) {
    node.innerHTML = '';
    node.appendChild(el(
      '<div class="state err"><h2>Could not load</h2><p>' + esc(err.message) + '</p></div>'
    ));
    if (err.signedOut) {
      var b = el('<button type="button" class="ghost">Sign in again</button>');
      b.addEventListener('click', leaveApp);
      node.appendChild(b);
    }
  }

  // Money arrives in several shapes depending on the route; show a
  // number when it clearly is one and the raw value otherwise, rather
  // than guessing and printing something false.
  function rupees(v) {
    if (v == null) return null;
    if (typeof v === 'object') v = (v.balance != null ? v.balance : v.amount != null ? v.amount : v.closing);
    if (v == null) return null;
    var n = Number(String(v).replace(/[^0-9.\-]/g, ''));
    if (!isFinite(n)) return null;
    return '\u20B9' + n.toLocaleString('en-IN', { maximumFractionDigits: 0 });
  }

  function renderHome(node) {
    loading(node, 'Loading the dashboard\u2026');
    api('dashboard.data', {}).then(function (d) {
      node.innerHTML = '';
      var bal = rupees(d && d.balance);
      if (bal) {
        node.appendChild(el(
          '<div class="card"><div class="klabel">BANK BALANCE</div>' +
          '<div class="big">' + esc(bal) + '</div>' +
          '<div class="row"><span>Working year</span><span>' + esc(d.viewYear || d.activeYear || '') + '</span></div></div>'
        ));
      }
      var units = (d && d.units && d.units.length) || 0;
      var owners = (d && d.owners && d.owners.length) || 0;
      var tenants = (d && d.tenants && d.tenants.length) || 0;
      node.appendChild(el(
        '<div class="card"><div class="klabel">REGISTER</div><div class="grid2">' +
        '<div class="stat"><b>' + units + '</b><span>Units</span></div>' +
        '<div class="stat"><b>' + owners + '</b><span>Owners</span></div>' +
        '<div class="stat"><b>' + tenants + '</b><span>Tenants</span></div>' +
        '<div class="stat"><b>' + ((d && d.payments && d.payments.length) || 0) + '</b><span>Payments</span></div>' +
        '</div></div>'
      ));
      node.appendChild(el(
        '<div class="state"><p>Live data, read straight from OXYGEN.<br>' +
        'Defaulters, flats, vehicles and LPG come next.</p></div>'
      ));
    }).catch(function (err) { failed(node, err); });
  }

  function stub(action, what) {
    return function (node) {
      loading(node, 'Checking the connection\u2026');
      api(action, {}).then(function (d) {
        var n = Array.isArray(d) ? d.length
              : (d && d.vehicles && d.vehicles.length) != null ? d.vehicles.length : null;
        node.innerHTML = '';
        node.appendChild(el(
          '<div class="state"><h2>Connected</h2><p>' +
          (n != null ? '<code>' + esc(action) + '</code> returned ' + n + ' records.<br><br>' : '<code>' + esc(action) + '</code> answered.<br><br>') +
          esc(what) + '</p></div>'
        ));
      }).catch(function (err) { failed(node, err); });
    };
  }

  function renderMore(node) {
    var s = loadSession() || {};
    node.appendChild(el(
      '<div class="card"><div class="klabel">ACCOUNT</div>' +
      '<div class="row" style="margin-top:12px"><span>Signed in as</span><span>' + esc(s.role || s.email || 'Member') + '</span></div>' +
      '<div class="row"><span>Session ends</span><span>' +
      esc(s.exp ? new Date(Number(s.exp)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown') +
      '</span></div></div>'
    ));

    if (installEvent) {
      var add = el('<button type="button" class="ghost">Add to Home Screen</button>');
      add.addEventListener('click', function () {
        installEvent.prompt();
        installEvent = null;
        add.remove();
      });
      node.appendChild(add);
    }

    var full = el('<a class="ghost" style="display:flex;align-items:center;justify-content:center;text-decoration:none" href="' + esc(EXEC) + '" target="_blank" rel="noopener">Open the full OXYGEN app</a>');
    node.appendChild(full);

    var out = el('<button type="button" class="ghost">Sign out</button>');
    out.addEventListener('click', function () {
      api('auth.signOut', {}).catch(function () {}).then(leaveApp);
    });
    node.appendChild(out);

    node.appendChild(el(
      '<div class="state"><p>Lite is view&#8209;only. Payments, imports and settings live in the full app.</p></div>'
    ));
  }

  // ── Boot ───────────────────────────────────────────────────
  window.addEventListener('beforeinstallprompt', function (e) {
    e.preventDefault();
    installEvent = e;
  });

  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () {
      navigator.serviceWorker.register('sw.js', { scope: './' }).catch(function () {});
    });
  }

  if (loadSession()) { enterApp(); } else { signin.hidden = false; }
})();
