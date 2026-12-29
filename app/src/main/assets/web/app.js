(function () {
  'use strict';

  var GROUP = 'movement';
  // Shown on the home screen. Raised with every change, so we can always tell
  // which version the TV is actually running.
  var APP_VERSION = 11;
  // Raise this when the Android shell changes in a way that needs a reinstall.
  var SHELL_LATEST = 2;
  var W = 1920;
  var H = 1080;

  var nativeApp = window.MTVNative || null;
  // On the TV everything is driven by the remote; elsewhere (Chrome on a laptop) add mouse support.
  var pointer = !nativeApp;
  if (pointer) document.documentElement.className += ' pointer';
  var stage = document.getElementById('stage');
  var screenEl = document.getElementById('screen');
  var playerEl = document.getElementById('player');
  var toastEl = document.getElementById('toast');

  /* ------------------------------------------------------------------ */
  /* Storage                                                             */
  /* ------------------------------------------------------------------ */

  function load(key, fallback) {
    try {
      var v = localStorage.getItem('mtv.' + key);
      return v ? JSON.parse(v) : fallback;
    } catch (e) { return fallback; }
  }
  function save(key, value) {
    try { localStorage.setItem('mtv.' + key, JSON.stringify(value)); } catch (e) { /* storage full or blocked */ }
  }

  /* ------------------------------------------------------------------ */
  /* Small helpers                                                       */
  /* ------------------------------------------------------------------ */

  var ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return ESC[c]; }); }
  function cap(s) { s = String(s).toLowerCase(); return s.charAt(0).toUpperCase() + s.slice(1); }
  function tidy(title) {
    var t = String(title || '').replace(/\s+/g, ' ').trim();
    if (t.length > 3 && t === t.toUpperCase() && /[A-Z]/.test(t)) t = cap(t);
    return t;
  }
  function plural(n, one, many) { return n + ' ' + (n === 1 ? one : many); }
  function minutes(ms) {
    var m = Math.round((ms || 0) / 60000);
    return m < 1 ? 'under a minute' : m + ' min';
  }
  function clock(sec) {
    sec = Math.max(0, Math.floor(sec || 0));
    var m = Math.floor(sec / 60);
    var s = sec % 60;
    return m + ':' + (s < 10 ? '0' : '') + s;
  }
  function qs(obj) {
    var out = [];
    Object.keys(obj).forEach(function (k) {
      if (obj[k] !== undefined && obj[k] !== null && obj[k] !== '') out.push(encodeURIComponent(k) + '=' + encodeURIComponent(obj[k]));
    });
    return out.join('&');
  }
  function attr(s) { return esc(s); }
  function cssq(s) { return String(s).replace(/["\\]/g, '\\$&'); }

  var CHECK = '<svg class="check" viewBox="0 0 24 24" aria-hidden="true"><path d="M4.5 12.5l5 5 10-11"/></svg>';

  /* ------------------------------------------------------------------ */
  /* Reading programs from Skool                                         */
  /* ------------------------------------------------------------------ */

  function AppError(kind, detail) { this.kind = kind; this.detail = detail || ''; }

  function nextData(path) {
    return fetch(path, { credentials: 'include', cache: 'no-store' }).then(function (res) {
      if (res.status === 401 || res.status === 403) throw new AppError('signin');
      if (!res.ok) throw new AppError('network', 'HTTP ' + res.status);
      return res.text();
    }, function () {
      throw new AppError('network');
    }).then(function (html) {
      var m = html.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
      if (!m) throw new AppError('format', 'no page data on ' + path);
      try { return JSON.parse(m[1]); } catch (e) { throw new AppError('format', 'unreadable page data'); }
    });
  }

  function parseVideo(link) {
    if (!link) return null;
    link = String(link).trim();
    var start = 0;
    var tm = link.match(/[#&?]t=(\d+)s?(?:$|[&#])/);
    if (tm) start = parseInt(tm[1], 10) || 0;
    var m = link.match(/(?:youtu\.be\/|youtube(?:-nocookie)?\.com\/(?:watch\?(?:.*&)?v=|embed\/|shorts\/|live\/|v\/))([\w-]{11})/);
    if (m) return { kind: 'youtube', id: m[1], start: start };
    m = link.match(/vimeo\.com\/(?:video\/)?(\d+)(?:\/([0-9a-f]{6,}))?/);
    if (m) {
      var h = m[2] || ((link.match(/[?&]h=([0-9a-f]+)/) || [])[1]) || '';
      return { kind: 'vimeo', id: m[1], hash: h, start: start };
    }
    return { kind: 'link', url: link, start: start };
  }

  function thumbFor(v) {
    return v && v.kind === 'youtube' ? 'https://i.ytimg.com/vi/' + v.id + '/hqdefault.jpg' : '';
  }

  // "Phase 1 (Day 1 + 3)" -> group "Phase 1", label "Day 1 + 3", big "1 + 3"
  function parseSectionTitle(raw) {
    var t = tidy(raw);
    var m = t.match(/^(phase|level|week|stage|block|part)\s*(\d+)\s*[(\-:,]?\s*(day\s*[^)]*?)\s*\)?$/i);
    if (m) {
      var num = m[3].replace(/^day\s*/i, '').trim();
      return { group: cap(m[1]) + ' ' + m[2], label: 'Day ' + num, big: num, kind: 'day' };
    }
    m = t.match(/^day\s*(\d+(?:\s*[+&,]\s*\d+)*)$/i);
    if (m) return { group: null, label: 'Day ' + m[1], big: m[1], kind: 'day' };
    m = t.match(/^(phase|level|week|stage|block|part)\s*(\d+)$/i);
    if (m) return { group: null, label: cap(m[1]) + ' ' + m[2], big: m[2], kind: 'num', prefix: cap(m[1]) };
    return { group: null, label: t, big: t, kind: 'word' };
  }

  function normalizeCourse(meta, tree) {
    var cname = meta.name;
    var sections = [];
    var loose = [];
    // Text-only lessons aren't shown on the TV, but still count toward the
    // program's percentage so it matches the Skool site.
    var extraTotal = 0, extraDone = 0;

    function lesson(node) {
      if (!node || node.unitType !== 'module') return null;
      var md = node.metadata || {};
      if (md.hasAccess === 0) return null;
      var v = parseVideo(md.videoLink);
      if (!v) { extraTotal++; if (md.completed) extraDone++; return null; }
      return {
        id: cname + ':' + node.name,
        mid: node.id,
        title: tidy(md.title) || 'Exercise',
        video: v,
        thumb: md.videoThumbnail || thumbFor(v),
        ms: md.videoLenMs || 0,
        skoolDone: !!md.completed
      };
    }
    function section(id, title, lessons) {
      var info = parseSectionTitle(title);
      return { id: id, title: tidy(title), group: info.group, label: info.label, big: info.big, kind: info.kind, lessons: lessons };
    }
    function flush() {
      if (!loose.length) return;
      sections.push(section(cname + ':extra' + sections.length, loose.length === 1 ? loose[0].title : 'Extras', loose));
      loose = [];
    }

    (tree.children || []).forEach(function (ch) {
      var node = ch.course || ch;
      if (node.unitType === 'set') {
        flush();
        var ls = (ch.children || []).map(function (m) { return lesson(m.course || m); }).filter(Boolean);
        if (ls.length) sections.push(section(cname + ':' + node.name, (node.metadata || {}).title, ls));
      } else {
        var l = lesson(node);
        if (l) loose.push(l);
      }
    });
    flush();

    var md = meta.metadata || {};
    return { id: cname, title: tidy(md.title) || 'Program', cover: md.coverImage || '', sections: sections, extraTotal: extraTotal, extraDone: extraDone };
  }

  function fetchCatalog(onProgress) {
    return nextData('/' + GROUP + '/classroom').then(function (home) {
      var pp = (home && home.props && home.props.pageProps) || {};
      if (!pp.self) throw new AppError('signin');
      if (!Array.isArray(pp.allCourses)) throw new AppError('format', 'no course list');
      var g = (pp.currentGroup && pp.currentGroup.metadata) || {};
      var list = pp.allCourses.filter(function (c) { return c && c.name && c.metadata && c.metadata.hasAccess !== 0; });
      var courses = new Array(list.length);
      var next = 0;
      var finished = 0;

      function worker() {
        if (next >= list.length) return Promise.resolve();
        var idx = next++;
        var c = list[idx];
        return nextData('/' + GROUP + '/classroom/' + encodeURIComponent(c.name)).then(function (d) {
          var tree = d && d.props && d.props.pageProps && d.props.pageProps.course;
          if (!tree) throw new AppError('format', 'no course outline');
          courses[idx] = normalizeCourse(c, tree);
          finished++;
          if (onProgress) onProgress(finished, list.length);
          return worker();
        });
      }

      return Promise.all([worker(), worker(), worker()]).then(function () {
        var usable = courses.filter(function (c) { return c && c.sections.length; });
        if (!usable.length) throw new AppError('format', 'no videos found');
        return { at: Date.now(), name: g.displayName || 'The Movement Skool', logo: g.logoUrl || '', courses: usable };
      });
    });
  }

  /* ------------------------------------------------------------------ */
  /* Progress                                                            */
  /* ------------------------------------------------------------------ */

  var catalog = load('catalog', null);
  var recent = load('recent', {});
  var notesCache = load('notes', {});
  // Older versions kept TV-only checkmarks; progress now lives on Skool.
  try { localStorage.removeItem('mtv.done'); } catch (e) { /* ignore */ }

  function isDone(l) { return !!l.skoolDone; }

  function cookie(name) {
    var m = document.cookie.match(new RegExp('(?:^|;\\s*)' + name + '=([^;]+)'));
    return m ? m[1] : '';
  }

  // Marks a lesson complete (or not) on Skool itself, the same way the Skool site does.
  // Move Well repeats lessons on many days, so each day keeps its own checkmark here.
  // The first time you finish a lesson it's also marked done on Skool.
  function setDone(l, done) {
    if (l.check) {
      var saveCheck = function () {
        l.skoolDone = done;
        if (done) mwChecks[l.check] = 1; else delete mwChecks[l.check];
        save('mwChecks', mwChecks);
        mwCache = null;
      };
      if (!done || l.base.skoolDone) { saveCheck(); return Promise.resolve(); }
      return setDone(l.base, true).then(saveCheck);
    }
    var headers = { 'content-type': 'application/json' };
    var waf = cookie('aws-waf-token');
    if (waf) headers['x-aws-waf-token'] = waf;
    return fetch('https://api2.skool.com/courses/' + encodeURIComponent(l.mid) + (done ? '/mark-done' : '/mark-undone'), {
      method: 'POST', credentials: 'include', headers: headers
    }).then(function (res) {
      if (!res.ok) throw new AppError(res.status === 401 || res.status === 403 ? 'signin' : 'network', 'HTTP ' + res.status);
      l.skoolDone = done;
      save('catalog', catalog);
    }, function () { throw new AppError('network'); });
  }

  /* ------------------------------------------------------------------ */
  /* Move Well: a dated plan made of lessons from the programs above      */
  /* ------------------------------------------------------------------ */

  // Lesson ids only. Videos and coach's notes still come from your own Skool sign-in.
  var MW = {
    "ses":{"LEARN":{"t":"Learn how you move","x":["b7a89ee633024b42a6a09d202c320287","26272336d628488ea395c7f632f50778","fb215ec82a2c46589a4090c2a9f25afa","c2239d618210496c95586a30793f0f30"]},"MBF1A":{"t":"Modern Body Fix, Phase 1 Day 1","x":["c82af4ca76864eedacf402212d464723","6172ba06fe404070bbb1e77a8fdb65e6","83c270f00df84d959d42f8eeba70157a","5817d5a764ba4c80b952ae82998d8f0a","89375e1e082748e4bdcb8a0655be87be"]},"MBF1B":{"t":"Modern Body Fix, Phase 1 Day 2","x":["db78d81576354f11a55ee48da95611ce","e3fe8e1e0d1d4ba587e686cc7a3f3954","71ebc89606a24c8e8a0e52f61127ef02","ddadadce81bb4c59944e2c5bd27d61c0"]},"MBF1C":{"t":"Modern Body Fix, Phase 1 Day 3","x":["a1fd6676e201416f995cca9c6a73ce44","7c3410e48f294dd881072af7e6af4fff","037c4b01674344b6b356c179c1e6f5d6","57c6633ac9c7405f879ed22d5b53e324"]},"MBF2A":{"t":"Modern Body Fix, Phase 2 Day 1","x":["2df609576ff841efb482febf0484f038","b7831ee1243c43fdb056b17ccd56dab8","5545aa586ca8483d982b46d3984f32fa","43a4ac5eb8394df4ae3e3005f9dae09d","e978f6af3b704572ba1e17bf7383cf05"]},"MBF2B":{"t":"Modern Body Fix, Phase 2 Day 2","x":["bbec7a2fc6c44f179a8f9ceb8c404fd0","dd830b5cc4824a7bb9d1a717f996412b","1ebddfb5f14e4e36a17776aed66fed2b","a42a986e33cc47ec8c761ea683d2552f"]},"MBF2C":{"t":"Modern Body Fix, Phase 2 Day 3","x":["53d09cdc90ea4973b65fa11e6666a213","99ba71f078ef477f9d307b4c68f71eea","e74dab14f9a240dda2ab064344e903e9","2603612f6e88422a8806c9cbdbfd7e9b"]},"MBF3A":{"t":"Modern Body Fix, Phase 3 Day 1","x":["a212c0c85259480b992c4f59378d3999","b328d8fc043f41998edaa513bdb95b3b","42f38224765b47c9a56f58abbf428378","8bfec5b71d03434fa5d4950668ece2b5","b5bb74c84da94d10b773d40f9f0f0309"]},"MBF3B":{"t":"Modern Body Fix, Phase 3 Day 2","x":["2026b6a144aa49e08abeb63db7d552dc","770509d20fd0440bbd741afb781c8d9c","1db7ddfe0d094fd8b4cfe54a23cbc186","de53d3737a1f414ba40a295a5cdfe197"]},"MBF3C":{"t":"Modern Body Fix, Phase 3 Day 3","x":["f742715243974b298d1a700f5746dc29","68988122f7444c2a9f6448359e51b9f0","10ab7c231e64438cba35a8a0d6405a03","0412b0d97e5945e2a05b206a34497382"]},"H1A":{"t":"Hips, Level 1 Day 1","x":["d30e9a3d98f044c1acbb26c43ac3d033","26924ffdbcf64c25ad4d721a1ca7c244","f6043748df484011a7d703c5f13580b8","59577b4257c04c5d85e875f51b7a4011","46302bb8435b4a15a9c16815aa0ecdea","386467d8d921460486381746027427c9"]},"H1B":{"t":"Hips, Level 1 Day 2","x":["c47ef99ed4a442ec8df7ddfecc443117","26571fba54bc4723907399e45928ff0a","2cf3de65eedc4d74ba71233dc05cd4f5","a9b8d1fa040b4802a9c14b5d690b9b30","4c87bb3582d849c49a48911c8abcc7cc"]},"H2A":{"t":"Hips, Level 2 Day 1","x":["cef6a180d0c746e39b60a7868c40d698","178115afd7164bd5b563344dc8d2ec59","85251bc2d6c045449ddc77b6b88da5a3","31742a0de3734a56a7a3842bdb9e2d90","a106fe75f2da41ab928e69b9d921b8b0","09b8537b8f75450eb77a33926c2de525"]},"H2B":{"t":"Hips, Level 2 Day 2","x":["f4a06a9cf19646cdb7a729d3f139c51d","0717c34042024217a15020a314ea2d90","c5242d2fc6dd47de94e50addc37152b4","95c8ca90728f455ab3fb1014ef9cfed7","429fa1b6428d4a76b19395eaf8b4e6f9"]},"H3A":{"t":"Hips, Level 3 Day 1","x":["6f874e64e9cc4b09bfc80afd6ac93273","1a5e2de20f494c568296cf9ff9b2c1c4","6e09b4b3a8ee4229bd19547ca2c736b1","381e19e8b2944c37b53a0224ad5e8046","db8729818cc14bc89c6aafd6728a5c76","b49edb8dca6f45c2928802d35c7b9382"]},"H3B":{"t":"Hips, Level 3 Day 2","x":["8c0f459c36544d44a7d9394a5dcf8caa","d40b39b9cb2f41a0bc0b80b5ac26aab9","b14866e040434d95a624c60238654acb","0bd6232919ac43b795c9cc7edc4644d5","6066cbcd082b416ca80498c5c37e0c5b"]},"A1A":{"t":"Ankles and Knees, Level 1 Day 1","x":["96463cfefbbe49479c02234ef8664c71","d06d3afab49d4108938592a69722d910","37ae303be9c94f0ea8e95663c2017d5c","9f9a026bfd6c47cfa1f3c1a32b7fa5a7"]},"A1B":{"t":"Ankles and Knees, Level 1 Day 2","x":["de154a3fd1f7456ea596187000ad87b5","c9c87a5828d94d45864f7f4ff7df014c","f1222a1bb3c7429db9a722481b6dbf67","62358a1805c34ea6a4f0eb786e55dc4d"]},"A2A":{"t":"Ankles and Knees, Level 2 Day 1","x":["cf576ab711fd4803bdedceed40fe80f6","b7a5d0ef037f4f81aeffb4531fb6d5c9","ac940b86c01e4ea5b3c53cb4000a10f5","16c9d9092f2a4aa185db75ad96f3a4e3"]},"A2B":{"t":"Ankles and Knees, Level 2 Day 2","x":["bdb0562ca4e74859a595353609dfb221","b0645904e9334dda9183c57113130e5e","1397217e39c4468ca68cdec6bba68e24","a4fa410d770043b3838915900dc13294"]},"A3A":{"t":"Ankles and Knees, Level 3 Day 1","x":["61f165ce20b44500b092772d1994c9f7","fc08fdeb26694728bf6d1cf95ff67ca6","476e4043505849b8a1ef805d97b6cd16","7839c8eb31034e9abea1dfb71fe39d34"]},"A3B":{"t":"Ankles and Knees, Level 3 Day 2","x":["b3e6f995fd6640428f5dccf2be4b4f7a","929424f8ef224e2fbcff2aebeee09d33","3a2f10bae935449080a349b9803fc36d","c50465edc08b487d8d8e62d277a32f81"]},"S1A":{"t":"Spine, Shoulders and Hamstrings, Level 1 Day 1","x":["8966172038f74c1088f0c98c3dd8e1fa","360c0fcd12de43008d14a2c0388a0a69","43c430a7c2684b69be5c87d3089ddb47","9197a662ee9c45bfbc776129cd75f69d","d09f7be083164f1785247f106fa93abe"]},"S1B":{"t":"Spine, Shoulders and Hamstrings, Level 1 Day 2","x":["f28bb62f0b3a432da124dc6147dba97a","9ebaec51a6244b60a7389a4c319d3fcb","63705e8ae1ce4a12a34a0080495bb8fb","43b82e4cbaac412e9a9b919972e0df28","13bbe1d4986747698076f1918b78e4ae"]},"S2A":{"t":"Spine, Shoulders and Hamstrings, Level 2 Day 1","x":["73abee75317043f2a835e001b8f26376","934af610e2f4438aa5a72ebe94ce47d2","aa83d1a0e20f4b068f4cfc52f0d8354b","71b5d3d649ed4143af28a0a1a28e20d1","50d0b394bab74b08ab140346d7277e85"]},"S2B":{"t":"Spine, Shoulders and Hamstrings, Level 2 Day 2","x":["986ed43b7d00487a9798d6019ccc82f2","281eb0dd2dfc4184a26b0c24e595c860","327ea2fc55214a6cb577ee645fb52d47","79ae866779314de8a3f0099528e6a84e","21fe379429dc4933bff50b6b2341e141"]},"S3A":{"t":"Spine, Shoulders and Hamstrings, Level 3 Day 1","x":["859ca772219048209837c3690ab69e09","3483ee4420f14d39aa8b6bca8f3a59ba","ed17ecd71cbc47b793887adea0d5c483","4a61db07b72f45148a84f54cd135b665","5217ad4c21914ba6b95304f39153fb17"]},"S3B":{"t":"Spine, Shoulders and Hamstrings, Level 3 Day 2","x":["586412d22b7f45769d35b3ead622a4fb","308ebde4c6314826832e24e96d8cf760","d0ebe85faee841ba89e10fdbe084543d","5f1e67d4684c40c682160529012a88e1","a97092b968e54e88bb6a705ed3596e44"]},"C1":{"t":"Core Secrets, Level 1","x":["63b2cfaadcc94a989634684093260247","183a2992c6f84ab8a5a0dc86e96b8f1f","7fb8dbfcfe65487e893b348a6f3c0481","4ef0b8f4e6334cad8f09492a5c76e562","c47e709fb4e844d69fbbc19b33456b54"]},"C2":{"t":"Core Secrets, Level 2","x":["df299ef46f404aeb9e25209dac349d8e","e3739c5b0b154ceb8334f8aff6cf629c","806357143a1f4f88b97b55ea2b07938b","d4fe2af948c7402985ed801d9f014edf","75735b84af3f42ddbbf042452fef5ebd"]},"C3":{"t":"Core Secrets, Level 3","x":["2421b30be1fd416ab84e7a88670b1c82","c85634f841574f7588fa611705dffba3","04a6f12526ce41cc8db2ec517e4b667e","3ab92a2c0fb84e93909e265126864fab","94b1a7ef47be45548c7f8d17a795366e","ad8e92a700754476ba21caa5af29aa8d"]},"LP":{"t":"Lower Skills warm-up (always first)","x":["add96f02aa074aaca81f2ad41d56d672","9723ce50d41d4ad2927fe183db033c22","3a929f0fbb424c73b8151d37e053a82f"]},"L1":{"t":"Lower Skills, Level 1","x":["152d05783d5b4e8790e7a08ee1ef7572","d37b726c9c0f407581ae44b3459c73c3","6ab03a19e2b442d89375839b4a0944a4","c60d1f07d8344b2b86c7253e49ddccb8"]},"L2A":{"t":"Lower Skills, Level 2 Day 1","x":["e9ba15a4f35e4a63ac8ac92e4b280859","6e9b3cdeabdb41b9bb43a415f2f00036","a6b75796ed634d15bd438f5d7d64b6e7","d0add7f1838042f490f864be2f80b089"]},"L2B":{"t":"Lower Skills, Level 2 Day 2","x":["fc541c5c1c27449191596134cac0f649","052fd4a85e774270b0b4ba88f754f9ff","563b52d19bfc44cdaa0c85ad83d406ba","97dfa975e3364173b5e6a921a87ebd6e"]},"L3A":{"t":"Lower Skills, Level 3 Day 1","x":["b34a6408a7384326b0a9b4c0a4f40e0f","0bc9efd8600d4835b860fc6cee3cef1f","a80599a5b9fa4f64b8f247f49ba64b37","aa5d84d0638a4e4cb8e7b3b517141a33"]},"L3B":{"t":"Lower Skills, Level 3 Day 2","x":["08334b3b91074f52bfd07c11ee20e3ef","af205803b6324e919ecf457481b235ba","f01a1fd76ffb404a86a939f4b7e2d5c4","f63aaa8ad8984bb1bf0206e9f485811d"]},"CF":{"t":"Core Functions","x":["0f98c95e2aed4008a58394f32547420f","ee84e62cc7924e6195ad3bf31daf9cf0","1bbfb9b572d64e6a9abfc0ece7dfd741","bc92a1bd01284cd49b83a73363c6a5c6","405866cefa684808b42d33f2b57ae3ed","3db5ab75e26d4e66bbaf37beaab2c961","37d9eb285c9c4c3093403b8ced4fed5e","f90d0d5850184b8a92827180551d106d","6087d5df4b2f47d2bb64bdc25c23ebbb","0cbe821ca94a438aa873ecf4cfab6f92","2ae5caf968be415f9ebf2ccdb2c1d7ed","c72a6cba305f44b6af955ed716a6a6d4","45d75d0a132d4e63b211001f45daeb54","ad147faed905452388beafeef6f15135","6265bba25ca1405f972a449bd9918f43","048aabe764a24a36bf9862a2373312ca","5a4d27e1bf81444a916ad00c678b1303","ec2e09bcb0bc48d19939303b24dfd961","349ed55b2e55415291ab9077e1dff4ad","91edc604676f4cfc93ae44bb314dc9c3","6c7d3ab264c048c99a78b10dd4ebeaa9","3f5127f2a7544881af770867cbe74b57","681644b90ce343a5b3f530103be77337","baa19fcea84f48b4ac3106f8bd496fab","5ec35e8b2e73498fb0844888cd562780","e9e6444537c549d780d4ac199988742d","ec3740577e134fa4a9f6d15dc7ab0bc3","264adc1a0a39417b87a09be2478770a8","9bc0125257744f2daa7f04ca56d3fe6c","7b1d4e31ebc541cca2de2920a24985b6"]},"PREP":{"t":"Body Strong warm-up (always first)","x":["89fd73a606a34e3e9ad20ff2315d3eaa","566f2ea55c264e089e5a4fc01229129e","8b8347e17e8d4897819db8aeede8fc5f"]},"BS1A":{"t":"Body Strong 1.0, Phase 1 Day 1 + 3","x":["1836eedafd07481484c0c87623877326","dbf439ba61f84888aa3eeeb3b6fd840d","476bb5329bb04fbc91acddf7f8e09381","661e49c85a314335b588be20a28e6eff","1c044ce050a244938c0b3d8b8c76afa0","de11edfaab0340a9a0af0ef5b190c03f","9aceb326b0dd4b02bc8229f4a58d844e","736ee69e32ab4fe7921946228d9e78ae"]},"BS1B":{"t":"Body Strong 1.0, Phase 1 Day 2","x":["e9ed6a12ee134c8389e3409b4a247c6b","82fb249f55724fd8bc71ce0a8bc51092","c100529cc8dc49f286c1b7bb34649f18","ef085aa3f1794e3db561c80d425e80c0","84546ac267b84f89b2833ea1aeada914","d7a72028c8e945c890a31961488a1400","65198c4e921941fc86dd3382bbdde4c4","96e2180d072b46d6988bf17b86c49792"]},"BS2A":{"t":"Body Strong 1.0, Phase 2 Day 1 + 3","x":["27ee413df25746c180a6f706839bf563","41251c96ce0241cb83dc56b025285b0e","e4f1eec09bf845a79d507e110b6bf796","28df81fb443f4ffeb1eb00a032fbb679","cdf76e5b59b14503a3d2b1014c908456","c519ad7325b74bb2b5482b349117205c","614d8d60aad74ea6812571afcd4af66f"]},"BS2B":{"t":"Body Strong 1.0, Phase 2 Day 2","x":["d3da6d34cee34c0284c4723215e41ae6","9a02b11fc5ec42bb806d8a0950e16fab","a9fcc55797e5446f90e7112e966ec44d","a416f720548d418ba32930c3543a42b6","1576cde76b0b4f42915bda90bb97310c","6c98c12eae9c477e8feb7eec5c2ec47d","7f2f52aecc904edf91a1819b7be58ae9"]},"BS3A":{"t":"Body Strong 1.0, Phase 3 Day 1 + 3","x":["68b38239e270415f85ff42c2dafd81d7","c3157edfa1e5499b917a48d57c1081db","431ee6f92e4e473f974e4ba5efb34a16","f869b8472913426b9dba092220e84513","50a8ef4dd22d4674b4778139b5d0990f","f0383c6f3d07455cb9a6655512baf221","abe50a338b984a52bd5e2c513c86cf5c"]},"BS3B":{"t":"Body Strong 1.0, Phase 3 Day 2","x":["b8f00939af8d454d8e1dd84f4a008280","62d8cf26ac8c4293b3fd2ea78bc9960d","cc9d2ffedf78441088454c2f0ca8417c","e5ea015528ac4d1db673b501bbd61f47","5e5473fdadd44624aa56d4bcf7479382","1ef045a371294ae6a01a2beec9e415f8","159b0a0c05d74f44bf543de13eccf116"]},"BS4A":{"t":"Body Strong 1.0, Phase 4 Day 1 + 3","x":["ea3f618f16cd4c7dbc564d6a1df9c47f","574b49be526c44e6ac5b9ab57c7f0235","9c65245230524f7fa1894bc37255c174","3c6fb5a7ca3f4746b5200044d8248419","0bed8e84ad184c5a833fedbb6c887ad1","a6fbec5bcd1e42e19babe223cf0e99a5","65d6d01ba3f34e0c90471d8f6d11b38a"]},"BS4B":{"t":"Body Strong 1.0, Phase 4 Day 2","x":["44c19768f0c64f25a04966f541377685","fec7a7092ec84205b8befbee32a15a49","1cae3302d5d64e8db0d39c92e255943e","b90f5ca18dc54e4282f60bc5675e463f","8cc263da09e9443bb69c4f4c6526579c","bcc6eab8110946f1b8e1917902a0cc24","0c79e1dd01fb4617a6ba9c2a894fefd7","eec80717577543c292dacca006a88dfd"]}},
    "floor":[[["5817d5a764ba4c80b952ae82998d8f0a","Stand tall and take slow breaths: in for 2 seconds, out for 3. Let your ribs settle.","1 set \u00d7 2 minutes"],["59577b4257c04c5d85e875f51b7a4011","Sit with both knees bent to right angles. Keep your spine long and lean over the front leg, then change sides.","1 set \u00d7 10 reps, each side"],["f6043748df484011a7d703c5f13580b8","Hands behind you, feet wide. Swing both knees slowly from one side to the other.","1 set \u00d7 10 reps, each side"],["71ebc89606a24c8e8a0e52f61127ef02","On your back, knees bent. Peel your spine up one section at a time, then lay it back down slowly.","1 set \u00d7 10 reps"],["57c6633ac9c7405f879ed22d5b53e324","Sit with knees bent and hands behind you. Lift your chest and draw your shoulder blades back, then relax.","1 set \u00d7 15 reps"]],[["ddadadce81bb4c59944e2c5bd27d61c0","Lie on your side and draw a slow circle with the top leg. Roll over and do the other side.","1 set \u00d7 8 reps, each side"],["59577b4257c04c5d85e875f51b7a4011","Sit with both knees bent to right angles. Keep your spine long and lean over the front leg, then change sides.","1 set \u00d7 10 reps, each side"],["68988122f7444c2a9f6448359e51b9f0","On hands and knees, reach one arm up and let your ribs turn with it. Change arms.","1 set \u00d7 8 reps, each side"],["99ba71f078ef477f9d307b4c68f71eea","Kneel with your hands on a box or couch. Sink your chest between your arms, then lift it back.","1 set \u00d7 10 reps"],["71ebc89606a24c8e8a0e52f61127ef02","On your back, knees bent. Peel your spine up one section at a time, then lay it back down slowly.","1 set \u00d7 10 reps"]],[["5817d5a764ba4c80b952ae82998d8f0a","Stand tall and take slow breaths: in for 2 seconds, out for 3. Let your ribs settle.","1 set \u00d7 2 minutes"],["ddadadce81bb4c59944e2c5bd27d61c0","Lie on your side and draw a slow circle with the top leg. Roll over and do the other side.","1 set \u00d7 8 reps, each side"],["f6043748df484011a7d703c5f13580b8","Hands behind you, feet wide. Swing both knees slowly from one side to the other.","1 set \u00d7 10 reps, each side"],["429fa1b6428d4a76b19395eaf8b4e6f9","On hands and one bent knee, other leg out to the side. Rock your hips slowly back and forward with a long spine.","1 set \u00d7 10 reps, each side"],["57c6633ac9c7405f879ed22d5b53e324","Sit with knees bent and hands behind you. Lift your chest and draw your shoulder blades back, then relax.","1 set \u00d7 15 reps"]],[["71ebc89606a24c8e8a0e52f61127ef02","On your back, knees bent. Peel your spine up one section at a time, then lay it back down slowly.","1 set \u00d7 10 reps"],["59577b4257c04c5d85e875f51b7a4011","Sit with both knees bent to right angles. Keep your spine long and lean over the front leg, then change sides.","1 set \u00d7 10 reps, each side"],["57c6633ac9c7405f879ed22d5b53e324","Sit with knees bent and hands behind you. Lift your chest and draw your shoulder blades back, then relax.","1 set \u00d7 15 reps"],["68988122f7444c2a9f6448359e51b9f0","On hands and knees, reach one arm up and let your ribs turn with it. Change arms.","1 set \u00d7 8 reps, each side"],["9723ce50d41d4ad2927fe183db033c22","Sit, round your back and roll back and up again. Keep it small and smooth.","1 set \u00d7 8 reps"]],[["ddadadce81bb4c59944e2c5bd27d61c0","Lie on your side and draw a slow circle with the top leg. Roll over and do the other side.","1 set \u00d7 8 reps, each side"],["f6043748df484011a7d703c5f13580b8","Hands behind you, feet wide. Swing both knees slowly from one side to the other.","1 set \u00d7 10 reps, each side"],["99ba71f078ef477f9d307b4c68f71eea","Kneel with your hands on a box or couch. Sink your chest between your arms, then lift it back.","1 set \u00d7 10 reps"],["429fa1b6428d4a76b19395eaf8b4e6f9","On hands and one bent knee, other leg out to the side. Rock your hips slowly back and forward with a long spine.","1 set \u00d7 10 reps, each side"],["71ebc89606a24c8e8a0e52f61127ef02","On your back, knees bent. Peel your spine up one section at a time, then lay it back down slowly.","1 set \u00d7 10 reps"]],[["5817d5a764ba4c80b952ae82998d8f0a","Stand tall and take slow breaths: in for 2 seconds, out for 3. Let your ribs settle.","1 set \u00d7 2 minutes"],["59577b4257c04c5d85e875f51b7a4011","Sit with both knees bent to right angles. Keep your spine long and lean over the front leg, then change sides.","1 set \u00d7 10 reps, each side"],["68988122f7444c2a9f6448359e51b9f0","On hands and knees, reach one arm up and let your ribs turn with it. Change arms.","1 set \u00d7 8 reps, each side"],["9723ce50d41d4ad2927fe183db033c22","Sit, round your back and roll back and up again. Keep it small and smooth.","1 set \u00d7 8 reps"],["57c6633ac9c7405f879ed22d5b53e324","Sit with knees bent and hands behind you. Lift your chest and draw your shoulder blades back, then relax.","1 set \u00d7 15 reps"]],[["5817d5a764ba4c80b952ae82998d8f0a","Stand tall and take slow breaths: in for 2 seconds, out for 3. Let your ribs settle.","1 set \u00d7 2 minutes"],["ddadadce81bb4c59944e2c5bd27d61c0","Lie on your side and draw a slow circle with the top leg. Roll over and do the other side.","1 set \u00d7 8 reps, each side"],["71ebc89606a24c8e8a0e52f61127ef02","On your back, knees bent. Peel your spine up one section at a time, then lay it back down slowly.","1 set \u00d7 10 reps"],["59577b4257c04c5d85e875f51b7a4011","Sit with both knees bent to right angles. Keep your spine long and lean over the front leg, then change sides.","1 set \u00d7 10 reps, each side"],["f6043748df484011a7d703c5f13580b8","Hands behind you, feet wide. Swing both knees slowly from one side to the other.","1 set \u00d7 10 reps, each side"],["57c6633ac9c7405f879ed22d5b53e324","Sit with knees bent and hands behind you. Lift your chest and draw your shoulder blades back, then relax.","1 set \u00d7 15 reps"],["68988122f7444c2a9f6448359e51b9f0","On hands and knees, reach one arm up and let your ribs turn with it. Change arms.","1 set \u00d7 8 reps, each side"],["99ba71f078ef477f9d307b4c68f71eea","Kneel with your hands on a box or couch. Sink your chest between your arms, then lift it back.","1 set \u00d7 10 reps"]]],
    "stretch":{"0":[["a9b8d1fa040b4802a9c14b5d690b9b30","Rest one shin on a box or bench and lean your chest toward it with a long spine.","2 sets \u00d7 40 seconds, each side. Build to 2 minutes"],["0717c34042024217a15020a314ea2d90","No weights yet. Sit with your soles together and lower your knees slowly, then hold still at the bottom.","3 sets \u00d7 40 seconds. Build to 2 minutes"]],"2":[["9197a662ee9c45bfbc776129cd75f69d","Fold forward with your hands down and bend one knee at a time.","3 sets \u00d7 30 seconds. Build to 2 minutes"],["96463cfefbbe49479c02234ef8664c71","Hands on a wall and the ball of one foot raised on a block. Move slowly in and out of the calf stretch, then stay in it.","2 sets \u00d7 60 seconds, each side. Build to 2 minutes"]],"4":[["cef6a180d0c746e39b60a7868c40d698","No weight yet. One knee down in front of a box or couch, back foot up on it, other foot forward. Stay tall and squeeze the back glute.","2 sets \u00d7 40 seconds, each side. Build to 2 minutes"],["99ba71f078ef477f9d307b4c68f71eea","Kneel with your hands on a box or couch and sink your chest, then lift it back. Move slowly.","2 sets \u00d7 15 reps. Then hold the bottom, build to 2 minutes"]]},
    "squat":[["152d05783d5b4e8790e7a08ee1ef7572","Lie on your back with your feet up on a wall and knees bent, like a squat turned on its side. Settle into a depth that feels easy.","3 sets \u00d7 20 seconds"],["152d05783d5b4e8790e7a08ee1ef7572","Same position, hips a little closer to the wall each week. The coach\u2019s hold is 60 seconds.","3 sets \u00d7 40 seconds"],["4c87bb3582d849c49a48911c8abcc7cc","Feet wide, toes slightly out, sit straight down a little way. Hold a door frame if you need it.","2 sets \u00d7 20 seconds"],["e9ba15a4f35e4a63ac8ac92e4b280859","Follow the coach\u2019s routine with your lightest band and a depth you control.","1 easy round"]],
    "feet":["c82af4ca76864eedacf402212d464723","2df609576ff841efb482febf0484f038"],"screen":"20cb7febbd1145f19fa6e7519c38470e"};
  var MW_START = [2026, 11, 29];
  var MW_WEEKS = 40;
  var MW_STAGES = [[0, 0], [1, 6], [7, 12], [13, 20], [21, 28], [29, 40]];
  var MW_TABLE = {
    2: [['A1A', 'H1A'], ['S1A', 'C1'], ['A1B', 'H1B'], ['A1A', 'H1A'], ['S1B', 'C1'], ['A1B', 'H1B']],
    3: [['A2A', 'H2A'], ['LP', 'L1'], ['S2A', 'C2'], ['A2B', 'H2B'], ['LP', 'L1'], ['S2B', 'C2']],
    4: [['A3A', 'H3A'], ['LP', 'L2A'], ['S3A', 'C3'], ['A3B', 'H3B'], ['LP', 'L2B'], ['S3B', 'C3']],
    5: [['RA'], ['A3A', 'H3A'], ['RB'], ['LP', 'L3A'], ['RA'], ['LP', 'L3B', 'S3A']]
  };
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  var mwChecks = load('mwChecks', {});

  function dayAdd(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function dayDiff(a, b) {
    return Math.round((Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) - Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) / 864e5);
  }
  function dayKey(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

  // Everything planned for one date, in order from the floor up: [{ part, items: [[lessonId, note]] }]
  function mwDay(d) {
    var start = new Date(MW_START[0], MW_START[1], MW_START[2]);
    var sunday = dayAdd(start, -start.getDay());
    var week = Math.floor(dayDiff(d, sunday) / 7);
    var dow = d.getDay();
    if (dayDiff(d, start) < 0 || week > MW_WEEKS) return null;
    var stage = 0;
    MW_STAGES.forEach(function (r, i) { if (week >= r[0] && week <= r[1]) stage = i; });
    var out = [];
    var keys = [];
    var cf = 0;
    var ringWeek = 0;
    function ids(list) { return list.map(function (id) { return [id, '']; }); }

    if (stage === 1) {
      var phase = week === 1 ? 1 : week <= 3 ? 2 : 3;
      var n = (week - 1) * 7 + dow;
      if (dow < 6) keys.push('MBF' + phase + 'ABCABC'.charAt(dow));
      if (n < 30 && (n + 1) % 7 !== 0) cf = n + 1;
      if (n >= 30 && ((week === 5 && (dow === 2 || dow === 4)) || (week === 6 && (dow === 0 || dow === 2 || dow === 4)))) keys.push('C1');
    } else if (stage > 1 && dow < 6) {
      keys = MW_TABLE[stage][dow];
      if (keys[0].charAt(0) === 'R') {
        ringWeek = (week - 29) % 3 + 1;
        keys = ['PREP', 'BS' + (Math.min(3, Math.floor((week - 29) / 3)) + 1) + keys[0].charAt(1)];
      }
    }

    out.push({ part: 'Floor Time', items: MW.floor[dow] });
    if ((keys.length || cf) && !/^(MBF1[AB]|MBF2[AB]|MBF3|A\d|LP)/.test(keys[0] || '')) out.push({ part: 'Feet first', items: [[MW.feet[0], 'Slow and controlled.', '1 set \u00d7 20 reps'], [MW.feet[1], 'Keep the arch lifted.', '1 set \u00d7 20 seconds, each side']] });
    if (stage === 0 && dow >= 2 && dow <= 5) out.push({ part: 'Learn', items: ids([MW.ses.LEARN.x[dow - 2]]) });
    if (stage === 0 && dow === 6) out.push({ part: 'Screening', items: ids([MW.screen]) });
    keys.forEach(function (k) {
      var ring = ringWeek && k !== 'PREP';
      out.push({ part: MW.ses[k].t + (ring ? ', use row W' + ringWeek : ''), key: k, items: ids(MW.ses[k].x) });
    });
    if (cf) out.push({ part: 'Core Functions, Day ' + cf, items: ids([MW.ses.CF.x[cf - 1]]) });
    if (week >= 1 && week <= 12 && (dow === 1 || dow === 3 || dow === 5)) {
      out.push({ part: 'Squat practice', items: [MW.squat[week <= 2 ? 0 : week <= 4 ? 1 : week <= 9 ? 2 : 3]] });
    }
    if (dow === 0 || dow === 2 || dow === 4) out.push({ part: 'Deep Stretch', items: MW.stretch[dow] });
    return { week: week, parts: out };
  }

  var mwCache = null;
  function moveWell() {
    if (!catalog || !catalog.courses) return null;
    var now = new Date();
    var stamp = dayKey(now) + '|' + catalog.at;
    if (mwCache && mwCache.stamp === stamp && mwCache.from === catalog) return mwCache.course;

    var byId = {};
    catalog.courses.forEach(function (c) {
      c.sections.forEach(function (s) { s.lessons.forEach(function (l) { byId[l.mid] = { l: l, c: c }; }); });
    });
    var start = new Date(MW_START[0], MW_START[1], MW_START[2]);
    var today = dayDiff(now, start) < 0 ? start : now;
    var sections = [];

    function section(d, group, id) {
      var day = mwDay(d);
      if (!day) return;
      var key = dayKey(d);
      var lessons = [];
      day.parts.forEach(function (p) {
        p.items.forEach(function (it) {
          var hit = byId[it[0]];
          if (!hit) return;
          var ck = key + '|' + p.part + '|' + it[0];
          lessons.push({
            id: hit.l.id, mid: hit.l.mid, title: hit.l.title, video: hit.l.video, thumb: hit.l.thumb, ms: hit.l.ms,
            base: hit.l, cid: hit.c.id, check: ck, part: p.part, tip: it[1], dose: it[2] || '', skoolDone: !!mwChecks[ck]
          });
        });
      });
      if (!lessons.length) return;
      var name = DAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate();
      sections.push({ id: 'mw:' + id, title: name, group: group, label: name, big: String(d.getDate()), prefix: DAYS[d.getDay()], kind: 'num', lessons: lessons });
    }

    section(today, today === now ? 'Today' : 'Starts here', 'today');
    var sun = dayAdd(today, -today.getDay());
    for (var i = 0; i < 14; i++) {
      var d = dayAdd(sun, i);
      var info = mwDay(d);
      if (info) section(d, 'Week ' + info.week, dayKey(d));
    }
    if (!sections.length) return null;
    var first = byId[sections[0].lessons[0].mid];
    var course = { id: 'movewell', mw: true, title: 'Move Well', cover: first.c.cover, sections: sections, extraTotal: 0, extraDone: 0 };
    mwCache = { stamp: stamp, from: catalog, course: course };
    return course;
  }

  /* ---------- coach's notes (sets, reps, cues) ---------- */

  // Skool stores lesson text as rich-text JSON prefixed with [v2]; turn it into plain lines.
  function descLines(desc) {
    if (!desc) return [];
    var raw = String(desc);
    var lines = [];
    var cur = '';
    function push() { var t = cur.replace(/\s+/g, ' ').trim(); if (t) lines.push(t); cur = ''; }
    try {
      var json = JSON.parse(raw.replace(/^\[v\d+\]/, ''));
      (function walk(n) {
        if (Array.isArray(n)) { n.forEach(walk); return; }
        if (!n || typeof n !== 'object') return;
        if (n.type === 'text' && n.text) cur += n.text;
        if (n.type === 'hardBreak') push();
        if (/image/i.test(n.type || '') && n.attrs) {
          var src = n.attrs.src || n.attrs.originalSrc || n.attrs.url;
          if (/^https:\/\//.test(src || '')) { push(); lines.push('[img]' + src); }
        }
        if (n.content) walk(n.content);
        if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem') push();
      })(json);
      push();
    } catch (e) {
      raw.replace(/<[^>]+>/g, '\n').split(/\n+/).forEach(function (t) { cur = t; push(); });
    }
    return lines;
  }

  var NOTES_MAX_AGE = 3 * 24 * 3600 * 1000;
  function notesFor(l) { var n = notesCache[l.id]; return n ? n.x : null; }

  function fetchNotes(c, l) {
    return nextData('/' + GROUP + '/classroom/' + encodeURIComponent(l.cid || c.id) + '?md=' + encodeURIComponent(l.mid)).then(function (d) {
      var tree = d && d.props && d.props.pageProps && d.props.pageProps.course;
      var found = null;
      (function walk(n) {
        if (!n || found) return;
        var node = n.course || n;
        if (node.id === l.mid) { found = node; return; }
        (n.children || []).forEach(walk);
      })(tree);
      var lines = descLines(found && found.metadata && found.metadata.desc);
      notesCache[l.id] = { x: lines, at: Date.now() };
      save('notes', notesCache);
      return lines;
    });
  }

  // Load notes for a day's exercises a couple at a time, updating rows as they arrive.
  function loadDayNotes(c, s, onEach) {
    var todo = s.lessons.filter(function (l) {
      if (l.tip) return false;
      var n = notesCache[l.id];
      return !n || Date.now() - n.at > NOTES_MAX_AGE;
    });
    var next = 0;
    function worker() {
      if (next >= todo.length) return Promise.resolve();
      var l = todo[next++];
      return fetchNotes(c, l).then(function (lines) { onEach(l, lines); }, function () { onEach(l, notesFor(l)); }).then(worker);
    }
    return Promise.all([worker(), worker()]);
  }
  function touch(course) { recent[course.id] = Date.now(); save('recent', recent); }

  function secStats(s) {
    var n = 0, ms = 0;
    s.lessons.forEach(function (l) { if (isDone(l)) n++; ms += l.ms; });
    return { done: n, total: s.lessons.length, complete: n === s.lessons.length, started: n > 0, ms: ms };
  }
  function courseStats(c) {
    if (c.mw) { var td = secStats(c.sections[0]); return { done: td.done, total: td.total }; }
    var n = c.extraDone || 0, t = c.extraTotal || 0;
    c.sections.forEach(function (s) { s.lessons.forEach(function (l) { t++; if (isDone(l)) n++; }); });
    return { done: n, total: t };
  }
  // The furthest session you've touched; if it's finished, the one after it.
  function nextSection(c) {
    if (c.mw) return c.sections[0];
    var last = -1;
    c.sections.forEach(function (s, i) { if (secStats(s).started) last = i; });
    if (last < 0) return c.sections[0];
    if (!secStats(c.sections[last]).complete) return c.sections[last];
    return c.sections[last + 1] || null;
  }
  function resumeIndex(s) {
    for (var i = 0; i < s.lessons.length; i++) if (!isDone(s.lessons[i])) return i;
    return 0;
  }
  function continueCourse() {
    var cs = catalog.courses;
    var best = null, bt = 0;
    cs.forEach(function (c) { var t = recent[c.id] || 0; if (t > bt && nextSection(c)) { best = c; bt = t; } });
    if (best) return best;
    var most = null, mc = 0;
    cs.forEach(function (c) { var st = courseStats(c); if (st.done > mc && st.done < st.total) { most = c; mc = st.done; } });
    return most || cs[0];
  }
  function findCourse(id) {
    if (!catalog) return null;
    if (id === 'movewell') return moveWell();
    for (var i = 0; i < catalog.courses.length; i++) if (catalog.courses[i].id === id) return catalog.courses[i];
    return null;
  }
  function findSection(c, id) {
    if (!c) return null;
    for (var i = 0; i < c.sections.length; i++) if (c.sections[i].id === id) return c.sections[i];
    return null;
  }
  function sectionName(s) { return s.group ? s.group + ', ' + s.label : s.label; }

  /* ------------------------------------------------------------------ */
  /* Screen stack and focus                                              */
  /* ------------------------------------------------------------------ */

  var stack = [];
  var screens = {};
  var focused = null;
  var scale = 1;

  function current() { return stack[stack.length - 1]; }
  function leaveCurrent() {
    var cur = current();
    if (cur && screens[cur.name].leave) screens[cur.name].leave(cur.p, cur);
  }
  function go(name, params, replace) {
    leaveCurrent();
    if (replace) stack.pop();
    stack.push({ name: name, p: params || {}, focus: null });
    render();
  }
  function reset(name, params) {
    leaveCurrent();
    stack = [{ name: name, p: params || {}, focus: null }];
    render();
  }
  function back() {
    if (stack.length <= 1) return false;
    leaveCurrent();
    stack.pop();
    render();
    return true;
  }
  function render() {
    var cur = current();
    var sc = screens[cur.name];
    if (sc.valid && !sc.valid(cur.p)) {
      if (cur.name === 'home' || !screens.home.valid()) { boot(true); return; }
      stack = [{ name: 'home', p: {}, focus: null }];
      cur = current();
      sc = screens.home;
    }
    focused = null;
    screenEl.innerHTML = sc.html(cur.p, cur);
    paint(screenEl);
    if (sc.after) sc.after(cur.p, cur);
    restoreFocus(cur);
  }

  function paint(root) {
    Array.prototype.forEach.call(root.querySelectorAll('[data-bg]'), function (el) {
      var u = el.getAttribute('data-bg');
      if (u) el.style.backgroundImage = 'url("' + u.replace(/"/g, '%22') + '")';
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-w]'), function (el) {
      var w = Math.max(0, Math.min(1, parseFloat(el.getAttribute('data-w')) || 0));
      el.style.width = (w * 100) + '%';
    });
    fitAll(root);
  }
  function fitAll(root) {
    Array.prototype.forEach.call(root.querySelectorAll('[data-fit]'), function (el) {
      el.style.fontSize = '';
      var size = parseFloat(window.getComputedStyle(el).fontSize);
      var floor = parseFloat(el.getAttribute('data-fit')) || 40;
      while (el.scrollWidth > el.clientWidth + 1 && size > floor) {
        size -= 6;
        el.style.fontSize = size + 'px';
      }
    });
  }

  function focusables() { return Array.prototype.slice.call(screenEl.querySelectorAll('[data-f]')); }
  function setFocus(el, instant, noReveal) {
    if (focused && focused !== el) focused.classList.remove('is-f');
    focused = el || null;
    if (!el) return;
    el.classList.add('is-f');
    var cur = current();
    if (cur) cur.focus = el.getAttribute('data-key');
    var g = el.closest('[data-group]');
    if (g) g.setAttribute('data-last', el.getAttribute('data-key'));
    if (!noReveal) reveal(el, instant);
  }
  function restoreFocus(cur) {
    var el = null;
    if (cur.focus) el = screenEl.querySelector('[data-key="' + cssq(cur.focus) + '"]');
    if (!el) el = screenEl.querySelector('[data-default]');
    if (!el) el = focusables()[0];
    if (el) setFocus(el, true);
  }

  function box(el) {
    var r = el.getBoundingClientRect();
    return { l: r.left, t: r.top, r: r.right, b: r.bottom, cx: (r.left + r.right) / 2, cy: (r.top + r.bottom) / 2 };
  }
  function gap(a1, a2, b1, b2) { if (b2 < a1) return a1 - b2; if (b1 > a2) return b1 - a2; return 0; }
  function score(dir, a, b) {
    if (dir === 'right') {
      if (b.cx <= a.cx + 1 || b.l < a.l + 1) return Infinity;
      return Math.max(0, b.l - a.r) + gap(a.t, a.b, b.t, b.b) * 4 + Math.abs(b.cy - a.cy) * 0.15;
    }
    if (dir === 'left') {
      if (b.cx >= a.cx - 1 || b.r > a.r - 1) return Infinity;
      return Math.max(0, a.l - b.r) + gap(a.t, a.b, b.t, b.b) * 4 + Math.abs(b.cy - a.cy) * 0.15;
    }
    if (dir === 'down') {
      if (b.cy <= a.cy + 1 || b.t < a.t + 1) return Infinity;
      return Math.max(0, b.t - a.b) + gap(a.l, a.r, b.l, b.r) * 2 + Math.abs(b.cx - a.cx) * 0.05;
    }
    if (dir === 'up') {
      if (b.cy >= a.cy - 1 || b.b > a.b - 1) return Infinity;
      return Math.max(0, a.t - b.b) + gap(a.l, a.r, b.l, b.r) * 2 + Math.abs(b.cx - a.cx) * 0.05;
    }
    return Infinity;
  }
  function move(dir) {
    var list = focusables();
    if (!list.length) return false;
    if (!focused || list.indexOf(focused) < 0) { setFocus(list[0]); return true; }
    var a = box(focused);
    var best = null, bestScore = Infinity;
    list.forEach(function (el) {
      if (el === focused) return;
      var s = score(dir, a, box(el));
      if (s < bestScore) { bestScore = s; best = el; }
    });
    if (!best) return false;
    var g = best.closest('[data-group]');
    var cg = focused.closest('[data-group]');
    if (g && g !== cg) {
      var lk = g.getAttribute('data-last');
      var rem = lk ? g.querySelector('[data-key="' + cssq(lk) + '"]') : null;
      if (rem) best = rem;
    }
    setFocus(best);
    return true;
  }
  // Keep the focused item inside its scrolling row or column.
  function reveal(el, instant) {
    var node = el.parentNode;
    while (node && node !== screenEl && node.getAttribute) {
      var axis = node.getAttribute('data-scroll');
      if (axis) {
        node.style.scrollBehavior = instant ? 'auto' : '';
        var er = el.getBoundingClientRect();
        var nr = node.getBoundingClientRect();
        if (axis === 'x') {
          var px = 112 * scale;
          if (er.left < nr.left + px) node.scrollLeft -= (nr.left + px - er.left) / scale;
          else if (er.right > nr.right - px) node.scrollLeft += (er.right - (nr.right - px)) / scale;
        } else {
          var py = 150 * scale;
          if (er.top < nr.top + py) node.scrollTop -= (nr.top + py - er.top) / scale;
          else if (er.bottom > nr.bottom - py) node.scrollTop += (er.bottom - (nr.bottom - py)) / scale;
        }
      }
      node = node.parentNode;
    }
  }

  /* ------------------------------------------------------------------ */
  /* Remote control                                                      */
  /* ------------------------------------------------------------------ */

  var KEYS = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 27: 'back', 8: 'back', 179: 'playpause', 32: 'playpause', 227: 'rew', 228: 'ff', 412: 'rew', 417: 'ff' };
  var NAMED = { MediaPlayPause: 'playpause', MediaRewind: 'rew', MediaFastForward: 'ff', GoBack: 'back', BrowserBack: 'back' };

  document.addEventListener('keydown', function (e) {
    var k = KEYS[e.keyCode] || NAMED[e.key];
    if (!k) return;
    e.preventDefault();
    e.stopPropagation();
    handle(k);
  }, true);

  function handle(k) {
    var cur = current();
    if (!cur) return false;
    var sc = screens[cur.name];
    if (sc.key && sc.key(k, cur.p, cur) === true) return true;
    if (k === 'back') return back();
    if (k === 'ok') { activate(focused); return true; }
    if (k === 'left' || k === 'right' || k === 'up' || k === 'down') { move(k); return true; }
    return false;
  }
  function activate(el) {
    if (!el) return;
    var a = el.getAttribute('data-act');
    if (a && actions[a]) actions[a](el);
  }

  if (pointer) {
    document.addEventListener('click', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-f]') : null;
      var cur = current();
      if (!el && cur && cur.name === 'player' && P.mode === 'play') { togglePlay(); showOverlay(); return; }
      if (!el || !screenEl.contains(el)) return;
      e.preventDefault();
      setFocus(el, false, true);
      activate(el);
    });
    document.addEventListener('mouseover', function (e) {
      var el = e.target && e.target.closest ? e.target.closest('[data-f]') : null;
      if (el && el !== focused && screenEl.contains(el)) setFocus(el, false, true);
    });
    document.addEventListener('mousemove', function () {
      var cur = current();
      if (cur && cur.name === 'player') showOverlay();
    });
    document.addEventListener('wheel', function (e) {
      var node = e.target;
      while (node && node !== document.body && !(node.getAttribute && node.getAttribute('data-scroll'))) node = node.parentNode;
      if (!node || node === document.body || !node.getAttribute) return;
      e.preventDefault();
      node.style.scrollBehavior = 'auto';
      var d = (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? 40 : 1) / scale;
      if (node.getAttribute('data-scroll') === 'x') node.scrollLeft += d;
      else node.scrollTop += d;
    }, { passive: false });
  }

  function backButton(cls) {
    return pointer ? '<div class="btn small back-btn ' + (cls || '') + '" data-f data-key="back" data-act="goback">Back</div>' : '';
  }

  // Called by the Fire TV app for Back and media buttons.
  window.mtvKey = function (k) { return handle(k); };
  // The Fire TV app asks this before reloading to pick up newer screens.
  window.mtvCanReload = function () { var c = current(); return !c || c.name !== 'player'; };
  window.mtvBack = function () { return handle('back'); };

  var toastTimer = null;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('on');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('on'); }, 2800);
  }

  /* ------------------------------------------------------------------ */
  /* Actions                                                             */
  /* ------------------------------------------------------------------ */

  var actions = {
    play: function (el) {
      go('player', { c: el.getAttribute('data-c'), s: el.getAttribute('data-s'), i: parseInt(el.getAttribute('data-i'), 10) || 0 });
    },
    course: function (el) { go('program', { c: el.getAttribute('data-c') }); },
    section: function (el) { go('day', { c: el.getAttribute('data-c'), s: el.getAttribute('data-s') }); },
    refresh: function () { refresh(true); },
    goback: function () {
      var cur = current();
      if (cur && cur.name === 'player') returnToList(P.ctx ? 'v:' + P.ctx.i : null);
      else back();
    },
    signin: function () {
      if (nativeApp && nativeApp.signIn) nativeApp.signIn();
      else window.location.href = '/login';
    },
    retry: function () { boot(true); },
    skool: function () {
      var path = '/' + GROUP + '/classroom';
      if (nativeApp && nativeApp.openSkool) nativeApp.openSkool(path);
      else window.location.href = path;
    },
    retryvideo: function () { loadLesson(current().p); },
    skipvideo: function () {
      if (P.ctx.i + 1 < P.ctx.s.lessons.length) advance(P.ctx.i + 1);
      else returnToList('d:' + P.ctx.i);
    },
    tolist: function () { returnToList(P.ctx ? 'v:' + P.ctx.i : null); },
    toggleDone: function (el) {
      if (el.getAttribute('data-busy')) return;
      var c = findCourse(el.getAttribute('data-c'));
      var s = findSection(c, el.getAttribute('data-s'));
      var i = parseInt(el.getAttribute('data-i'), 10) || 0;
      var l = s && s.lessons[i];
      if (!l) return;
      var want = !isDone(l);
      var before = el.innerHTML;
      el.setAttribute('data-busy', '1');
      el.textContent = 'Saving\u2026';
      setDone(l, want).then(function () {
        var cur = current();
        if (cur && cur.name === 'day') { cur.focus = 'd:' + i; render(); }
        toast(l.check ? (want ? 'Done for this day' : 'Unchecked for this day') : want ? 'Marked done on Skool' : 'Marked not done on Skool');
      }, function (e) {
        el.removeAttribute('data-busy');
        el.innerHTML = before;
        toast(e && e.kind === 'signin' ? 'Skool signed you out. Sign in again to save progress.' : 'Couldn\'t save to Skool. Try again.');
      });
    }
  };

  /* ------------------------------------------------------------------ */
  /* Shared markup                                                       */
  /* ------------------------------------------------------------------ */

  function shellOutdated() {
    if (!nativeApp) return false;
    var v = 1;
    try { if (nativeApp.shellVersion) v = nativeApp.shellVersion(); } catch (e) { v = 1; }
    return v < SHELL_LATEST;
  }

  function topBar(withRefresh, withBack) {
    var logo = catalog && catalog.logo ? '<img src="' + attr(catalog.logo) + '" alt="">' : '';
    return '<div class="topbar"><div class="brand">' + logo + esc(catalog ? catalog.name : 'The Movement Skool') + '</div>' +
      '<div class="spacer"></div>' +
      (withRefresh && shellOutdated() ? '<div class="update-note">App update ready: enter 1080385 in Downloader</div>' : '') +
      (withRefresh && window.__mtvBundled ? '<div class="update-note">Turn on Allow User Scripts for this extension to get updates</div>' : '') +
      (withRefresh ? '<div class="ver">Version ' + APP_VERSION + '</div>' : '') +
      (withRefresh ? '<div class="btn small" data-f data-key="refresh" data-act="refresh">Refresh</div>' : '') +
      (withBack ? backButton() : '') +
      '</div>';
  }

  function pill(done, total) {
    var pct = total ? Math.round((done / total) * 100) : 0;
    return '<div class="pill' + (pct >= 12 ? ' on' : '') + '"><i data-w="' + (pct / 100) + '"></i><span>' + pct + '%</span></div>';
  }

  function playAttrs(c, s, i) {
    return ' data-act="play" data-c="' + attr(c.id) + '" data-s="' + attr(s.id) + '" data-i="' + i + '"';
  }

  /* ------------------------------------------------------------------ */
  /* Screens                                                             */
  /* ------------------------------------------------------------------ */

  // 1. All programs
  screens.home = {
    valid: function () { return !!(catalog && catalog.courses && catalog.courses.length); },
    html: function () {
      var plan = moveWell();
      var cards = (plan ? [plan] : []).concat(catalog.courses).map(function (c, ci) {
        var cs = courseStats(c);
        return '<div class="pcard" data-f' + (ci === 0 ? ' data-default' : '') + ' data-key="c:' + attr(c.id) + '" data-act="course" data-c="' + attr(c.id) + '">' +
          '<div class="img" data-bg="' + attr(c.cover) + '"></div>' +
          '<div class="body"><div class="ttl">' + esc(c.title) + '</div>' + pill(cs.done, cs.total) + '</div></div>';
      }).join('');
      return topBar(true) +
        '<div class="home-grid"><div class="vs" data-scroll="y"><div class="vs-inner">' + cards + '</div></div></div>';
    }
  };

  // 2. A program's days
  screens.program = {
    valid: function (p) { return !!findCourse(p.c); },
    html: function (p) {
      var c = findCourse(p.c);
      var cs = courseStats(c);
      var ns = nextSection(c) || c.sections[0];

      var side = '<div class="p-side"><div class="p-card">' +
        '<div class="cover" data-bg="' + attr(c.cover) + '"></div>' +
        '<div class="body"><h1>' + esc(c.title) + '</h1>' + pill(cs.done, cs.total) +
        '<div class="meta">' + cs.done + ' of ' + plural(cs.total, 'lesson', 'lessons') + (c.mw ? ' done today' : ' complete') + '</div></div>' +
        '</div></div>';

      var rows = [];
      c.sections.forEach(function (s) {
        var key = s.group || (s.kind === 'word' ? '' : '#');
        var last = rows[rows.length - 1];
        if (last && last.key === key) last.items.push(s);
        else rows.push({ key: key, label: s.group || '', items: [s] });
      });

      var grid = rows.map(function (r, ri) {
        var tiles = r.items.map(function (s) {
          var st = secStats(s);
          var wide = s.kind === 'word' || String(s.big).length > 2;
          var cls = 'tile' + (wide ? ' wide' : '') + (s === ns && !st.complete ? ' next' : '');
          var head = s.kind === 'word'
            ? '<div class="nm">' + esc(s.label) + '</div>'
            : '<div class="dn" data-fit="34"><span class="dd">' + esc(s.kind === 'day' ? 'Day' : (s.prefix || '')) + '</span>' + esc(s.big) + '</div>';
          return '<div class="' + cls + '" data-f' + (s === c.sections[0] ? ' data-default' : '') + ' data-key="s:' + attr(s.id) + '" data-act="section" data-c="' + attr(c.id) + '" data-s="' + attr(s.id) + '">' +
            head +
            '<div class="dl">' + esc(plural(st.total, 'exercise', 'exercises') + ', ' + minutes(st.ms)) + '</div>' +
            (st.complete ? '<div class="badge">' + CHECK + '</div>' : '') +
            (st.started && !st.complete ? '<div class="mini"><i data-w="' + (st.done / st.total) + '"></i></div>' : '') +
            '</div>';
        }).join('');
        return '<div class="grp" data-group="g' + ri + '"><div class="grp-l">' + esc(r.label) + '</div>' + tiles + '</div>';
      }).join('');

      return topBar(false, true) + side + '<div class="p-main"><div class="vs" data-scroll="y"><div class="vs-inner">' + grid + '</div></div></div>';
    }
  };

  // 3. A day: header band, then a scrolling list of exercises (video + coach's notes)
  function hasDose(t) { return t.length < 120 && /\d+\s*(x|\u00d7)\s*\d+|\d+\s*(sets?|reps?|rounds?|secs?|seconds|mins?|minutes)\b/i.test(t); }
  function notesHtml(l) {
    // Move Well's own instruction replaces the coach's target, which comes later in the plan.
    if (l.tip) return (l.dose ? '<div class="line dose">' + esc(l.dose) + '</div>' : '') + '<div class="line">' + esc(l.tip) + '</div>';
    var lines = notesFor(l);
    if (lines === null) return '<div class="none">Loading notes\u2026</div>';
    if (!lines.length) return '<div class="none">No notes for this one. Watch the video for the details.</div>';
    return lines.map(function (t) {
      // Some lessons keep their sets and reps in a picture of a table; show that table.
      if (t.indexOf('[img]') === 0) return '<img class="table" src="' + attr(t.slice(5)) + '" alt="Sets and reps by week">';
      return '<div class="line' + (hasDose(t) ? ' dose' : '') + '">' + esc(t) + '</div>';
    }).join('');
  }

  screens.day = {
    valid: function (p) { return !!findSection(findCourse(p.c), p.s); },
    html: function (p) {
      var c = findCourse(p.c);
      var s = findSection(c, p.s);
      var st = secStats(s);
      var name = s.group
        ? '<span class="g">' + esc(s.group) + '</span><span class="b">' + esc(s.label) + '</span>'
        : '<span class="b">' + esc(s.label) + '</span>';

      var head = '<div class="day-head">' + backButton('corner') + '<div class="titles">' +
          '<div class="course">' + esc(c.title) + '</div>' +
          '<div class="name' + (s.kind === 'word' ? ' word' : '') + '" data-fit="40">' + name + '</div></div>' +
        '<div class="prog"><div>' + st.done + ' of ' + plural(st.total, 'exercise', 'exercises') + ' done, ' + (c.mw ? minutes(st.ms) + ' of video' : 'about ' + minutes(st.ms)) + '</div>' +
          pill(st.done, st.total) + '</div></div>';

      var rows = s.lessons.map(function (l, i) {
        var d = isDone(l);
        var ref = ' data-c="' + attr(c.id) + '" data-s="' + attr(s.id) + '" data-i="' + i + '"';
        return '<div class="ex2' + (d ? ' done' : '') + '">' +
          '<div class="vid" data-f' + (i === 0 ? ' data-default' : '') + ' data-key="v:' + i + '"' + playAttrs(c, s, i) + '>' +
            '<div class="th" data-bg="' + attr(l.thumb) + '"></div><div class="play"></div>' +
            (l.ms ? '<div class="len">' + clock(l.ms / 1000) + '</div>' : '') + '</div>' +
          '<div class="info">' +
            '<div class="k">' + (l.part ? esc(l.part) + ', ' : '') + (l.part ? 'exercise ' : 'Exercise ') + (i + 1) + ' of ' + s.lessons.length + '</div>' +
            '<div class="t">' + esc(l.title) + '</div>' +
            '<div class="notes" id="notes-' + i + '">' + notesHtml(l) + '</div>' +
            '<div class="btn done-btn' + (d ? ' on' : '') + '" data-f data-key="d:' + i + '" data-act="toggleDone"' + ref + '>' +
              (d ? CHECK + ' Done' : 'Mark done') + '</div>' +
          '</div></div>';
      }).join('');

      return head + '<div class="d-list2"><div class="vs" data-scroll="y"><div class="vs-inner">' + rows + '</div></div></div>';
    },
    after: function (p, entry) {
      var c = findCourse(p.c);
      var s = findSection(c, p.s);
      loadDayNotes(c, s, function (l) {
        if (current() !== entry) return;
        var i = s.lessons.indexOf(l);
        var box = $('notes-' + i);
        if (box) box.innerHTML = notesHtml(l);
      });
    }
  };

  screens.loading = {
    html: function () {
      return '<div class="msg"><h1>Loading your programs</h1>' +
        '<p id="load-note">Getting the latest from The Movement Skool.</p></div>' +
        '<div class="loader"><i></i></div>';
    }
  };

  screens.signin = {
    html: function () {
      return '<div class="msg"><h1>Sign in to The Movement Skool</h1>' +
        '<p>You sign in once, on Skool\'s own sign-in page. Use the on-screen keyboard for your email and password.</p>' +
        '<p>After that, this app opens straight to your programs.</p>' +
        '<div class="actions"><div class="btn primary" data-f data-default data-key="signin" data-act="signin">Sign in</div></div></div>';
    }
  };

  screens.error = {
    html: function (p) {
      if (p.kind === 'format') {
        return '<div class="msg"><h1>Skool\'s pages changed</h1>' +
          '<p>The app couldn\'t read your programs from Skool, so it can\'t show them right now. Skool\'s own site still works in the meantime.</p>' +
          '<div class="actions"><div class="btn primary" data-f data-default data-key="retry" data-act="retry">Try again</div>' +
          '<div class="btn" data-f data-key="skool" data-act="skool">Open Skool\'s site</div></div></div>';
      }
      return '<div class="msg"><h1>Can\'t reach Skool</h1>' +
        '<p>Check that the Firestick is connected to the internet, then try again.</p>' +
        '<div class="actions"><div class="btn primary" data-f data-default data-key="retry" data-act="retry">Try again</div></div></div>';
    }
  };

  /* ------------------------------------------------------------------ */
  /* Player                                                              */
  /* ------------------------------------------------------------------ */

  var P = {
    iframe: null, kind: null, origin: null, ctx: null, lesson: null,
    t: 0, d: 0, playing: false, ended: false, gotMsg: false, mode: 'play',
    listenTimer: null, hideTimer: null
  };

  screens.player = {
    valid: function (p) {
      var s = findSection(findCourse(p.c), p.s);
      return !!(s && s.lessons[p.i]);
    },
    html: function () {
      return '<div class="pl" id="pl">' +
        '<div class="scrim-top"></div><div class="scrim-bot"></div>' +
        '<div class="info"><div class="where" id="pl-where"></div><div class="now" id="pl-now"></div><div class="of" id="pl-of"></div><div class="pnotes" id="pl-notes"></div></div>' +
        '<div class="bottom"><div class="prog"><i id="pl-bar"></i></div>' +
          '<div class="times"><span id="pl-t">0:00</span><span class="state" id="pl-state">Loading</span><span id="pl-d"></span></div>' +
          '<div class="hints">' +
            '<span class="hint"><span class="key">OK</span><span id="pl-okhint">Pause</span></span>' +
            '<span class="hint"><span class="key">&#9664; &#9654;</span>Back or ahead 10 seconds</span>' +
            '<span class="hint"><span class="key">Back</span>Exercise list</span>' +
          '</div></div>' +
        backButton('corner on-video') +
        '</div><div id="pl-panel"></div>';
    },
    after: function (p) {
      document.body.classList.add('is-playing');
      loadLesson(p);
    },
    leave: function () {
      destroyFrame();
      clearTimeout(P.hideTimer);
      document.body.classList.remove('is-playing');
      P.mode = 'play';
    },
    key: function (k) {
      if (k === 'back') { returnToList(P.ctx ? 'v:' + P.ctx.i : null); return true; }
      if (P.mode !== 'play') return false; // error panel uses normal button focus
      showOverlay();
      if (k === 'ok' || k === 'playpause') { togglePlay(); return true; }
      if (k === 'left' || k === 'rew') { seekBy(-10); return true; }
      if (k === 'right' || k === 'ff') { seekBy(10); return true; }
      if (k === 'pause') { if (P.playing) togglePlay(); return true; }
      if (k === 'up' || k === 'down') return true;
      return false;
    }
  };

  function $(id) { return document.getElementById(id); }

  function destroyFrame() {
    clearInterval(P.listenTimer);
    if (P.iframe && P.iframe.parentNode) P.iframe.parentNode.removeChild(P.iframe);
    P.iframe = null;
    playerEl.innerHTML = '';
  }

  // Back to the day's list, with the given item ('v:2' = video 3, 'd:2' = its Done button) selected.
  function returnToList(focusKey) {
    var below = stack[stack.length - 2];
    if (below && below.name === 'day' && focusKey) below.focus = focusKey;
    if (!back()) reset('home');
  }

  function loadLesson(p) {
    var c = findCourse(p.c);
    var s = findSection(c, p.s);
    var l = s.lessons[p.i];
    var v = l.video;
    P.ctx = { c: c, s: s, i: p.i };
    P.lesson = l;
    P.t = v.start || 0;
    P.d = l.ms ? l.ms / 1000 : 0;
    P.playing = false;
    P.ended = false;
    P.gotMsg = false;
    P.startFixed = false;
    P.mode = 'play';
    $('pl-panel').innerHTML = '';
    $('pl-where').textContent = c.title + ', ' + sectionName(s);
    $('pl-now').textContent = l.title;
    $('pl-of').textContent = 'Exercise ' + (p.i + 1) + ' of ' + s.lessons.length;
    $('pl-notes').textContent = l.tip || (l.dose ? l.dose + '   ' : '') + (notesFor(l) || []).filter(function (t) { return t.indexOf('[img]') !== 0; }).join('   ');
    $('pl-state').textContent = 'Loading';
    $('pl-okhint').textContent = 'Pause';
    updateTime();
    showOverlay(true);
    touch(c);

    destroyFrame();
    if (v.kind !== 'youtube' && v.kind !== 'vimeo') { playerError(); return; }

    var f = document.createElement('iframe');
    f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture');
    f.setAttribute('tabindex', '-1');
    f.setAttribute('allowfullscreen', '');
    if (v.kind === 'youtube') {
      P.kind = 'youtube';
      P.origin = 'https://www.youtube.com';
      f.src = 'https://www.youtube.com/embed/' + v.id + '?' + qs({
        enablejsapi: 1, autoplay: 1, controls: 0, rel: 0, playsinline: 1, iv_load_policy: 3,
        disablekb: 1, fs: 0, modestbranding: 1, cc_load_policy: 0, origin: window.location.origin,
        start: v.start || 0
      });
    } else {
      P.kind = 'vimeo';
      P.origin = 'https://player.vimeo.com';
      f.src = 'https://player.vimeo.com/video/' + v.id + '?' + qs({
        h: v.hash || undefined, autoplay: 1, title: 0, byline: 0, portrait: 0, dnt: 1,
        controls: 0, keyboard: 0, pip: 0
      }) + '#t=' + (v.start || 0) + 's';
    }
    f.onload = function () { if (P.iframe === f && P.kind === 'youtube') ytHandshake(); };
    playerEl.appendChild(f);
    P.iframe = f;
  }

  // YouTube's embed listens for JSON strings; Vimeo's player takes plain objects.
  function post(obj) {
    if (!P.iframe || !P.iframe.contentWindow) return;
    try { P.iframe.contentWindow.postMessage(P.kind === 'youtube' ? JSON.stringify(obj) : obj, P.origin); } catch (e) { /* frame gone */ }
  }
  function ytCmd(func, args) { post({ event: 'command', func: func, args: args || [], id: 1, channel: 'widget' }); }
  function ytHandshake() {
    var n = 0;
    clearInterval(P.listenTimer);
    P.listenTimer = setInterval(function () {
      if (P.gotMsg || n++ > 40) { clearInterval(P.listenTimer); return; }
      post({ event: 'listening', id: 1, channel: 'widget' });
      ytCmd('addEventListener', ['onStateChange']);
      ytCmd('addEventListener', ['onError']);
    }, 250);
  }

  window.addEventListener('message', function (e) {
    if (!P.iframe || e.source !== P.iframe.contentWindow) return;
    var data = e.data;
    if (typeof data === 'string') { try { data = JSON.parse(data); } catch (x) { return; } }
    if (!data || typeof data !== 'object') return;
    P.gotMsg = true;
    var ev = data.event;

    if (P.kind === 'youtube') {
      var info = data.info;
      if (ev === 'onReady') ytCmd('playVideo');
      if ((ev === 'infoDelivery' || ev === 'initialDelivery') && info && typeof info === 'object') {
        if (typeof info.currentTime === 'number') {
          P.t = info.currentTime;
          ensureStart();
        }
        if (info.duration) P.d = info.duration;
        if (typeof info.playerState === 'number') ytState(info.playerState);
        updateTime();
      }
      if (ev === 'onStateChange') ytState(typeof info === 'number' ? info : (info && info.playerState));
      if (ev === 'onError') playerError();
    } else if (P.kind === 'vimeo') {
      if (ev === 'ready') {
        ['ended', 'timeupdate', 'play', 'pause', 'error'].forEach(function (name) { post({ method: 'addEventListener', value: name }); });
        post({ method: 'setCurrentTime', value: P.lesson.video.start || 0 });
        post({ method: 'play' });
      }
      // Older Vimeo players report playProgress/finish instead of timeupdate/ended.
      if ((ev === 'timeupdate' || ev === 'playProgress') && data.data) {
        P.t = data.data.seconds || 0;
        ensureStart();
        if (data.data.duration) P.d = data.data.duration;
        if (!P.playing) setPlaying(true);
        updateTime();
      }
      if (ev === 'play' || ev === 'playing') setPlaying(true);
      if (ev === 'pause') setPlaying(false);
      if (ev === 'ended' || ev === 'finish') onEnded();
      if (ev === 'error') playerError();
    }
  });

  // Videos always start from the beginning (or the lesson's own start point),
  // even if YouTube or Vimeo remembers where you stopped last time.
  function ensureStart() {
    if (P.startFixed) return;
    P.startFixed = true;
    var start = P.lesson.video.start || 0;
    if (Math.abs(P.t - start) > 3) {
      if (P.kind === 'youtube') ytCmd('seekTo', [start, true]);
      else if (P.kind === 'vimeo') post({ method: 'setCurrentTime', value: start });
      P.t = start;
      updateTime();
    }
  }

  function ytState(s) {
    if (s === 1) setPlaying(true);
    else if (s === 2) setPlaying(false);
    else if (s === 0) onEnded();
  }

  function setPlaying(on) {
    var state = $('pl-state');
    if (!state) return;
    if (P.playing === on && state.textContent !== 'Loading') return;
    P.playing = on;
    state.textContent = on ? '' : 'Paused';
    $('pl-okhint').textContent = on ? 'Pause' : 'Play';
    showOverlay();
  }

  function updateTime() {
    var t = $('pl-t');
    if (!t) return;
    t.textContent = clock(P.t);
    $('pl-d').textContent = P.d ? clock(P.d) : '';
    $('pl-bar').style.width = (P.d ? Math.min(100, (P.t / P.d) * 100) : 0) + '%';
  }

  function showOverlay(stay) {
    var pl = $('pl');
    if (!pl) return;
    pl.classList.remove('quiet');
    clearTimeout(P.hideTimer);
    if (stay) return;
    if (P.playing && P.mode === 'play') {
      P.hideTimer = setTimeout(function () { if ($('pl')) $('pl').classList.add('quiet'); }, 4000);
    }
  }

  function togglePlay() {
    if (P.kind === 'youtube') ytCmd(P.playing ? 'pauseVideo' : 'playVideo');
    else if (P.kind === 'vimeo') post({ method: P.playing ? 'pause' : 'play' });
    setPlaying(!P.playing);
  }

  function seekBy(delta) {
    var t = Math.max(0, P.t + delta);
    if (P.d) t = Math.min(t, Math.max(0, P.d - 1));
    if (P.kind === 'youtube') ytCmd('seekTo', [t, true]);
    else if (P.kind === 'vimeo') post({ method: 'setCurrentTime', value: t });
    P.t = t;
    updateTime();
  }

  function advance(i) {
    var cur = current();
    cur.p.i = i;
    cur.focus = null;
    loadLesson(cur.p);
  }

  // When a video finishes, go back to the list with its Done button ready to press.
  function onEnded() {
    if (P.ended) return;
    P.ended = true;
    var i = P.ctx.i;
    var hasNext = i + 1 < P.ctx.s.lessons.length;
    returnToList(!isDone(P.lesson) ? 'd:' + i : (hasNext ? 'v:' + (i + 1) : 'd:' + i));
  }

  function playerError() {
    P.mode = 'error';
    clearTimeout(P.hideTimer);
    var panel = $('pl-panel');
    var hasNext = P.ctx.i + 1 < P.ctx.s.lessons.length;
    panel.innerHTML = '<div class="panel"><div class="side">' +
      '<div class="label">' + esc(P.lesson.title) + '</div>' +
      '<div class="nm">This video won\'t play here</div>' +
      '<div class="note">It may have been moved or made private on Skool. Try again, skip to the next exercise, or open it on Skool\'s site.</div>' +
      '<div class="actions"><div class="btn primary" data-f data-default data-key="rv" data-act="retryvideo">Try again</div>' +
      (hasNext ? '<div class="btn" data-f data-key="sv" data-act="skipvideo">Next exercise</div>' : '') +
      '<div class="btn" data-f data-key="tl" data-act="tolist">Exercise list</div>' +
      '<div class="btn" data-f data-key="sk" data-act="skool">Open Skool</div></div></div></div>';
    setFocus(panel.querySelector('[data-default]'));
  }

  /* ------------------------------------------------------------------ */
  /* Start-up and refresh                                                */
  /* ------------------------------------------------------------------ */

  function fit() {
    var w = window.innerWidth;
    var h = window.innerHeight;
    scale = Math.min(w / W, h / H);
    stage.style.transform = 'scale(' + scale + ')';
    stage.style.left = Math.round((w - W * scale) / 2) + 'px';
    stage.style.top = Math.round((h - H * scale) / 2) + 'px';
  }
  window.addEventListener('resize', function () { fit(); fitAll(screenEl); });
  fit();

  function boot(force) {
    if (!force && catalog && catalog.courses && catalog.courses.length) {
      reset('home');
      refresh(false);
      return;
    }
    reset('loading');
    fetchCatalog(function (n, total) {
      var note = $('load-note');
      if (note) note.textContent = n + ' of ' + total + ' programs loaded.';
    }).then(function (fresh) {
      catalog = fresh;
      save('catalog', catalog);
      reset('home');
    }, function (e) {
      if (e && e.kind === 'signin') reset('signin');
      else reset('error', { kind: (e && e.kind) || 'network' });
    });
  }

  var refreshing = false;
  function refresh(manual) {
    if (refreshing) return;
    refreshing = true;
    if (manual) toast('Checking Skool for updates');
    fetchCatalog().then(function (fresh) {
      refreshing = false;
      catalog = fresh;
      save('catalog', catalog);
      var cur = current();
      if (cur && (cur.name === 'home' || cur.name === 'program' || cur.name === 'day')) render();
      if (manual) toast('Up to date');
    }, function (e) {
      refreshing = false;
      if (e && e.kind === 'signin') reset('signin');
      else if (manual) toast(e && e.kind === 'format' ? 'Couldn\'t read Skool\'s pages' : 'Can\'t reach Skool right now');
    });
  }

  // Say so when a newer version has just arrived.
  var seenVersion = load('seenVersion', null);
  if (seenVersion !== APP_VERSION) {
    if (seenVersion !== null) setTimeout(function () { toast('Updated to version ' + APP_VERSION); }, 1200);
    save('seenVersion', APP_VERSION);
  }

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () { fitAll(screenEl); });
  }

  // Exposed for testing in a desktop browser.
  window.MTV = { boot: boot, mwDay: mwDay, refit: function () { fitAll(screenEl); }, state: function () { return { stack: stack, catalog: catalog }; } };

  boot(false);
})();
