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

  // THE build number. There is one OXYGEN, and this is the version of
  // it — not a number for the phone app and another for the server.
  // Earlier drafts showed both and made the reader reconcile them;
  // that is exactly the complication this avoids. Anything out of step
  // is a problem for the app to report in a sentence, never a second
  // number for someone to compare.
  //
  // Raise this, lite/version.json and cdoa/oxygen-code's VERSION file
  // together: they are three copies of one fact.
  var O2_BUILD = '1.21';

  // NOTE ON BANK DETAILS
  // They are deliberately NOT in this file. cdoa/oxygen is a PUBLIC
  // repository and everything here is served to anyone who asks, so a
  // constant holding the association's account number and IFSC would
  // publish them to the world.
  // They live in CONFIG.BANK on the server and arrive through
  // bank.getDetails, which requires a valid member session. The
  // desktop Dashboard reads the same route, so there is one source.
  // If that route cannot be reached, the card shows the balance alone
  // rather than falling back to a copy baked in here.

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
    // Signing out must not leave another member's register in memory.
    try { dropMemo(); } catch (e) {}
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
    home:     { title: 'Home',     sub: 'Confident Daffodils',  render: renderHome },
    flats:    { title: 'Flats',    sub: 'Owners and residents', render: renderFlats },
    lpg:      { title: 'LPG',      sub: 'Readings by flat',     render: renderLpg },
    vehicles: { title: 'Vehicles', sub: 'Number plate lookup',  render: renderVehicles },
    forms:    { title: 'Forms/Docs', sub: 'Forms and archive',  render: renderForms }
  };

  // Detail views live inside a tab rather than as tabs of their own, so
  // the bar keeps showing where you are and Back means "up", not "last".
  var back = null;
  function setBack(fn, label) {
    back = fn;
    var b = document.getElementById('backbtn');
    // Putting Back away has to put the burger back too. The old code
    // only removed the button, which left the thing it displaced
    // hidden for the rest of the session — harmless when that was a
    // decorative logo, not harmless now it is the way into the menu.
    if (!fn) {
      if (b) b.remove();
      var bb = document.getElementById('menubtn');
      if (bb) bb.hidden = false;
      return;
    }
    if (!b) {
      b = el('<button type="button" id="backbtn" class="backbtn" aria-label="Back"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg></button>');
      b.addEventListener('click', function () { if (back) back(); });
      document.querySelector('.appbar').insertBefore(b, document.getElementById('menubtn'));
    }
    var burger = document.getElementById('menubtn');
    if (burger) burger.hidden = !!fn;
    if (label) b.setAttribute('aria-label', label);
  }

  // Every screen fetches before it can draw, and they all draw into
  // the same element. Tap Vehicles, then More before the registry
  // arrives, and the late callback cleared the view and painted
  // Vehicles over the top of More — which is why it "skipped" to the
  // wrong tab, and why it behaved the second time, when the answer
  // was already cached and no late callback was coming.
  //
  // Each render takes a ticket. A callback holding a stale one has
  // been overtaken and must not touch the view.
  var viewSeq = 0;
  function newView() { return ++viewSeq; }
  function current(seq) { return seq === viewSeq; }

  function show(name) {
    var t = TABS[name]; if (!t) return;
    setBack(null);
    title.textContent = t.title;
    sub.textContent = t.sub;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
      var on = b.getAttribute('data-tab') === name;
      b.classList.toggle('is-active', on);
      if (on) { b.setAttribute('aria-current', 'page'); } else { b.removeAttribute('aria-current'); }
    });
    view.innerHTML = '';
    t.render(view, newView());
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

  function renderHome(node, seq) {
    loading(node, 'Loading\u2026');
    // Both go out together, so the extra route costs no extra wait.
    // If bank.getDetails is not deployed yet, fall back rather than
    // failing the whole screen.
    once('bank', 'bank.getDetails', {}).catch(function () { return null; })
      .then(function (bankInfo) { if (current(seq)) paintHome(node, bankInfo, seq); });
  }

  function paintHome(node, BANK, seq) {
    cached('dir', fetchDirectory, null, function (d, isStale, at) {
      if (!current(seq)) return;
      node.innerHTML = '';
      var bal = (d && d.balance) || {};
      var amount = rupees(bal.amount);
      var asOn = bal.date ? String(bal.date) : '';

      // Two separate things, deliberately not one card. The balance is
      // information for a member. The account details are meant to be
      // pasted to a new owner or tenant — and the association's balance
      // is no part of that, which is why it is not among them.
      var balCard = el('<div class="card"><div class="klabel">BANK BALANCE</div></div>');
      balCard.appendChild(el('<div class="big">' + esc(amount || '\u2014') + '</div>'));
      if (asOn) balCard.appendChild(el('<p class="dim">as on ' + esc(asOn) + '</p>'));
      node.appendChild(balCard);

      var card = el('<div class="card"><div class="klabel">ACCOUNT DETAILS</div></div>');
      if (BANK) {
        var lines = [
          ['Bank',           BANK.bank],
          ['Branch',         BANK.branch],
          ['Account Name',   BANK.name],
          ['Account Number', BANK.account],
          ['IFSC Code',      BANK.ifsc]
        ];
        var dl = el('<div class="bank"></div>');
        lines.forEach(function (l) {
          dl.appendChild(el('<div class="brow"><span>' + esc(l[0]) + '</span><b>' + esc(l[1]) + '</b></div>'));
        });
        card.appendChild(dl);
        var btn = el('<button type="button" class="copybtn">' + COPY_ICON +
                     '<span class="copylabel">Copy Bank Details</span></button>');
        btn.addEventListener('click', function () { copyBank(lines, btn, BANK.name); });
        card.appendChild(btn);
      } else {
        card.appendChild(el('<p class="dim">Account details could not be loaded. ' +
          'They come from the server, so they are never stored in this app.</p>'));
      }
      node.appendChild(card);

      // Counts come from the server, against the full records.
      //
      // An earlier version worked them out here from the trimmed copy
      // and got all three wrong. Owners simply repeated Units, one row
      // per flat. Tenants counted every row in the sheet, including
      // residents who had moved out. And occupancy used
      // indexOf('occupied'), which matches "Unoccupied" too, so it read
      // 100% no matter what. None of those were visible without real
      // data behind them.
      var allUnits = (d && d.units) || [];
      var c = (d && d.counts) || null;
      if (!c) {
        // Older server (the dashboard.data fallback): derive what can
        // be derived honestly, and leave out what cannot.
        var occ = 0, uno = 0;
        allUnits.forEach(function (u) {
          if (String(u.occ) === 'Unoccupied') uno++;
          else if (String(u.occ) === 'Occupied') occ++;
        });
        c = { units: allUnits.length, occupied: occ, unoccupied: uno, tenanted: null };
      }
      // Three figures that add up: every flat is occupied or it is not.
      // A "Tenanted" count sat beside them counting something else
      // entirely — rows in the Tenants sheet, stale ones included —
      // so it neither reconciled with the other three nor answered a
      // question anyone was asking.
      // Occupancy is measured against the flats whose status is
      // actually known. Counting a blank cell as occupied is exactly
      // the fault that once made this card read 100%.
      var known = (c.occupied || 0) + (c.unoccupied || 0);
      var pct = known ? Math.round((c.occupied || 0) / known * 100) + '%' : '\u2014';

      node.appendChild(el(
        '<div class="card"><div class="klabel">REGISTER</div><div class="grid2">' +
        '<div class="stat"><b>' + (c.units || 0) + '</b><span>Units</span></div>' +
        '<div class="stat"><b>' + (c.occupied || 0) + '</b><span>Occupied</span></div>' +
        '<div class="stat"><b>' + (c.unoccupied || 0) + '</b><span>Unoccupied</span></div>' +
        '<div class="stat"><b>' + pct + '</b><span>Occupancy</span></div>' +
        '</div></div>'
      ));
      if (c.unknownOcc) {
        node.appendChild(el('<p class="dim" style="margin:8px 0 0">' + c.unknownOcc +
          (c.unknownOcc === 1 ? ' flat has' : ' flats have') +
          ' no occupancy recorded, and are left out of the percentage.</p>'));
      }

      // One footer line, not two. Home already reported how fresh the
      // data was; the build belongs beside it rather than as a second
      // date for the reader to hold in their head.
      var foot = el('<p class="foot"></p>');
      node.appendChild(foot);
      paintFoot(foot, isStale, at);
    }, function (err) { if (current(seq)) failed(node, err); });
  }

  // The build date comes from the server and effectively never
  // changes, so it is fetched once, kept on disk, and shown from there
  // on every later open. The request rides alongside the directory
  // fetch rather than after it, so it costs no extra waiting.
  function buildDate() {
    var hit = diskRead('ver');
    if (hit && hit.data) {
      once('ver', function () { return Promise.resolve(hit.data); });
      api('help.getVersionInfo', {}).then(function (v) { diskWrite('ver', v); }).catch(function () {});
      return Promise.resolve(hit.data);
    }
    return once('ver', function () { return api('help.getVersionInfo', {}); })
      .then(function (v) { diskWrite('ver', v); return v; })
      .catch(function () { return null; });
  }

  function paintFoot(foot, isStale, at) {
    var data = isStale ? 'saved copy from ' + agoText(at) + ', refreshing\u2026'
                       : 'data updated ' + agoText(at);
    foot.textContent = 'O2 ' + O2_BUILD + ' \u00b7 ' + data;
    buildDate().then(function (v) {
      if (!v || !v.built_at) return;
      foot.textContent = 'O2 ' + O2_BUILD + ' \u00b7 built ' + v.built_at + ' \u00b7 ' + data;
    });
  }

  // Plain text, because WhatsApp mangles anything else: no markdown,
  // no tabs, no non-breaking spaces. Label: value, one per line.
  function bankText(lines, accountName) {
    var out = [accountName || 'Bank details', 'Bank details for payments', ''];
    lines.forEach(function (l) { out.push(l[0] + ': ' + l[1]); });
    return out.join('\n');
  }

  var COPY_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<rect x="9" y="9" width="11" height="11" rx="2"></rect>' +
    '<path d="M5 15V5a2 2 0 0 1 2-2h8"></path></svg>';

  function copyBank(lines, btn, accountName) {
    copyText(bankText(lines, accountName), btn, 'Copy Bank Details');
  }

  // One copy button for the whole app: bank details and form links.
  function copyText(text, btn, restoreLabel) {
    // Only the label changes, so the icon stays put and the button
    // does not resize under the finger mid-tap.
    var label = btn.querySelector('.copylabel');
    var done = function (ok) {
      if (label) label.textContent = ok ? 'Copied' : 'Press and hold to copy';
      btn.classList.toggle('ok', !!ok);
      if (!ok) showFallback(text);
      setTimeout(function () {
        if (label) label.textContent = restoreLabel;
        btn.classList.remove('ok');
      }, 3200);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
      return;
    }
    // Older iOS Safari has no async clipboard in some contexts.
    try {
      var ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      ta.setSelectionRange(0, text.length);
      var ok = document.execCommand('copy');
      document.body.removeChild(ta);
      done(ok);
    } catch (e) { done(false); }
  }

  // If the browser refuses to copy, show the text so it can be
  // selected by hand rather than leaving a dead button.
  function showFallback(text) {
    var box = document.getElementById('copy-fallback');
    if (box) box.remove();
    box = el('<div class="card" id="copy-fallback"><div class="klabel">SELECT AND COPY</div>' +
             '<pre class="plain">' + esc(text) + '</pre></div>');
    view.appendChild(box);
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

  // ── Shared data ────────────────────────────────────────────
  // Every call is two round trips (the 302 to googleusercontent), so
  // each dataset is fetched once per session and filtered in memory.
  // 136 units is nothing to search client-side and everything to
  // re-request on each keystroke.
  var memo = {};
  var DISK = 'oxygen_lite_cache_v1';

  function once(key, action, data) {
    if (!memo[key]) {
      var run = (typeof action === 'function') ? action() : api(action, data);
      memo[key] = run.catch(function (e) { delete memo[key]; throw e; });
    }
    return memo[key];
  }

  // The directory every screen shares.
  //
  // lite.getDirectory is purpose-built for Lite: balance, units,
  // owners, tenants and nothing else. dashboard.data is the
  // Dashboard's payload — it reconciles the whole bank history, reads
  // every payment row and returns thousands of them, of which Lite
  // used only the count.
  //
  // The fallback is deliberate, not defensive clutter: GitHub Pages
  // publishes this file the moment it is pushed, while the Apps
  // Script deployment is a separate manual step. Between the two,
  // a phone would ask for a route the server does not have yet. Both
  // return the same field names for everything Lite reads.
  function fetchDirectory() {
    return api('lite.getDirectory', {}).catch(function () {
      return api('dashboard.data', {});
    });
  }

  function diskRead(key) {
    try {
      var all = JSON.parse(localStorage.getItem(DISK) || '{}');
      return all[key] || null;
    } catch (e) { return null; }
  }
  function diskWrite(key, data) {
    try {
      var all = JSON.parse(localStorage.getItem(DISK) || '{}');
      all[key] = { at: Date.now(), data: data };
      localStorage.setItem(DISK, JSON.stringify(all));
    } catch (e) { /* quota or private mode — caching is optional */ }
  }
  function dropMemo() {
    memo = {};
    // The directory holds members' names and phone numbers. Signing
    // out must not leave it on the device for the next person.
    try { localStorage.removeItem(DISK); } catch (e) {}
  }

  // Render what we had immediately, then replace it when the network
  // answers. dashboard.data walks the whole bank history, so a cold
  // call genuinely takes seconds; showing the last known answer first
  // is the difference between "instant" and "spinning".
  function cached(key, action, data, onData, onFail) {
    var hit = diskRead(key);
    var painted = false;
    if (hit && hit.data) { painted = true; onData(hit.data, true, hit.at); }
    once(key, action, data).then(function (fresh) {
      diskWrite(key, fresh);
      onData(fresh, false, Date.now());
    }).catch(function (err) {
      if (!painted) { onFail(err); }
    });
  }

  function agoText(at) {
    if (!at) return '';
    var s2 = Math.max(0, Math.round((Date.now() - at) / 1000));
    if (s2 < 60) return 'just now';
    if (s2 < 3600) return Math.round(s2 / 60) + ' min ago';
    if (s2 < 86400) return Math.round(s2 / 3600) + ' h ago';
    return Math.round(s2 / 86400) + ' d ago';
  }

  // The directory from dashboard.data keys its unit on `u`, full
  // records from units.profile on `unit_id`. One grouper, either key.
  function byUnit(list, key) {
    var m = {};
    (list || []).forEach(function (r) {
      var u = String(r[key || 'u'] || '').toUpperCase();
      if (!u) return;
      (m[u] = m[u] || []).push(r);
    });
    return m;
  }
  function firstPhone(p) { return String(p || '').trim().split(/\s+/)[0] || ''; }

  // Phones are stored as 10 digits, or 12 with the country code.
  function telHref(raw) {
    var d = String(raw || '').replace(/\D/g, '');
    if (d.length === 10) return '+91' + d;
    if (d.length === 12 && d.indexOf('91') === 0) return '+' + d;
    if (d.length === 11 && d.indexOf('0') === 0) return '+91' + d.slice(1);
    return d ? '+' + d : '';
  }
  function telText(raw) {
    var h = telHref(raw);
    if (!h) return '';
    var d = h.replace(/\D/g, '');
    return d.length === 12 ? '+' + d.slice(0, 2) + ' ' + d.slice(2, 7) + ' ' + d.slice(7) : h;
  }

  function searchBox(placeholder, id, onInput) {
    var wrap = el(
      '<div class="search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="M16.5 16.5 21 21"/></svg>' +
      '<label class="sr" for="' + id + '">' + esc(placeholder) + '</label>' +
      '<input id="' + id + '" type="search" autocomplete="off" autocapitalize="characters" placeholder="' + esc(placeholder) + '"></div>'
    );
    var input = wrap.querySelector('input');
    var t = null;
    input.addEventListener('input', function () {
      clearTimeout(t);
      t = setTimeout(function () { onInput(input.value); }, 90);
    });
    return { node: wrap, input: input };
  }

  // ── Flats ──────────────────────────────────────────────────
  // Built entirely from the dashboard payload, which already carries
  // a trimmed directory (unit, names, phones) for its own search box.
  // An earlier version called units.getAll, owners.getAll and
  // tenants.getAll on top of it: three more heavy round trips for
  // data the app had already downloaded.
  function renderFlats(node, seq) {
    loading(node, 'Loading the register\u2026');
    cached('dir', fetchDirectory, null, function (d, isStale, at) {
      if (!current(seq)) return;
      var units = (d && d.units) || [];
      var owners = byUnit(d && d.owners), tenants = byUnit(d && d.tenants);
      node.innerHTML = '';

      var list = el('<div class="list"></div>');
      var count = el('<p class="count"></p>');
      var box = searchBox('Flat number or name', 'flat-q', paint);
      node.appendChild(box.node);
      node.appendChild(count);
      node.appendChild(list);

      function paint(q) {
        q = String(q || '').trim().toLowerCase();
        var rows = units.filter(function (u) {
          if (!q) return true;
          var id = String(u.id || '').toLowerCase();
          if (id.indexOf(q) > -1) return true;
          var key = String(u.id || '').toUpperCase();
          var names = (owners[key] || []).concat(tenants[key] || [])
            .map(function (x) { return String(x.n || '') + ' ' + String(x.p || ''); })
            .join(' ').toLowerCase();
          return names.indexOf(q) > -1;
        });
        count.textContent = rows.length + (rows.length === 1 ? ' flat' : ' flats') +
          (isStale ? ' \u00b7 saved copy, refreshing\u2026' : '');
        list.innerHTML = '';
        if (!rows.length) {
          list.appendChild(el('<div class="state"><p>No flat matches that.</p></div>'));
          return;
        }
        rows.forEach(function (u) {
          var key = String(u.id || '').toUpperCase();
          var o = (owners[key] || [])[0], t = (tenants[key] || [])[0];
          var who = (o && o.n) || (t && t.n) || '\u2014';
          var sub2 = t ? 'Tenanted \u00b7 ' + t.n : (u.occ || 'Owner occupied');
          var row = el(
            '<button type="button" class="rowbtn">' +
              '<span class="pill">' + esc(u.id) + '</span>' +
              '<span class="rowtext"><strong>' + esc(who) + '</strong><small>' + esc(sub2) + '</small></span>' +
              '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>' +
            '</button>'
          );
          row.addEventListener('click', function () { openFlat(u.id); });
          list.appendChild(row);
        });
      }
      paint(box.input.value);
    }, function (err) { if (current(seq)) failed(node, err); });
  }

  function openFlat(unitId) {
    var seq = newView();
    title.textContent = unitId;
    sub.textContent = 'Flat';
    setBack(function () { show('flats'); }, 'Back to flats');
    view.innerHTML = '';
    var node = view;
    loading(node, 'Loading ' + unitId + '\u2026');

    Promise.all([
      api('units.profile', { unit_id: unitId }),
      api('payments.getMonthlyHistory', { unit_id: unitId }).catch(function () { return []; }),
      once('dir', fetchDirectory).catch(function () { return null; })
    ]).then(function (r) {
      if (!current(seq)) return;
      var p = r[0] || {}, history = r[1] || [];
      var activeYear = Number((r[2] && (r[2].viewYear || r[2].activeYear))) || 0;
      node.innerHTML = '';
      var u = p.unit || {};
      sub.textContent = [u.tower ? 'Tower ' + u.tower : '', u.occupancy || '']
        .filter(Boolean).join(' \u00b7 ') || 'Flat';

      (p.owners || []).forEach(function (o) { node.appendChild(personCard('OWNER', o)); });
      (p.tenants || []).forEach(function (t) { node.appendChild(personCard('TENANT', t)); });
      if (!(p.owners || []).length && !(p.tenants || []).length) {
        node.appendChild(el('<div class="card"><p class="dim">No owner or tenant on record for this flat.</p></div>'));
      }

      var veh = [];
      (p.owners || []).forEach(function (o) { veh = veh.concat(parseVeh(o.vehicles_4w, '4W'), parseVeh(o.vehicles_2w, '2W')); });
      (p.tenants || []).forEach(function (t) { veh = veh.concat(parseVeh(t.vehicle_4w, '4W'), parseVeh(t.vehicle_2w, '2W')); });
      if (veh.length) {
        var vc = el('<div class="card"><div class="klabel">VEHICLES</div></div>');
        veh.forEach(function (v) {
          vc.appendChild(el(
            '<div class="vrow"><strong>' + esc(v.reg || '\u2014') + '</strong>' +
            '<small>' + esc([v.make, v.model, v.colour].filter(Boolean).join(' \u00b7 ') || v.wheels) + '</small></div>'
          ));
        });
        node.appendChild(vc);
      }

      if (history.length) {
        // Split by what the money was for. A flat can be square on
        // maintenance and months behind on waste, and a single merged
        // total said neither — it just added them up.
        var TYPES = ['Maintenance', 'LPG', 'Waste Management'];
        var seen = {};
        history.forEach(function (m) {
          (m.payments || []).forEach(function (pp) {
            if (pp && pp.payment_type) seen[String(pp.payment_type)] = 1;
          });
        });
        // Anything else recorded against this flat still gets a tab,
        // rather than quietly vanishing from the total it used to be in.
        Object.keys(seen).forEach(function (t) {
          if (TYPES.indexOf(t) === -1) TYPES.push(t);
        });

        function verifiedFor(m, type) {
          var tot = 0;
          (m.payments || []).forEach(function (pp) {
            if (String(pp.payment_type) !== type) return;
            if (String(pp.status) !== 'Verified') return;
            tot += Number(pp.amount) || 0;
          });
          return tot;
        }

        var hc = el('<div class="card"><div class="klabel">PAYMENTS RECEIVED</div></div>');

        // All three categories at once. The chips below choose whose
        // year-by-year breakdown you are reading, but the split itself
        // should not need a tap to see.
        var sums = el('<div class="catsum"></div>');
        TYPES.forEach(function (t) {
          var tot = 0;
          history.forEach(function (m) { tot += verifiedFor(m, t); });
          var cell = el('<div class="cat"><b></b><span></span></div>');
          cell.querySelector('b').textContent = rupees(tot) || '\u20B90';
          cell.querySelector('span').textContent = (t === 'Waste Management' ? 'Waste' : t);
          sums.appendChild(cell);
        });
        hc.appendChild(sums);

        var tabs = el('<div class="chips tight"></div>');
        var yearsBox = el('<div></div>');
        hc.appendChild(tabs);
        hc.appendChild(yearsBox);

        var nowD = new Date(), nowY = nowD.getFullYear(), nowM = nowD.getMonth() + 1;

        // A year is only "all paid" once it is OVER. On 2 January the
        // year in progress owes one month, and covering that one month
        // is not the same as settling the year — reporting it as "All
        // paid" told people a flat owed nothing for eleven months that
        // had not been billed yet. The year in progress says how far
        // along it is and never claims to be finished.
        function yearState(y) {
          y = Number(y);
          if (!y)        return { kind: 'unknown', due: 0 };
          if (y < nowY)  return { kind: 'past',    due: 12 };
          if (y === nowY) return { kind: 'current', due: nowM };
          return { kind: 'future', due: 0 };
        }

        var suspect = 0;
        history.forEach(function (m) {
          if (monthLooksWrong(m.month)) suspect++;
        });

        function drawYears(type) {
          yearsBox.innerHTML = '';
          var byYear = {};
          history.forEach(function (m) {
            var bits = String(m.month || '').split('-');
            var y = bits[0] || '\u2014';
            var amt = verifiedFor(m, type);
            if (!byYear[y]) byYear[y] = { months: {}, total: 0, rows: 0 };
            byYear[y].months[Number(bits[1])] = amt;
            byYear[y].total += amt;
            if (amt > 0) byYear[y].rows++;
          });
          var years = Object.keys(byYear).sort().reverse();
          var any = false;

          years.forEach(function (y) {
            var g = byYear[y];
            var st = yearState(y);
            var due = st.due;
            var paid = 0, i;
            for (i = 1; i <= due; i++) if (g.months[i] > 0) paid++;
            if (!due && !g.rows) return;   // nothing owed, nothing paid
            any = true;

            // Months covered anywhere in the year, not just the ones
            // that have come due — a flat that paid the whole of this
            // year up front has covered twelve, and saying "1 of 1 so
            // far" would hide eleven of them.
            var inYear = 0;
            for (i = 1; i <= 12; i++) if (g.months[i] > 0) inYear++;

            var tag;
            if (st.kind === 'past') {
              tag = inYear === 12
                ? '<span class="tag ok">\u2713 All paid</span>'
                : '<span class="tag due">' + inYear + ' of 12 paid</span>';
            } else if (st.kind === 'current') {
              if (paid < due) {
                // Behind: say by how much against what has come due.
                tag = '<span class="tag due">' + paid + ' of ' + due + ' so far</span>';
              } else if (inYear === 12) {
                // The whole year is covered, in advance. That IS settled.
                tag = '<span class="tag ok">\u2713 All 12 paid</span>';
              } else {
                // Square on what is owed, with some of the year to come.
                tag = '<span class="tag ok">\u2713 Up to date \u00b7 ' +
                      inYear + ' of 12</span>';
              }
            } else if (st.kind === 'future') {
              // Paying ahead is normal here: the bank pipeline walks a
              // lump sum forward past months that are already paid, so
              // months land in future years by design.
              tag = '<span class="tag adv">' + g.rows +
                    (g.rows === 1 ? ' month' : ' months') + ' in advance</span>';
            } else {
              tag = '<span class="tag">' + g.rows +
                    (g.rows === 1 ? ' month' : ' months') + '</span>';
            }

            var body = el('<div class="yrbody"></div>');
            var last = Math.max(due, 0);
            for (i = 12; i >= 1; i--) {
              var amt = g.months[i];
              if (!(amt > 0) && i > last) continue;
              var key = y + '-' + (i < 10 ? '0' + i : i);
              var bad = monthLooksWrong(key);
              if (amt > 0) {
                body.appendChild(el(
                  '<div class="row' + (bad ? ' flagrow' : '') + '"><span>' +
                  (bad ? '\u26A0 ' : '') + esc(MONTHS[i - 1]) + '</span><span>' +
                  esc(rupees(amt)) + '</span></div>'
                ));
              } else {
                body.appendChild(el(
                  '<div class="row missing"><span>' + esc(MONTHS[i - 1]) +
                  '</span><span>not received</span></div>'
                ));
              }
            }
            body.hidden = true;   // every year starts closed

            var head = el(
              '<button type="button" class="yr" aria-expanded="false">' +
                '<svg class="yrchev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>' +
                '<span class="yrname">' + esc(y) + '</span>' + tag +
                '<b>' + esc(rupees(g.total) || '\u20B90') + '</b>' +
              '</button>'
            );
            head.addEventListener('click', function () {
              var nowOpen = body.hidden;
              body.hidden = !nowOpen;
              head.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
              head.querySelector('.yrchev').classList.toggle('open', nowOpen);
            });
            yearsBox.appendChild(head);
            yearsBox.appendChild(body);
          });

          if (!any) {
            yearsBox.appendChild(el('<div class="state"><p>Nothing recorded for ' +
              esc(type) + ' on this flat.</p></div>'));
          }
          if (suspect) {
            yearsBox.appendChild(el('<p class="warn">' + suspect +
              (suspect === 1 ? ' month is' : ' months are') +
              ' dated far outside any plausible range. Lite shows what is ' +
              'stored \u2014 check the Payments sheet for ' + esc(unitId) + '.</p>'));
          }
        }

        TYPES.forEach(function (t, i) {
          var chip = el('<button type="button" class="chip' + (i === 0 ? ' on' : '') + '">' +
                        esc(t === 'Waste Management' ? 'Waste' : t) + '</button>');
          chip.addEventListener('click', function () {
            Array.prototype.forEach.call(tabs.children, function (x) { x.classList.remove('on'); });
            chip.classList.add('on');
            drawYears(t);
          });
          tabs.appendChild(chip);
        });
        drawYears(TYPES[0]);
        node.appendChild(hc);
      }
    }).catch(function (err) { failed(node, err); });
  }

  // A Drive share link is not an image URL. Same transform the desktop
  // uses in UnitProfile.html, so both show the same picture; the file
  // itself is made link-viewable server-side by _ensurePhotoSharing
  // when units.profile is read, which is why it loads without the
  // viewer being signed in to Google.
  function photoUrl(link, size) {
    if (!link) return '';
    var m = String(link).match(/[-\w]{25,}/);
    if (m && String(link).indexOf('drive.google') > -1) {
      return 'https://drive.google.com/thumbnail?id=' + m[0] + '&sz=w' + (size || 400);
    }
    return link;
  }

  // Freezing the page behind an overlay.
  //
  // `body { overflow: hidden }` looked like the obvious way and was
  // wrong here: html and body are both height:100%, so hiding the
  // overflow collapses the scrollable height and the position is lost
  // the moment the overlay opens — scrolling back afterwards had
  // nothing to scroll to, and every photo sent the page to the top.
  //
  // Pinning the body and offsetting it by the current scroll keeps the
  // page looking exactly as it did, and the offset is the position to
  // put back.
  function lockScroll(y) {
    var b = document.body.style;
    b.position = 'fixed';
    b.top = (-y) + 'px';
    b.left = '0';
    b.right = '0';
    b.width = '100%';
  }
  function unlockScroll(y) {
    var b = document.body.style;
    b.position = ''; b.top = ''; b.left = ''; b.right = ''; b.width = '';
    // Reading a layout property forces the reflow. Without it the
    // scroll height is still the collapsed one from a moment ago, so
    // scrollTo is clamped to zero and the page jumps to the top —
    // which is exactly what it did.
    void document.body.offsetHeight;
    window.scrollTo(0, y);
  }

  // ── Photo viewer ───────────────────────────────────────────
  // Closes three ways, because people reach for different ones: the
  // button, the backdrop, and Escape. The button exists so the way out
  // is visible — tapping outside is discoverable only if you already
  // expect it.
  //
  // Focus moves to the close button and returns to the photo
  // afterwards, so the keyboard does not lose its place, and the page
  // behind is frozen so it cannot scroll under the overlay.
  function openPhoto(url, who) {
    var prev = document.activeElement;
    var scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    var box = el(
      '<div class="lightbox" role="dialog" aria-modal="true" aria-label="Photo of ' + esc(who || 'resident') + '">' +
        '<button type="button" class="lb-close" aria-label="Close photo">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
        '</button>' +
        '<img class="lb-img" alt="' + esc(who || '') + '" referrerpolicy="no-referrer" src="' + esc(url) + '">' +
      '</div>'
    );
    function shut() {
      document.removeEventListener('keydown', onKey);
      unlockScroll(scrollY);
      if (box.parentNode) box.parentNode.removeChild(box);
      // preventScroll, or restoring focus to the avatar drags the page
      // back to it and undoes the position we just put back.
      if (prev && prev.focus) {
        try { prev.focus({ preventScroll: true }); } catch (e) { prev.focus(); }
      }
    }
    function onKey(e) {
      if (e.key === 'Escape' || e.keyCode === 27) { e.preventDefault(); shut(); }
    }
    // Only the backdrop closes, not the photo itself — otherwise
    // tapping the thing you came to look at dismisses it.
    box.addEventListener('click', function (e) { if (e.target === box) shut(); });
    box.querySelector('.lb-close').addEventListener('click', shut);
    box.querySelector('.lb-img').addEventListener('error', function () {
      box.querySelector('.lb-img').replaceWith(el('<p class="lb-fail">That photo could not be loaded.</p>'));
    });
    document.addEventListener('keydown', onKey);
    lockScroll(scrollY);
    document.body.appendChild(box);
    box.querySelector('.lb-close').focus();
  }

  function initials(name) {
    var parts = String(name || '').replace(/^(Mr|Mrs|Ms|Dr)\.?\s+/i, '').trim().split(/[\s/]+/);
    var a = (parts[0] || '').charAt(0), b = (parts[1] || '').charAt(0);
    return (a + b).toUpperCase() || '?';
  }

  function personCard(kind, p) {
    var c = el('<div class="card"><div class="klabel">' + esc(kind) + '</div></div>');
    var head = el('<div class="phead"></div>');
    var url = photoUrl(p.profile_picture);
    var ini = function () { return el('<div class="avatar ini">' + esc(initials(p.name)) + '</div>'); };
    if (url) {
      // A real button, not an image with a click handler: it is
      // focusable, reachable by keyboard and announced as a control.
      var btn = el('<button type="button" class="avatar-btn" aria-label="View photo of ' +
                   esc(p.name || 'resident') + '"></button>');
      // referrerpolicy matters: Drive refuses the thumbnail for some
      // referrers. A photo that will not load falls back to initials
      // rather than leaving a broken frame on the card — and the
      // button goes with it, since there is nothing to open.
      var img = el('<img class="avatar" alt="" loading="lazy" referrerpolicy="no-referrer" src="' + esc(url) + '">');
      img.addEventListener('error', function () {
        if (btn.parentNode) btn.parentNode.replaceChild(ini(), btn);
      });
      btn.appendChild(img);
      btn.addEventListener('click', function () {
        openPhoto(photoUrl(p.profile_picture, 1200), p.name);
      });
      head.appendChild(btn);
    } else {
      head.appendChild(ini());
    }
    // Name, role and number together under the photo; Call and Email
    // as two small round buttons at the edge.
    //
    // They were full-width bars stacked beneath, which made the two
    // secondary actions the largest thing on a card about a person.
    // They are still 44px across — the smallest a finger should have
    // to find — but they no longer outweigh the face and the name.
    var meta = el('<div class="pmeta"></div>');
    meta.appendChild(el('<div class="pname">' + esc(p.name || '\u2014') + '</div>'));
    if (p.exec_member_title) meta.appendChild(el('<div class="prole">' + esc(p.exec_member_title) + '</div>'));
    if (p.phone) meta.appendChild(el('<div class="pphone">' + esc(telText(p.phone)) + '</div>'));
    head.appendChild(meta);

    var tel = telHref(p.phone);
    if (tel || p.email) {
      var acts = el('<div class="pacts"></div>');
      if (tel) {
        acts.appendChild(el(
          '<a class="iact call" href="tel:' + esc(tel) + '" aria-label="Call ' + esc(p.name || 'this resident') + '">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 4h3.5l1.5 4-2 1.5a12 12 0 0 0 5.5 5.5L15 13l4 1.5V18a2 2 0 0 1-2.2 2A15.5 15.5 0 0 1 3 6.2 2 2 0 0 1 5 4z"/></svg></a>'
        ));
      }
      if (p.email) {
        acts.appendChild(el(
          '<a class="iact" href="mailto:' + esc(p.email) + '" aria-label="Email ' + esc(p.name || 'this resident') + '">' +
          '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3.5 6.5 8.5 6 8.5-6"/></svg></a>'
        ));
      }
      head.appendChild(acts);
    }
    c.appendChild(head);
    return c;
  }

  function parseVeh(json, wheels) {
    try {
      var a = JSON.parse(json || '[]');
      if (!a || !a.length) return [];
      return a.filter(function (v) { return v && (v.reg || v.make || v.model); })
              .map(function (v) { v.wheels = wheels; return v; });
    } catch (e) { return []; }
  }

  // A payment stamped years into the future is a data-entry or import
  // error, not a prepayment. Lite shows it ANYWAY — hiding a real row
  // would be worse than a confusing one — but marks it, because the
  // year-filtered views elsewhere skip it entirely and it can sit
  // unnoticed for a long time. Next year is legitimate, so the line is
  // drawn one year past the year OXYGEN is working in.
  // A month in the future is NOT a wrong date. The bank pipeline
  // allocates a lump sum forward past months that are already paid —
  // up to 48 months of walking, plus up to 24 months covered in one
  // go — so a payment booked three or four years out is the system
  // working as designed, not a typo. Only flag what that mechanism
  // could not have produced.
  function monthLooksWrong(monthKey) {
    var y = Number(String(monthKey || '').split('-')[0]);
    if (!y) return false;
    var nowY = new Date().getFullYear();
    return y > nowY + 6 || y < nowY - 25;
  }

  var MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
  function niceDay(ymd) {
    var b = String(ymd || '').split('-');
    if (b.length < 3) return '';
    var mi = Number(b[1]) - 1;
    return Number(b[2]) + ' ' + (MONTHS[mi] || b[1]);
  }
  function monthName(m) {
    var s2 = String(m || ''), bits = s2.split('-');
    if (bits.length < 2) return s2 || '\u2014';
    var i = Number(bits[1]) - 1;
    return (MONTHS[i] || bits[1]) + ' ' + bits[0];
  }

  // ── Vehicles ───────────────────────────────────────────────
  // Plates are written inconsistently (spaces, dashes, case), so both
  // the query and the stored value are stripped to alphanumerics
  // before comparing. "kl01ab", "KL 01 AB" and "1234" all hit.
  function plateKey(s2) { return String(s2 || '').toUpperCase().replace(/[^A-Z0-9]/g, ''); }

  function renderVehicles(node, seq) {
    loading(node, 'Loading the vehicle registry\u2026');
    var people = {};
    // The directory is usually already cached from Home; if not, a
    // missing phone only costs the Call button, so it never blocks.
    once('dir', fetchDirectory).then(function (d) {
      people = byUnit((d && d.owners || []).concat(d && d.tenants || []));
    }).catch(function () {});

    cached('registry', 'forms.getVehicleRegistry', {}, function (r, isStale, at) {
      if (!current(seq)) return;
      var reg = (r && r.vehicles) || [];
      node.innerHTML = '';
      var box = searchBox('Number plate, e.g. 1234', 'veh-q', paint);
      var hint = el('<p class="count"></p>');
      var out = el('<div class="list"></div>');
      node.appendChild(box.node);
      node.appendChild(hint);
      node.appendChild(out);

      function paint(q) {
        var key = plateKey(q);
        out.innerHTML = '';
        if (!key) {
          hint.textContent = reg.length + ' vehicles on record' +
            (isStale ? ' \u00b7 saved copy, refreshing\u2026' : '');
          out.appendChild(el('<div class="state"><p>Type any part of a number plate.<br>Spaces and case do not matter.</p></div>'));
          return;
        }
        var hits = reg.filter(function (v) { return plateKey(v.reg).indexOf(key) > -1; });
        hint.textContent = hits.length + (hits.length === 1 ? ' match' : ' matches');
        if (!hits.length) {
          out.appendChild(el('<div class="state"><p>No vehicle on record matches <b>' + esc(q) + '</b>.</p></div>'));
          return;
        }
        hits.slice(0, 25).forEach(function (v) {
          var unit = String(v.unit_id || '').toUpperCase();
          var card = el('<div class="card vcard"></div>');
          card.appendChild(el('<div class="plate">' + esc(v.reg || '\u2014') + '</div>'));
          card.appendChild(el('<div class="dim">' +
            esc([v.make, v.model, v.colour, v.wheels].filter(Boolean).join(' \u00b7 ')) + '</div>'));
          var jump = el(
            '<button type="button" class="rowbtn inner">' +
              '<span class="pill">' + esc(v.unit_id || '?') + '</span>' +
              '<span class="rowtext"><strong>' + esc(v.name || '\u2014') + '</strong><small>' + esc(v.who || '') + '</small></span>' +
              '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>' +
            '</button>'
          );
          jump.addEventListener('click', function () { if (v.unit_id) openFlat(v.unit_id); });
          card.appendChild(jump);
          var match = (people[unit] || []).filter(function (x) {
            return String(x.n || '').indexOf(String(v.name || '')) > -1;
          })[0] || (people[unit] || [])[0];
          var tel = match && telHref(firstPhone(match.p));
          if (tel) card.appendChild(el('<a class="act primary-act wide" href="tel:' + esc(tel) +
            '">Call ' + esc(v.who === 'Tenant' ? 'the tenant' : 'the owner') + '</a>'));
          out.appendChild(card);
        });
        if (hits.length > 25) out.appendChild(el('<p class="count">Showing 25 of ' + hits.length + '. Type more to narrow it.</p>'));
      }
      paint(box.input.value);
    }, function (err) { failed(node, err); });
  }

  // ── LPG ────────────────────────────────────────────────────
  // One month at a time. lpg.getYear would hand over every reading
  // for all 136 units at once — roughly 1,600 rows — to show twelve.
  // Each month is fetched on demand and kept, so flicking back and
  // forth costs nothing after the first look.
  //
  // "Paid" means a payment_date exists. That is how LPGReadings.html
  // decides it on the desktop (isPaid = d && d.payment_date), and the
  // two must not disagree; paid_status carries 'Verified'/'Pending',
  // which is a different question.

  // ── LPG ───────────────────────────────────────────────────
  // Built like Flats: the register first, one flat at a time after
  // that. The month picker is gone — nobody arrives knowing which
  // month they want; they arrive knowing which flat.
  function renderLpg(node, seq) {
    loading(node, 'Loading the register\u2026');
    cached('dir', fetchDirectory, null, function (d, isStale, at) {
      if (!current(seq)) return;
      var units = (d && d.units) || [];
      var owners = byUnit(d && d.owners), tenants = byUnit(d && d.tenants);
      node.innerHTML = '';

      var list = el('<div class="list"></div>');
      var count = el('<p class="count"></p>');
      var box = searchBox('Flat number or name', 'lpg-q', paint);
      node.appendChild(box.node);
      node.appendChild(count);
      node.appendChild(list);

      function paint(q) {
        q = String(q || '').trim().toLowerCase();
        var rows = units.filter(function (u) {
          if (!q) return true;
          var id = String(u.id || '').toLowerCase();
          if (id.indexOf(q) > -1) return true;
          var key = String(u.id || '').toUpperCase();
          var names = (owners[key] || []).concat(tenants[key] || [])
            .map(function (x) { return String(x.n || '') + ' ' + String(x.p || ''); })
            .join(' ').toLowerCase();
          return names.indexOf(q) > -1;
        });
        count.textContent = rows.length + (rows.length === 1 ? ' flat' : ' flats') +
          (isStale ? ' \u00b7 saved copy, refreshing\u2026' : '');
        list.innerHTML = '';
        if (!rows.length) {
          list.appendChild(el('<div class="state"><p>No flat matches that.</p></div>'));
          return;
        }
        rows.forEach(function (u) {
          var key = String(u.id || '').toUpperCase();
          var o = (owners[key] || [])[0], t = (tenants[key] || [])[0];
          var who = (t && t.n) || (o && o.n) || '\u2014';
          var row = el(
            '<button type="button" class="rowbtn">' +
              '<span class="pill">' + esc(u.id) + '</span>' +
              '<span class="rowtext"><strong>' + esc(who) + '</strong>' +
              '<small>' + esc(t ? 'Tenant' : 'Owner') + '</small></span>' +
              '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>' +
            '</button>'
          );
          row.addEventListener('click', function () { openLpg(u.id); });
          list.appendChild(row);
        });
      }
      paint(box.input.value);
    }, function (err) { if (current(seq)) failed(node, err); });
  }

  function openLpg(unitId) {
    var seq = newView();
    title.textContent = unitId;
    sub.textContent = 'LPG readings';
    setBack(function () { show('lpg'); }, 'Back to LPG');
    view.innerHTML = '';
    var node = view;
    loading(node, 'Loading ' + unitId + '\u2026');

    api('lpg.getUnitHistory', { unit_id: unitId }).then(function (rows) {
      if (!current(seq)) return;
      node.innerHTML = '';
      rows = rows || [];
      if (!rows.length) {
        node.appendChild(el('<div class="state"><h2>No readings</h2>' +
          '<p>Nothing has been recorded for ' + esc(unitId) + '.</p></div>'));
        return;
      }

      // ── Totals, all time ──
      var billed = 0, received = 0, gas = 0, unpaid = 0;
      rows.forEach(function (r) {
        billed += Number(r.amount) || 0;
        gas    += Number(r.consumed) || 0;
        if (r.live_paid_amount !== null && r.live_paid_amount !== undefined) {
          received += Number(r.live_paid_amount) || 0;
        }
        if (r.live_status === 'Unpaid') unpaid++;
      });

      var sc = el('<div class="card"><div class="klabel">LPG, ALL TIME</div></div>');
      sc.appendChild(el('<div class="big">' + esc(rupees(billed) || '\u20B90') + '</div>'));
      sc.appendChild(el('<div class="grid2" style="margin-top:12px">' +
        '<div class="stat"><b>' + rows.length + '</b><span>Readings</span></div>' +
        '<div class="stat"><b>' + esc(rupees(received) || '\u20B90') + '</b><span>Received</span></div>' +
        '<div class="stat"><b>' + unpaid + '</b><span>Unpaid</span></div>' +
        '<div class="stat"><b>' + (Math.round(gas * 1000) / 1000) + '</b><span>NM\u00B3 total</span></div>' +
        '</div>'));
      node.appendChild(sc);

      // ── Year by year, collapsed, exactly as the flat's payments ──
      var hc = el('<div class="card"><div class="klabel">READINGS</div></div>');
      var byYear = {};
      rows.forEach(function (r) {
        var y = String(r.year || '\u2014');
        if (!byYear[y]) byYear[y] = [];
        byYear[y].push(r);
      });

      Object.keys(byYear).sort().reverse().forEach(function (y) {
        var g = byYear[y].slice().sort(function (a, b) { return (b.month || 0) - (a.month || 0); });
        var tot = 0, paid = 0, owing = 0;
        g.forEach(function (r) {
          tot += Number(r.amount) || 0;
          if (r.live_status === 'Paid' || r.live_status === 'Mismatch') paid++;
          if (r.live_status === 'Unpaid') owing++;
        });

        // A month still Pending is not yet due, so it is not a debt.
        // Only a month the service itself calls Unpaid gets the amber.
        var tag = paid === g.length
          ? '<span class="tag ok">\u2713 All paid</span>'
          : '<span class="tag' + (owing ? ' due' : '') + '">' +
            paid + ' of ' + g.length + ' paid</span>';

        var body = el('<div class="yrbody"></div>');
        g.forEach(function (r) {
          var st = r.live_status || 'Pending';
          var cls = (st === 'Paid') ? 'paid' : (st === 'Pending' ? '' : 'due');
          var card = el('<div class="lrow"></div>');
          card.appendChild(el(
            '<div class="lhead">' +
              '<span class="pill sm">' + esc(MONTHS[(r.month || 1) - 1] || '?') + '</span>' +
              '<span class="lname">' + esc(rupees(r.amount) || '\u2014') + '</span>' +
              (r.flagged ? '<span class="flag" title="Flagged">\u26A0</span>' : '') +
              '<span class="chipst ' + cls + '">' + esc(st) + '</span>' +
            '</div>'
          ));
          var prev = (r.previous_reading === null || r.previous_reading === undefined) ? '\u2014' : r.previous_reading;
          var curr = (r.current_reading === null || r.current_reading === undefined) ? '\u2014' : r.current_reading;
          card.appendChild(el(
            '<div class="lmeta">' +
              '<span>' + esc(prev) + ' \u2192 ' + esc(curr) + '</span>' +
              '<span>' + esc(r.consumed === null || r.consumed === undefined ? '\u2014' : r.consumed) + ' NM\u00B3</span>' +
              '<span class="when">' + esc(niceDay(r.live_payment_date)) + '</span>' +
            '</div>'
          ));
          body.appendChild(card);
        });
        body.hidden = true;   // every year starts closed

        var head = el(
          '<button type="button" class="yr" aria-expanded="false">' +
            '<svg class="yrchev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 5l7 7-7 7"/></svg>' +
            '<span class="yrname">' + esc(y) + '</span>' + tag +
            '<b>' + esc(rupees(tot) || '\u20B90') + '</b>' +
          '</button>'
        );
        head.addEventListener('click', function () {
          var nowOpen = body.hidden;
          body.hidden = !nowOpen;
          head.setAttribute('aria-expanded', nowOpen ? 'true' : 'false');
          head.querySelector('.yrchev').classList.toggle('open', nowOpen);
        });
        hc.appendChild(head);
        hc.appendChild(body);
      });
      node.appendChild(hc);
    }, function (err) { if (current(seq)) failed(node, err); });
  }

  // ── Forms/Docs ────────────────────────────────────────────
  // The forms the association actually asks people to fill in, each
  // with the link to hand on — sending the link is what most of these
  // are for, so Copy Link sits beside Open rather than behind a menu.
  var FORM_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true">' +
    '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/><path d="M9 12h6M9 16h6"/></svg>';

  function renderForms(node, seq) {
    var forms = el('<div class="formlist"></div>');
    var loading = el('<p class="dim">Loading the forms\u2026</p>');
    node.appendChild(loading);
    node.appendChild(forms);

    api('forms.getLinks', {}).then(function (list) {
      if (!current(seq)) return;
      loading.remove();
      if (!list || !list.length) {
        forms.appendChild(el('<p class="dim">No forms are set up yet.</p>'));
        return;
      }
      list.forEach(function (f) {
        var row = el('<div class="formrow"></div>');

        var open = el('<a class="formopen" target="_blank" rel="noopener noreferrer"></a>');
        open.href = f.url;
        open.appendChild(el('<span class="fi">' + FORM_ICON + '</span>'));
        open.appendChild(el('<span class="ft"></span>'));
        open.querySelector('.ft').textContent = f.label || f.key;

        var copy = el('<button type="button" class="formcopy">' + COPY_ICON +
                      '<span class="copylabel">Copy Link</span></button>');
        copy.addEventListener('click', function () {
          copyText(f.url, copy, 'Copy Link');
        });

        row.appendChild(open);
        row.appendChild(copy);
        forms.appendChild(row);
      });
    }, function (e) {
      if (!current(seq)) return;
      loading.className = 'warn';
      loading.textContent = 'The forms could not be loaded. ' + (e && e.message ? e.message : '');
    });

    // ── Archive ──
    node.appendChild(el('<div class="archhead"><span>ARCHIVE</span></div>'));
    var docs = el('<div class="docwrap"><p class="dim">Looking for the documents folder\u2026</p></div>');
    node.appendChild(docs);

    api('docs.list', {}).then(function (d) {
      if (!current(seq)) return;
      docs.textContent = '';
      if (!d || d.configured === false) {
        docs.appendChild(el(
          '<p class="dim">No documents folder has been set up yet. ' +
          'Add one in Settings \u2192 Documents in the full app.</p>'
        ));
        return;
      }
      var items = d.items || [];
      if (!items.length) {
        docs.appendChild(el('<p class="dim">The documents folder is empty.</p>'));
        return;
      }
      items.forEach(function (it) {
        var a = el('<a class="docrow" target="_blank" rel="noopener noreferrer"></a>');
        a.href = it.url;
        a.appendChild(el('<span class="di">' +
          (it.kind === 'folder'
            ? '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 7h6l2 2.5h10V19H3z"/></svg>'
            : '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/></svg>') +
          '</span>'));
        var t = el('<span class="dt"></span>');
        t.appendChild(el('<b></b>'));
        t.querySelector('b').textContent = it.name;
        var meta = [it.updated, it.size].filter(Boolean).join(' \u00b7 ');
        if (meta) { var m = el('<i></i>'); m.textContent = meta; t.appendChild(m); }
        a.appendChild(t);
        docs.appendChild(a);
      });
    }, function (e) {
      if (!current(seq)) return;
      docs.textContent = '';
      docs.appendChild(el('<p class="warn"></p>'));
      docs.querySelector('.warn').textContent =
        'The documents could not be loaded. ' + (e && e.message ? e.message : '');
    });
  }

  // ── The menu drawer ───────────────────────────────────────
  // What used to be the More tab. None of it is something you come to
  // the app to do — it is who you are signed in as, which build you
  // are on, and the way out. That belongs behind the burger, and the
  // fifth tab belongs to Forms/Docs, which is something you do come
  // here for.
  function openMenu() {
    var prev = document.activeElement;
    var scrollY = window.scrollY || document.documentElement.scrollTop || 0;
    var burger = document.getElementById('menubtn');
    var seq = newView();   // a drawer render is overtaken like any other

    var wrap = el(
      '<div class="drawer-wrap">' +
        '<div class="drawer-back"></div>' +
        '<aside class="drawer" role="dialog" aria-modal="true" aria-label="Menu">' +
          '<header class="drawer-head">' +
            '<img src="icons/icon-512-maskable.png" width="34" height="34" alt="">' +
            '<div><strong>OXYGEN</strong><span>Confident Daffodils</span></div>' +
            '<button type="button" class="drawer-x" aria-label="Close the menu">' +
              '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>' +
            '</button>' +
          '</header>' +
          '<div class="drawer-body"></div>' +
        '</aside>' +
      '</div>'
    );

    function shut() {
      document.removeEventListener('keydown', onKey);
      unlockScroll(scrollY);
      if (wrap.parentNode) wrap.parentNode.removeChild(wrap);
      if (burger) burger.setAttribute('aria-expanded', 'false');
      if (prev && prev.focus) {
        try { prev.focus({ preventScroll: true }); } catch (e) { prev.focus(); }
      }
    }
    function onKey(e) {
      if (e.key === 'Escape' || e.keyCode === 27) { e.preventDefault(); shut(); }
    }
    wrap.querySelector('.drawer-back').addEventListener('click', shut);
    wrap.querySelector('.drawer-x').addEventListener('click', shut);
    document.addEventListener('keydown', onKey);

    fillMenu(wrap.querySelector('.drawer-body'), seq, shut);
    lockScroll(scrollY);
    document.body.appendChild(wrap);
    if (burger) burger.setAttribute('aria-expanded', 'true');
    wrap.querySelector('.drawer-x').focus();
  }

  function fillMenu(node, seq, shut) {
    var s = loadSession() || {};
    node.appendChild(el(
      '<div class="card"><div class="klabel">ACCOUNT</div>' +
      '<div class="row" style="margin-top:12px"><span>Signed in as</span><span>' + esc(s.role || s.email || 'Member') + '</span></div>' +
      '<div class="row"><span>Session ends</span><span>' +
      esc(s.exp ? new Date(Number(s.exp)).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'Unknown') +
      '</span></div></div>'
    ));

    var vc = el('<div class="card"><div class="klabel">O2 BUILD</div></div>');
    vc.appendChild(el('<div class="big">' + esc(O2_BUILD) + '</div>'));
    var vbuilt = el('<p class="dim">Checking\u2026</p>');
    var vstate = el('<p class="dim"></p>');
    vc.appendChild(vbuilt);
    vc.appendChild(vstate);
    node.appendChild(vc);

    // One number on screen. The two checks behind it are plumbing the
    // reader should never have to think about: whether this phone holds
    // an older copy, and whether every part of the build is actually
    // live. Either way they get one short sentence, never a second
    // version to compare against the first.
    Promise.all([
      fetch('version.json?t=' + Date.now(), { cache: 'no-store' })
        .then(function (r) { return r.json(); }).catch(function () { return null; }),
      api('help.getVersionInfo', {}).catch(function () { return null; })
    ]).then(function (r) {
      if (!current(seq)) return;
      var served = r[0] && r[0].version;
      var live = r[1] && r[1].version;
      vbuilt.textContent = (r[1] && r[1].built_at) ? 'Built ' + r[1].built_at : '';

      if (served && served !== O2_BUILD) {
        vstate.className = 'warn';
        vstate.textContent = 'Build ' + served + ' is available.';
        var up = el('<button type="button" class="ghost">Update now</button>');
        up.addEventListener('click', function () {
          up.disabled = true; up.textContent = 'Updating\u2026';
          var done = function () { location.reload(); };
          if (!window.caches) return done();
          caches.keys()
            .then(function (ks) { return Promise.all(ks.map(function (k) { return caches.delete(k); })); })
            .then(function () { return navigator.serviceWorker && navigator.serviceWorker.getRegistration(); })
            .then(function (reg) { return reg ? reg.unregister() : null; })
            .then(done, done);
        });
        vc.appendChild(up);
        return;
      }
      if (live && live !== O2_BUILD) {
        vstate.className = 'warn';
        vstate.textContent = 'Not fully live yet \u2014 some of this build is still being rolled out.';
        return;
      }
      vstate.className = 'dim';
      vstate.textContent = 'Up to date.';
    });

    if (installEvent) {
      var add = el('<button type="button" class="ghost">Add to Home Screen</button>');
      add.addEventListener('click', function () {
        installEvent.prompt();
        installEvent = null;
        add.remove();
      });
      node.appendChild(add);
    }

    var out = el('<button type="button" class="ghost">Sign out</button>');
    out.addEventListener('click', function () {
      if (shut) shut();
      api('auth.signOut', {}).catch(function () {}).then(leaveApp);
    });
    node.appendChild(out);

    node.appendChild(el(
      '<p class="drawer-note">Lite is view&#8209;only. Payments, imports and settings live in the full app.</p>'
    ));
  }

  // ── Boot ───────────────────────────────────────────────────
  document.getElementById('menubtn').addEventListener('click', openMenu);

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
