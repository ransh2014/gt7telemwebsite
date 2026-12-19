// Download moment — a digital speedo that follows the REAL download. The file is fetched through the TRACE
// download proxy (a small Cloudflare Worker that streams the GitHub release file with CORS headers), so the
// big number is the actual percent downloaded, the ring and shift lights fill with the bytes, and when the
// file is complete it is saved to disk, the gauge flips to "Downloaded. Next: setup" and a Continue button
// scrolls to the next step. If the proxy can't be reached, the normal direct GitHub download starts and the
// gauge plays a short timed version instead.
(function () {
  var RELEASE = /\/releases\/(latest\/)?download\//;
  var PROXY = (window.TRACE_DL_PROXY || 'https://trace-dl.shruthi-rai.workers.dev').replace(/\/$/, '');
  var MAX_BYTES = 300 * 1024 * 1024;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var overlay = null, lastLink = null, raf = null, ctrl = null;

  var css = '' +
    '.dla{position:fixed;inset:0;z-index:9999;display:flex;align-items:center;justify-content:center;padding:20px;' +
      'background:rgba(5,5,6,.82);backdrop-filter:blur(6px);opacity:0;transition:opacity .25s var(--ease,ease)}' +
    '.dla.on{opacity:1}' +
    '.dla-card{width:min(520px,100%);background:var(--bg-1,#0e0e11);border:1px solid var(--line-2,rgba(255,255,255,.16));' +
      'border-radius:var(--radius,6px);box-shadow:var(--shadow-lg,0 32px 80px -24px rgba(0,0,0,.7));padding:22px 22px 20px;' +
      'transform:translateY(10px);transition:transform .35s var(--ease,ease)}' +
    '.dla.on .dla-card{transform:none}' +
    '.dla-top{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;' +
      'font-family:"JetBrains Mono",monospace;font-size:.68rem;letter-spacing:.14em;text-transform:uppercase;color:var(--mid,#96949c)}' +
    '.dla-x{background:none;border:0;color:var(--mid,#96949c);font-size:1.3rem;line-height:1;cursor:pointer;padding:2px 6px}' +
    '.dla-x:hover{color:var(--txt,#f2f0ec)}' +
    '.dla-graph{background:var(--cbg,#050506);border:1px solid var(--line,rgba(255,255,255,.08));border-radius:var(--radius-sm,4px);padding:8px}' +
    '.dla-graph svg{display:block;width:100%;max-width:340px;height:auto;margin:0 auto}' +
    '.dla-led{fill:#1c1c21;transition:fill .18s}' +
    '.dla-led.g{fill:#2fd27a}.dla-led.y{fill:#f2c230}.dla-led.r{fill:#e2455a}' +
    '.dla-ring{transition:stroke .3s}' +
    '.dla.done .dla-ring{stroke:#2fd27a}' +
    '.dla.done .dla-num,.dla.done .dla-pct{fill:#2fd27a}' +
    '.dla-read{display:flex;justify-content:center;margin:10px 2px 0;font-family:"JetBrains Mono",monospace;font-size:.72rem;letter-spacing:.08em;color:var(--mid,#96949c)}' +
    '.dla-title{margin:12px 0 4px;font-family:var(--font-display,"Sora",sans-serif);font-weight:600;font-size:1.15rem;color:var(--txt,#f2f0ec)}' +
    '.dla-sub{margin:0 0 16px;color:var(--mid,#96949c);font-size:.92rem;line-height:1.5;min-height:1.4em}' +
    '.dla-go{opacity:0;pointer-events:none;transform:translateY(4px);transition:opacity .3s,transform .3s}' +
    '.dla-go.show{opacity:1;pointer-events:auto;transform:none}' +
    '.dla-go .dl-btn{display:inline-flex;cursor:pointer;border:0;font:inherit}';
  var style = document.createElement('style');
  style.textContent = css;
  document.head.appendChild(style);

  // Ring geometry: 0–100% over a 270° sweep, starting bottom-left, in a 300x250 viewBox.
  var CX = 150, CY = 134, R = 100;
  function ang(p) { return 135 + 270 * p; }                       // p in 0..1
  function pt(p, r) { var a = ang(p) * Math.PI / 180; return [CX + r * Math.cos(a), CY + r * Math.sin(a)]; }
  function f(n) { return n.toFixed(1); }
  var LEDS = 10, LED_W = 22, LED_GAP = 4, LED_X0 = (300 - (LEDS * LED_W + (LEDS - 1) * LED_GAP)) / 2;

  function gaugeSVG() {
    var s = '<svg viewBox="0 0 300 250" aria-hidden="true" focusable="false">';
    // shift-light bar
    for (var i = 0; i < LEDS; i++) {
      s += '<rect class="dla-led" data-i="' + i + '" x="' + f(LED_X0 + i * (LED_W + LED_GAP)) + '" y="6" width="' + LED_W + '" height="9" rx="2"/>';
    }
    var a = pt(0, R), b = pt(1, R);
    var arc = 'M' + f(a[0]) + ' ' + f(a[1]) + ' A' + R + ' ' + R + ' 0 1 1 ' + f(b[0]) + ' ' + f(b[1]);
    s += '<path d="' + arc + '" fill="none" stroke="rgba(255,255,255,.1)" stroke-width="8" stroke-linecap="round"/>';
    s += '<path class="dla-ring" d="' + arc + '" pathLength="100" fill="none" stroke="#e2455a" stroke-width="8" stroke-linecap="round" stroke-dasharray="0 101"/>';
    for (var k = 0; k <= 10; k++) {
      var p = k / 10, major = k % 2 === 0;
      var p1 = pt(p, R - (major ? 22 : 17)), p2 = pt(p, R - 12);
      s += '<line x1="' + f(p1[0]) + '" y1="' + f(p1[1]) + '" x2="' + f(p2[0]) + '" y2="' + f(p2[1]) +
           '" stroke="' + (major ? '#96949c' : '#605e68') + '" stroke-width="' + (major ? 2 : 1) + '"/>';
      if (major) {
        var tp = pt(p, R - 36);
        s += '<text x="' + f(tp[0]) + '" y="' + f(tp[1] + 4) + '" text-anchor="middle" font-family="JetBrains Mono,monospace" font-size="10" fill="#605e68">' + (k * 10) + '</text>';
      }
    }
    s += '<text class="dla-num" x="' + (CX - 8) + '" y="' + (CY + 16) + '" text-anchor="middle" font-family="JetBrains Mono,monospace" font-weight="700" font-size="58" fill="#f2f0ec" style="font-variant-numeric:tabular-nums">0</text>';
    s += '<text class="dla-pct" x="' + (CX + 46) + '" y="' + (CY + 2) + '" font-family="JetBrains Mono,monospace" font-weight="600" font-size="18" fill="#96949c">%</text>';
    s += '<text class="dla-lbl" x="' + CX + '" y="' + (CY + 38) + '" text-anchor="middle" font-family="JetBrains Mono,monospace" font-size="8" letter-spacing="2" fill="#605e68">DOWNLOADING</text>';
    s += '<g class="dla-needle" transform="translate(' + CX + ' ' + CY + ') rotate(' + ang(0) + ')"><polygon points="58,-1 ' + (R - 2) + ',-3 ' + (R + 5) + ',0 ' + (R - 2) + ',3 58,1" fill="#f2f0ec"/><circle cx="58" cy="0" r="2.2" fill="#e2455a"/></g>';
    s += '</svg>';
    return s;
  }

  function build() {
    var el = document.createElement('div');
    el.className = 'dla';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-modal', 'true');
    el.setAttribute('aria-labelledby', 'dla-title');
    el.innerHTML =
      '<div class="dla-card">' +
        '<div class="dla-top"><span>TRACE &middot; incoming</span><button class="dla-x" type="button" aria-label="Cancel and close">&times;</button></div>' +
        '<div class="dla-graph">' + gaugeSVG() + '</div>' +
        '<div class="dla-read"><span class="dla-size">&nbsp;</span></div>' +
        '<h2 class="dla-title" id="dla-title" aria-live="polite">Connecting&hellip;</h2>' +
        '<p class="dla-sub">&nbsp;</p>' +
        '<div class="dla-go"><button type="button" class="dl-btn dla-continue">Continue to setup <span class="dl-arrow">&darr;</span></button></div>' +
      '</div>';
    return el;
  }

  function nextStep(from) {
    var step = from && from.closest ? from.closest('.step') : null;
    var n = step && step.nextElementSibling;
    while (n && !n.classList.contains('step')) n = n.nextElementSibling;
    return n || step;
  }

  function close(scrollTarget) {
    if (!overlay) return;
    cancelAnimationFrame(raf);
    if (ctrl) { try { ctrl.abort(); } catch (e) {} ctrl = null; }
    var o = overlay; overlay = null;
    o.classList.remove('on');
    document.body.style.overflow = '';
    document.removeEventListener('keydown', onKey);
    setTimeout(function () { if (o.parentNode) o.parentNode.removeChild(o); }, 260);
    if (scrollTarget) {
      scrollTarget.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    } else if (lastLink) {
      lastLink.focus({ preventScroll: true });
    }
  }
  function onKey(e) { if (e.key === 'Escape') close(null); }

  function easeInOut(x) { return x < .5 ? 2 * x * x : 1 - Math.pow(-2 * x + 2, 2) / 2; }
  function mb(n) { return (n / 1048576).toFixed(1) + ' MB'; }
  function fileName(href) { try { return decodeURIComponent(new URL(href, location.href).pathname.split('/').pop()); } catch (e) { return ''; } }

  function saveBlob(blob, name) {
    var u = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = u; a.download = name; a.style.display = 'none';
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(u); }, 60000);
  }

  function play(link) {
    lastLink = link;
    var href = link.href, name = fileName(href);
    overlay = build();
    document.body.appendChild(overlay);
    document.body.style.overflow = 'hidden';
    document.addEventListener('keydown', onKey);
    requestAnimationFrame(function () { overlay.classList.add('on'); });

    var $ = function (s) { return overlay.querySelector(s); };
    var needle = $('.dla-needle'), ring = $('.dla-ring'), numEl = $('.dla-num'), lbl = $('.dla-lbl'),
        leds = overlay.querySelectorAll('.dla-led'), sizeEl = $('.dla-size');
    var titleEl = $('.dla-title'), subEl = $('.dla-sub'), go = $('.dla-go'), btn = $('.dla-continue');
    var shown = 0, target = 0, finished = false;   // shown/target are 0..1

    $('.dla-x').addEventListener('click', function () { close(null); });
    overlay.addEventListener('click', function (e) { if (e.target === overlay) close(null); });
    btn.addEventListener('click', function () { close(nextStep(link)); });

    function paint() {
      var pc = Math.round(shown * 100);
      needle.setAttribute('transform', 'translate(' + CX + ' ' + CY + ') rotate(' + ang(shown) + ')');
      ring.setAttribute('stroke-dasharray', (shown * 100).toFixed(2) + ' 101');
      numEl.textContent = pc;
      for (var i = 0; i < leds.length; i++) {
        var on = shown * 100 >= i * 10 + 4;
        leds[i].setAttribute('class', 'dla-led' + (on ? (i < 5 ? ' g' : i < 8 ? ' y' : ' r') : ''));
      }
    }

    // One loop: the readout glides toward the real progress with time-based easing (smooth at any frame rate,
    // bursty network chunks are absorbed, and a very fast download still takes a visible ~2.5s sweep).
    var lastTs = 0;
    function frame(ts) {
      if (!overlay) return;
      var dt = lastTs ? Math.min(0.05, (ts - lastTs) / 1000) : 0.016;
      lastTs = ts;
      var diff = target - shown;
      if (reduce) { shown = target; }
      else if (diff > 0) {
        var step = diff * (1 - Math.exp(-dt * 4.5));
        step = Math.min(step, dt * 0.42);          // top speed: 42% of the dial per second
        step = Math.max(step, Math.min(diff, dt * 0.02));
        shown += step;
        if (target - shown < 0.0004) shown = target;
      }
      paint();
      if (finished && shown >= 1) { onFull(); return; }
      raf = requestAnimationFrame(frame);
    }
    var announced = false;
    function onFull() {
      if (announced) return;
      announced = true;
      overlay.classList.add('done');
      lbl.textContent = 'DOWNLOADED';
      go.classList.add('show');
      btn.focus({ preventScroll: true });
    }

    function finishDownload(title, sub) {
      finished = true; target = 1;
      titleEl.textContent = title;
      subEl.textContent = sub;
      if (!raf) raf = requestAnimationFrame(frame);
    }

    // Fallback: normal direct download + a short timed run (used if the proxy can't be reached).
    function fallback() {
      if (!overlay) return;
      ctrl = null;
      window.location.href = href;
      titleEl.textContent = 'Your download is starting';
      subEl.textContent = 'Check your browser\u2019s downloads.';
      var t0 = null, DUR = reduce ? 1 : 1800;
      (function step(ts) {
        if (!overlay) return;
        if (t0 === null) t0 = ts;
        var k = Math.min(1, (ts - t0) / DUR);
        target = easeInOut(k);
        if (k < 1) { requestAnimationFrame(step); }
        else { finishDownload('Downloaded. Next: setup', 'Check your browser\u2019s downloads, then unzip it and pick a tool.'); }
      })(performance.now());
    }

    paint();
    raf = requestAnimationFrame(frame);

    if (!name || typeof fetch !== 'function' || !window.ReadableStream) { fallback(); return; }
    ctrl = (window.AbortController ? new AbortController() : null);

    fetch(PROXY + '/dl/' + encodeURIComponent(name), ctrl ? { signal: ctrl.signal } : {}).then(function (res) {
      if (!res.ok || !res.body) throw new Error('proxy ' + res.status);
      var total = parseInt(res.headers.get('Content-Length') || res.headers.get('X-File-Size') || '0', 10) || 0;
      if (total > MAX_BYTES) throw new Error('too large');
      var reader = res.body.getReader(), chunks = [], got = 0;
      titleEl.textContent = 'Downloading\u2026';
      function pump() {
        return reader.read().then(function (r) {
          if (r.done) return;
          chunks.push(r.value); got += r.value.length;
          // Unknown size: creep toward 92% so the number never lies about being done.
          target = total ? Math.min(0.99, got / total) : Math.min(0.92, 1 - Math.exp(-got / (30 * 1048576)));
          sizeEl.textContent = total ? mb(got) + ' / ' + mb(total) : mb(got);
          subEl.textContent = name;
          return pump();
        });
      }
      return pump().then(function () {
        if (!overlay) return;
        saveBlob(new Blob(chunks, { type: 'application/octet-stream' }), name);
        sizeEl.textContent = mb(got);
        finishDownload('Downloaded. Next: setup', 'Saved as ' + name + '. Unzip it and pick a tool.');
      });
    }).catch(function (err) {
      if (!overlay || (err && err.name === 'AbortError')) return;
      fallback();
    });
  }

  document.addEventListener('click', function (e) {
    var a = e.target.closest && e.target.closest('a[href]');
    if (!a || !RELEASE.test(a.getAttribute('href') || '')) return;
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();      // the script takes over the download so it can follow it
    if (overlay) return;
    play(a);
  });
})();
