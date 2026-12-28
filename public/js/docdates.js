/* Finds the issue date and the expiry date in the words of a licence, permit or certificate. */
(function (root) {
  'use strict';
  var M = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec', MONTH = '(' + M + ')[a-z]*\\.?';
  var RE = new RegExp('(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})(?!\\d)|(\\d{1,2})\\s?[-/.]\\s?(\\d{1,2})\\s?[-/.]\\s?(\\d{4}|\\d{2})(?!\\d)|(\\d{1,2})(?:st|nd|rd|th)?(?:\\s+day\\s+of)?[\\s,.-]+' + MONTH + '[\\s,.-]+(\\d{4})|' + MONTH + '\\s+(\\d{1,2})(?:st|nd|rd|th)?[\\s,]+(\\d{4})', 'gi');
  function iso(y, m, d) {
    y = +y; m = +m; d = +d; if (y < 100) y += 2000;
    var t = new Date(Date.UTC(y, m - 1, d));
    return y > 1990 && y < 2100 && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? t.toISOString().slice(0, 10) : '';
  }
  function mon(s) { return M.split('|').indexOf(s.slice(0, 3).toLowerCase()) + 1; }
  function all(text) {
    var out = [], x; RE.lastIndex = 0;
    while ((x = RE.exec(text))) {
      var d = x[1] ? iso(x[1], x[2], x[3]) : x[4] ? iso(x[6], x[5], x[4]) || iso(x[6], x[4], x[5]) : x[7] ? iso(x[9], mon(x[8]), x[7]) : iso(x[12], mon(x[10]), x[11]);
      if (d) out.push({ date: d, at: x.index, end: x.index + x[0].length });
    }
    return out;
  }
  var END = /expir\w*|valid\s+(?:up\s*to|until|till|thru|through|to)|renew\w*|lapse\w*|end\s+date|cease\w*|next\s+(?:review|inspection)|not\s+valid\s+after|period\s+to/gi;
  var START = /issu\w*|date\s+of\s+(?:grant|registration|incorporation)|valid\s+from|effective|commenc\w*|granted|with\s+effect|start\s+date|dated/gi;
  // How far back the last matching word is, or null.
  function near(re, before) { var m, last = null; re.lastIndex = 0; while ((m = re.exec(before))) last = before.length - m.index - m[0].length; return last; }
  function find(raw) {
    var text = String(raw || '').replace(/\s+/g, ' '), list = all(text), expiry = '', issue = '';
    list.forEach(function (d, i) {
      var prev = list[i - 1], from = Math.max(prev ? prev.end : 0, d.at - 90), before = text.slice(from, d.at), e = near(END, before), s = near(START, before);
      // "from 1 January 2026 to 31 December 2026"
      if (prev && /^\s*(?:to|until|till|up to|through|-|–)\s*$/i.test(text.slice(prev.end, d.at))) e = 0;
      if (e !== null && (s === null || e < s)) { if (d.date > expiry) expiry = d.date; }
      else if (s !== null && !issue) issue = d.date;
    });
    if (!issue && expiry && list.length > 1) { var first = list.filter(function (d) { return d.date < expiry; })[0]; if (first && /from/i.test(text.slice(Math.max(0, first.at - 30), first.at))) issue = first.date; }
    // "valid for 12 months" counted from the day it was issued
    var span = /(?:valid|period|term)[^.]{0,40}?\b(\d{1,3}|one|two|three|five|twelve)\b\s*(?:\(\d+\)\s*)?(year|month|day)s?/i.exec(text);
    if (!expiry && issue && span) {
      var n = { one: 1, two: 2, three: 3, five: 5, twelve: 12 }[span[1].toLowerCase()] || +span[1], t = new Date(issue + 'T00:00:00Z');
      if (/year/i.test(span[2])) t.setUTCFullYear(t.getUTCFullYear() + n); else if (/month/i.test(span[2])) t.setUTCMonth(t.getUTCMonth() + n); else t.setUTCDate(t.getUTCDate() + n);
      expiry = t.toISOString().slice(0, 10);
    }
    return { expiry: expiry, issue: issue === expiry ? '' : issue };
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { find: find }; return; }

  // ---------- reading the words out of a file, on this computer ----------
  var AT = '/vendor/reader/';
  function script(src) { return new Promise(function (ok, no) { if (document.querySelector('script[src="' + src + '"]')) return ok(); var s = document.createElement('script'); s.src = src; s.onload = ok; s.onerror = no; document.head.appendChild(s); }); }
  function pictures(list) {
    return script(AT + 'tesseract.min.js').then(function () {
      return window.Tesseract.createWorker('eng', 1, { workerPath: AT + 'worker.min.js', corePath: AT, langPath: AT, workerBlobURL: false });
    }).then(function (w) {
      var out = '';
      return list.reduce(function (p, c) { return p.then(function () { return w.recognize(c); }).then(function (r) { out += ' ' + r.data.text; }); }, Promise.resolve())
        .then(function () { return w.terminate(); }).then(function () { return out; });
    });
  }
  function pdf(file) {
    return Promise.all([import(AT + 'pdf.min.mjs'), file.arrayBuffer()]).then(function (r) {
      r[0].GlobalWorkerOptions.workerSrc = AT + 'pdf.worker.min.mjs';
      return r[0].getDocument({ data: r[1], isEvalSupported: false }).promise;
    }).then(function (doc) {
      var n = Math.min(doc.numPages, 12), out = '', job = Promise.resolve();
      function page(i) { return doc.getPage(i).then(function (p) { return p.getTextContent(); }).then(function (t) { out += ' ' + t.items.map(function (x) { return x.str; }).join(' '); }); }
      for (var i = 1; i <= n; i++) job = job.then(page.bind(null, i));
      return job.then(function () {
        if (out.replace(/\s/g, '').length > 40) return out;
        // A scan: there are no words in it, so look at the first pages as pictures.
        var shots = [], draw = Promise.resolve();
        function shot(i) { return doc.getPage(i).then(function (p) { var v = p.getViewport({ scale: 2 }), c = document.createElement('canvas'); c.width = v.width; c.height = v.height; shots.push(c); return p.render({ canvasContext: c.getContext('2d'), viewport: v }).promise; }); }
        for (var k = 1; k <= Math.min(n, 3); k++) draw = draw.then(shot.bind(null, k));
        return draw.then(function () { return pictures(shots); });
      });
    });
  }
  // Word and Excel files are zips of XML.
  function office(file) {
    return file.arrayBuffer().then(function (buf) {
      var v = new DataView(buf), b = new Uint8Array(buf), e = buf.byteLength - 22, jobs = [];
      while (e > 0 && v.getUint32(e, true) !== 0x06054b50) e--;
      for (var i = 0, p = v.getUint32(e + 16, true), n = v.getUint16(e + 10, true); i < n; i++) {
        var len = v.getUint16(p + 28, true), name = new TextDecoder().decode(b.subarray(p + 46, p + 46 + len)), size = v.getUint32(p + 20, true), at = v.getUint32(p + 42, true), how = v.getUint16(p + 10, true);
        if (/^word\/(document|header\d*|footer\d*)\.xml$|^xl\/(sharedStrings|worksheets\/sheet\d+)\.xml$/.test(name)) {
          var from = at + 30 + v.getUint16(at + 26, true) + v.getUint16(at + 28, true), body = new Blob([b.subarray(from, from + size)]);
          jobs.push(new Response(how ? body.stream().pipeThrough(new DecompressionStream('deflate-raw')) : body).text());
        }
        p += 46 + len + v.getUint16(p + 30, true) + v.getUint16(p + 32, true);
      }
      return Promise.all(jobs);
    }).then(function (x) { return x.join(' ').replace(/<\/w:p>|<\/si>/g, ' ').replace(/<[^>]+>/g, ''); });
  }
  root.RnbDoc = { find: find, read: function (file) {
    var name = file.name.toLowerCase(), job = /\.pdf$/.test(name) ? pdf(file) : /\.(docx|xlsx)$/.test(name) ? office(file) : /\.txt$/.test(name) ? file.text() : /^image\//.test(file.type) ? pictures([file]) : Promise.resolve('');
    return job.then(find);
  } };
})(typeof window === 'undefined' ? globalThis : window);
