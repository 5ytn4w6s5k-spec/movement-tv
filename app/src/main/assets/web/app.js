(function () {
  'use strict';

  var GROUP = 'movement';
  // Shown on the home screen. Raised with every change, so we can always tell
  // which version the TV is actually running.
  var APP_VERSION = 12;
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
  function setDone(l, done) {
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
    "ids":["83c270f00df84d959d42f8eeba70157a","89375e1e082748e4bdcb8a0655be87be","68988122f7444c2a9f6448359e51b9f0","c82af4ca76864eedacf402212d464723","2df609576ff841efb482febf0484f038","429fa1b6428d4a76b19395eaf8b4e6f9","59577b4257c04c5d85e875f51b7a4011","96463cfefbbe49479c02234ef8664c71","d06d3afab49d4108938592a69722d910","37ae303be9c94f0ea8e95663c2017d5c","9f9a026bfd6c47cfa1f3c1a32b7fa5a7","0f98c95e2aed4008a58394f32547420f","9197a662ee9c45bfbc776129cd75f69d","cef6a180d0c746e39b60a7868c40d698","71ebc89606a24c8e8a0e52f61127ef02","9ebaec51a6244b60a7389a4c319d3fcb","add96f02aa074aaca81f2ad41d56d672","5545aa586ca8483d982b46d3984f32fa","f6043748df484011a7d703c5f13580b8","152d05783d5b4e8790e7a08ee1ef7572","c47ef99ed4a442ec8df7ddfecc443117","386467d8d921460486381746027427c9","ac940b86c01e4ea5b3c53cb4000a10f5","42f38224765b47c9a56f58abbf428378","a9b8d1fa040b4802a9c14b5d690b9b30","57c6633ac9c7405f879ed22d5b53e324","ddadadce81bb4c59944e2c5bd27d61c0","8966172038f74c1088f0c98c3dd8e1fa","360c0fcd12de43008d14a2c0388a0a69","43c430a7c2684b69be5c87d3089ddb47","d09f7be083164f1785247f106fa93abe","ee84e62cc7924e6195ad3bf31daf9cf0","99ba71f078ef477f9d307b4c68f71eea","6172ba06fe404070bbb1e77a8fdb65e6","a9fcc55797e5446f90e7112e966ec44d","c519ad7325b74bb2b5482b349117205c","1bbfb9b572d64e6a9abfc0ece7dfd741","0717c34042024217a15020a314ea2d90","26571fba54bc4723907399e45928ff0a","2cf3de65eedc4d74ba71233dc05cd4f5","4c87bb3582d849c49a48911c8abcc7cc","bc92a1bd01284cd49b83a73363c6a5c6","736ee69e32ab4fe7921946228d9e78ae","e9ed6a12ee134c8389e3409b4a247c6b","de154a3fd1f7456ea596187000ad87b5","c9c87a5828d94d45864f7f4ff7df014c","f1222a1bb3c7429db9a722481b6dbf67","62358a1805c34ea6a4f0eb786e55dc4d","405866cefa684808b42d33f2b57ae3ed","f28bb62f0b3a432da124dc6147dba97a","63705e8ae1ce4a12a34a0080495bb8fb","43b82e4cbaac412e9a9b919972e0df28","13bbe1d4986747698076f1918b78e4ae","3db5ab75e26d4e66bbaf37beaab2c961","f90d0d5850184b8a92827180551d106d","d30e9a3d98f044c1acbb26c43ac3d033","26924ffdbcf64c25ad4d721a1ca7c244","46302bb8435b4a15a9c16815aa0ecdea","6087d5df4b2f47d2bb64bdc25c23ebbb","0cbe821ca94a438aa873ecf4cfab6f92","2ae5caf968be415f9ebf2ccdb2c1d7ed","c72a6cba305f44b6af955ed716a6a6d4","6265bba25ca1405f972a449bd9918f43","048aabe764a24a36bf9862a2373312ca","5a4d27e1bf81444a916ad00c678b1303","ec2e09bcb0bc48d19939303b24dfd961","349ed55b2e55415291ab9077e1dff4ad","3f5127f2a7544881af770867cbe74b57","681644b90ce343a5b3f530103be77337","baa19fcea84f48b4ac3106f8bd496fab","5ec35e8b2e73498fb0844888cd562780","e9e6444537c549d780d4ac199988742d","9bc0125257744f2daa7f04ca56d3fe6c","7b1d4e31ebc541cca2de2920a24985b6","31742a0de3734a56a7a3842bdb9e2d90","63b2cfaadcc94a989634684093260247","183a2992c6f84ab8a5a0dc86e96b8f1f","7fb8dbfcfe65487e893b348a6f3c0481","4ef0b8f4e6334cad8f09492a5c76e562","c47e709fb4e844d69fbbc19b33456b54","1db7ddfe0d094fd8b4cfe54a23cbc186","a212c0c85259480b992c4f59378d3999","de53d3737a1f414ba40a295a5cdfe197","178115afd7164bd5b563344dc8d2ec59","85251bc2d6c045449ddc77b6b88da5a3","a106fe75f2da41ab928e69b9d921b8b0","09b8537b8f75450eb77a33926c2de525","73abee75317043f2a835e001b8f26376","934af610e2f4438aa5a72ebe94ce47d2","aa83d1a0e20f4b068f4cfc52f0d8354b","71b5d3d649ed4143af28a0a1a28e20d1","50d0b394bab74b08ab140346d7277e85","cf576ab711fd4803bdedceed40fe80f6","b7a5d0ef037f4f81aeffb4531fb6d5c9","16c9d9092f2a4aa185db75ad96f3a4e3","986ed43b7d00487a9798d6019ccc82f2","281eb0dd2dfc4184a26b0c24e595c860","327ea2fc55214a6cb577ee645fb52d47","79ae866779314de8a3f0099528e6a84e","21fe379429dc4933bff50b6b2341e141","9723ce50d41d4ad2927fe183db033c22","3a929f0fbb424c73b8151d37e053a82f","d37b726c9c0f407581ae44b3459c73c3","6ab03a19e2b442d89375839b4a0944a4","c60d1f07d8344b2b86c7253e49ddccb8","bdb0562ca4e74859a595353609dfb221","b0645904e9334dda9183c57113130e5e","1397217e39c4468ca68cdec6bba68e24","a4fa410d770043b3838915900dc13294","f4a06a9cf19646cdb7a729d3f139c51d","c5242d2fc6dd47de94e50addc37152b4","95c8ca90728f455ab3fb1014ef9cfed7","df299ef46f404aeb9e25209dac349d8e","e3739c5b0b154ceb8334f8aff6cf629c","806357143a1f4f88b97b55ea2b07938b","d4fe2af948c7402985ed801d9f014edf","75735b84af3f42ddbbf042452fef5ebd","6f874e64e9cc4b09bfc80afd6ac93273","1a5e2de20f494c568296cf9ff9b2c1c4","6e09b4b3a8ee4229bd19547ca2c736b1","381e19e8b2944c37b53a0224ad5e8046","db8729818cc14bc89c6aafd6728a5c76","b49edb8dca6f45c2928802d35c7b9382","859ca772219048209837c3690ab69e09","3483ee4420f14d39aa8b6bca8f3a59ba","ed17ecd71cbc47b793887adea0d5c483","4a61db07b72f45148a84f54cd135b665","5217ad4c21914ba6b95304f39153fb17","61f165ce20b44500b092772d1994c9f7","fc08fdeb26694728bf6d1cf95ff67ca6","476e4043505849b8a1ef805d97b6cd16","7839c8eb31034e9abea1dfb71fe39d34","586412d22b7f45769d35b3ead622a4fb","308ebde4c6314826832e24e96d8cf760","d0ebe85faee841ba89e10fdbe084543d","5f1e67d4684c40c682160529012a88e1","a97092b968e54e88bb6a705ed3596e44","e9ba15a4f35e4a63ac8ac92e4b280859","6e9b3cdeabdb41b9bb43a415f2f00036","a6b75796ed634d15bd438f5d7d64b6e7","d0add7f1838042f490f864be2f80b089","b3e6f995fd6640428f5dccf2be4b4f7a","929424f8ef224e2fbcff2aebeee09d33","3a2f10bae935449080a349b9803fc36d","c50465edc08b487d8d8e62d277a32f81","8c0f459c36544d44a7d9394a5dcf8caa","d40b39b9cb2f41a0bc0b80b5ac26aab9","b14866e040434d95a624c60238654acb","0bd6232919ac43b795c9cc7edc4644d5","6066cbcd082b416ca80498c5c37e0c5b","2421b30be1fd416ab84e7a88670b1c82","c85634f841574f7588fa611705dffba3","04a6f12526ce41cc8db2ec517e4b667e","3ab92a2c0fb84e93909e265126864fab","94b1a7ef47be45548c7f8d17a795366e","ad8e92a700754476ba21caa5af29aa8d","fc541c5c1c27449191596134cac0f649","052fd4a85e774270b0b4ba88f754f9ff","563b52d19bfc44cdaa0c85ad83d406ba","97dfa975e3364173b5e6a921a87ebd6e","89fd73a606a34e3e9ad20ff2315d3eaa","566f2ea55c264e089e5a4fc01229129e","8b8347e17e8d4897819db8aeede8fc5f","1836eedafd07481484c0c87623877326","dbf439ba61f84888aa3eeeb3b6fd840d","476bb5329bb04fbc91acddf7f8e09381","661e49c85a314335b588be20a28e6eff","1c044ce050a244938c0b3d8b8c76afa0","de11edfaab0340a9a0af0ef5b190c03f","9aceb326b0dd4b02bc8229f4a58d844e","b34a6408a7384326b0a9b4c0a4f40e0f","0bc9efd8600d4835b860fc6cee3cef1f","a80599a5b9fa4f64b8f247f49ba64b37","aa5d84d0638a4e4cb8e7b3b517141a33","82fb249f55724fd8bc71ce0a8bc51092","c100529cc8dc49f286c1b7bb34649f18","ef085aa3f1794e3db561c80d425e80c0","84546ac267b84f89b2833ea1aeada914","d7a72028c8e945c890a31961488a1400","65198c4e921941fc86dd3382bbdde4c4","96e2180d072b46d6988bf17b86c49792","08334b3b91074f52bfd07c11ee20e3ef","af205803b6324e919ecf457481b235ba","f01a1fd76ffb404a86a939f4b7e2d5c4","f63aaa8ad8984bb1bf0206e9f485811d","27ee413df25746c180a6f706839bf563","41251c96ce0241cb83dc56b025285b0e","e4f1eec09bf845a79d507e110b6bf796","28df81fb443f4ffeb1eb00a032fbb679","cdf76e5b59b14503a3d2b1014c908456","614d8d60aad74ea6812571afcd4af66f","d3da6d34cee34c0284c4723215e41ae6","9a02b11fc5ec42bb806d8a0950e16fab","a416f720548d418ba32930c3543a42b6","1576cde76b0b4f42915bda90bb97310c","6c98c12eae9c477e8feb7eec5c2ec47d","7f2f52aecc904edf91a1819b7be58ae9","68b38239e270415f85ff42c2dafd81d7","c3157edfa1e5499b917a48d57c1081db","431ee6f92e4e473f974e4ba5efb34a16","f869b8472913426b9dba092220e84513","50a8ef4dd22d4674b4778139b5d0990f","f0383c6f3d07455cb9a6655512baf221","abe50a338b984a52bd5e2c513c86cf5c","b8f00939af8d454d8e1dd84f4a008280","62d8cf26ac8c4293b3fd2ea78bc9960d","cc9d2ffedf78441088454c2f0ca8417c","e5ea015528ac4d1db673b501bbd61f47","5e5473fdadd44624aa56d4bcf7479382","1ef045a371294ae6a01a2beec9e415f8","159b0a0c05d74f44bf543de13eccf116","ea3f618f16cd4c7dbc564d6a1df9c47f","574b49be526c44e6ac5b9ab57c7f0235","9c65245230524f7fa1894bc37255c174","3c6fb5a7ca3f4746b5200044d8248419","0bed8e84ad184c5a833fedbb6c887ad1","a6fbec5bcd1e42e19babe223cf0e99a5","65d6d01ba3f34e0c90471d8f6d11b38a","44c19768f0c64f25a04966f541377685","fec7a7092ec84205b8befbee32a15a49","1cae3302d5d64e8db0d39c92e255943e","b90f5ca18dc54e4282f60bc5675e463f","8cc263da09e9443bb69c4f4c6526579c","bcc6eab8110946f1b8e1917902a0cc24","0c79e1dd01fb4617a6ba9c2a894fefd7","eec80717577543c292dacca006a88dfd","43a4ac5eb8394df4ae3e3005f9dae09d","10ab7c231e64438cba35a8a0d6405a03","b7831ee1243c43fdb056b17ccd56dab8","5817d5a764ba4c80b952ae82998d8f0a"],
    "items":[[-1,"1 set \u00d7 2 minutes","Hug your knees and rock along your back. Then roll slowly onto each side and back, and let the floor press into the tight spots. Breathe slowly. Easier: Use a mat or carpet. If rocking bothers your lower back, only roll side to side.","Floor rolling"],[0,"1 set \u00d7 15 reps","Tip your pelvis slowly forward and back"],[1,"1 set \u00d7 10 reps",""],[2,"1 set \u00d7 8 reps, each side",""],[3,"1 set \u00d7 20 reps",""],[4,"1 set \u00d7 20 seconds, each side",""],[5,"1 set \u00d7 10 reps, each side",""],[6,"1 set \u00d7 10 reps, each side",""],[7],[8],[9],[10],[11],[12,"2 sets \u00d7 40 seconds","Hands on a chair or the floor. Bend one knee at a time, then stay down"],[13,"2 sets \u00d7 40 seconds, each side","No weight. Back foot on the couch, stay tall, squeeze the back glute"],[14,"1 set \u00d7 10 reps","Peel your spine up one piece at a time"],[15,"1 set \u00d7 60 seconds",""],[-1,"1 set \u00d7 5 reps, each way","Chin to chest, then roll your ear toward one shoulder and back. Keep your shoulders down. Easier: Smaller half circles. Never force your head back.","Slow neck half circles"],[7,"1 set \u00d7 60 seconds",""],[16,"1 set \u00d7 10 reps, each direction",""],[17,"1 set \u00d7 20 seconds, each side","The coach\u2019s pick for a tight lower back"],[18,"1 set \u00d7 10 reps",""],[19,"3 sets \u00d7 20 seconds","On your back, feet up on a wall. Only the hold"],[20,"2 sets \u00d7 20 seconds, each side","No weight at first"],[21,"2 sets \u00d7 8 reps","Bodyweight first"],[22,"3 sets \u00d7 10 reps, each side","Stand on a step so the heel can drop below it. Pause 2 seconds at the bottom of every rep. Easier: No weight, both feet.","Calf raise, full stretch"],[23,"2 sets \u00d7 15 reps",""],[-1,"2 sets \u00d7 12 reps","Slow up, slower down. Stop at shoulder height. Easier: Lighter weight. Keep your shoulders away from your ears.","Lateral raises"],[24,"2 sets \u00d7 40 seconds, each side","Shin on a box or bench, long spine, lean from the hips"],[25,"1 set \u00d7 15 reps",""],[26,"1 set \u00d7 8 reps, each side",""],[27],[28],[29],[12],[30],[31],[32,"2 sets \u00d7 40 seconds","Hands on a couch, sink your chest and rest there"],[-1,"1 set \u00d7 60 seconds","Kneel with your toes tucked under and sit back slowly toward your heels. Easier: Put a cushion on your heels, or keep some weight on your hands.","Kneeling toe stretch"],[33,"1 set \u00d7 20 reps",""],[-1,"3 sets \u00d7 8 reps","Use push-up handles so your chest can sink below your hands. Pause 1 second at the bottom. The drawing shows rings; the shape is the same. Easier: Hands on a bench or box.","Push-ups on handles, deep"],[-1,"3 sets \u00d7 8 reps, each side","Kneel tall with your palm facing in. Press up and reach at the top without leaning. Easier: Lighter weight, or sit on your shins.","One-arm hammer press, kneeling"],[34,"3 sets \u00d7 8 reps","Reach long at the bottom and let your shoulder blades spread. Pull the rings to your ribs. Easier: Walk your feet back so you stand taller. No rings up yet? Do dumbbell rows.","Ring rows, full reach"],[-1,"3 sets \u00d7 12 reps","Slow up, slower down. Stop at shoulder height. Easier: Lighter weight. Keep your shoulders away from your ears.","Lateral raises"],[-1,"2 sets \u00d7 10 reps","Straighten your arms completely at the bottom of every rep. Easier: Lighter weight.","Curls, full stretch"],[35,"2 sets \u00d7 8 reps","Light band, long stretch behind your head"],[27,"1 set \u00d7 60 seconds",""],[36],[37,"2 sets \u00d7 40 seconds","No weights. Soles together, sink and stay. Sit on a cushion if your back rounds"],[20],[38],[39],[24],[40],[41],[42,"3 sets \u00d7 30 seconds","Hang loose from the bar. Let your spine and lats lengthen, and breathe. Easier: Keep your feet on the floor and take some of the weight.","Dead hang"],[-1,"3 sets \u00d7 5 reps","Start every rep from a full, long hang. Lower for 3 seconds. Easier: When you can\u2019t get another clean rep, finish the set with ring rows.","Pull-ups from a full hang"],[-1,"3 sets \u00d7 10 reps, each side","Let the weight pull your shoulder down and forward. Then row and turn your chest open. Easier: Lighter weight and a smaller turn.","Dumbbell row with a turn"],[-1,"3 sets \u00d7 10 reps","Sit on your shins like picture 3, ribs down, back tall. Press both dumbbells straight up and lower slowly. Easier: Put a cushion on your heels, or kneel tall.","Shoulder press, sitting on your shins"],[-1,"3 sets \u00d7 14 reps","Slow up, slower down. Stop at shoulder height. Easier: Lighter weight. Keep your shoulders away from your ears.","Lateral raises"],[43,"2 sets \u00d7 12 reps","Big overhead stretch, light band"],[44],[45],[46],[47],[48],[7,"2 sets \u00d7 40 seconds, each side","Ball of the foot on a block. Go in and out, then stay in it"],[20,"2 sets \u00d7 25 seconds, each side","No weight at first"],[21,"2 sets \u00d7 10 reps","Bodyweight first"],[22,"3 sets \u00d7 12 reps, each side","Stand on a step so the heel can drop below it. Pause 2 seconds at the bottom of every rep. Easier: No weight, both feet.","Calf raise, full stretch"],[23,"2 sets \u00d7 20 reps",""],[-1,"2 sets \u00d7 14 reps","Slow up, slower down. Stop at shoulder height. Easier: Lighter weight. Keep your shoulders away from your ears.","Lateral raises"],[49],[15],[50],[51],[52],[53],[-1,"3 sets \u00d7 10 reps","Use push-up handles so your chest can sink below your hands. Pause 1 second at the bottom. The drawing shows rings; the shape is the same. Easier: Hands on a bench or box.","Push-ups on handles, deep"],[-1,"3 sets \u00d7 10 reps, each side","Kneel tall with your palm facing in. Press up and reach at the top without leaning. Easier: Lighter weight, or sit on your shins.","One-arm hammer press, kneeling"],[34,"3 sets \u00d7 10 reps","Reach long at the bottom and let your shoulder blades spread. Pull the rings to your ribs. Easier: Walk your feet back so you stand taller. No rings up yet? Do dumbbell rows.","Ring rows, full reach"],[-1,"2 sets \u00d7 12 reps","Straighten your arms completely at the bottom of every rep. Easier: Lighter weight.","Curls, full stretch"],[35,"2 sets \u00d7 10 reps","Light band, long stretch behind your head"],[54],[55],[56],[18],[6],[57],[21],[58],[42,"3 sets \u00d7 40 seconds","Hang loose from the bar. Let your spine and lats lengthen, and breathe. Easier: Keep your feet on the floor and take some of the weight.","Dead hang"],[-1,"3 sets \u00d7 6 reps","Start every rep from a full, long hang. Lower for 3 seconds. Easier: When you can\u2019t get another clean rep, finish the set with ring rows.","Pull-ups from a full hang"],[-1,"3 sets \u00d7 12 reps, each side","Let the weight pull your shoulder down and forward. Then row and turn your chest open. Easier: Lighter weight and a smaller turn.","Dumbbell row with a turn"],[-1,"3 sets \u00d7 12 reps","Sit on your shins like picture 3, ribs down, back tall. Press both dumbbells straight up and lower slowly. Easier: Put a cushion on your heels, or kneel tall.","Shoulder press, sitting on your shins"],[-1,"3 sets \u00d7 16 reps","Slow up, slower down. Stop at shoulder height. Easier: Lighter weight. Keep your shoulders away from your ears.","Lateral raises"],[43,"2 sets \u00d7 14 reps","Big overhead stretch, light band"],[59],[19,"3 sets \u00d7 40 seconds","Hips a little closer to the wall"],[20,"2 sets \u00d7 30 seconds, each side","No weight at first"],[21,"2 sets \u00d7 12 reps","Bodyweight first"],[22,"3 sets \u00d7 15 reps, each side","Stand on a step so the heel can drop below it. Pause 2 seconds at the bottom of every rep. Easier: No weight, both feet.","Calf raise, full stretch"],[23,"2 sets \u00d7 25 reps",""],[-1,"2 sets \u00d7 16 reps","Slow up, slower down. Stop at shoulder height. Easier: Lighter weight. Keep your shoulders away from your ears.","Lateral raises"],[60],[-1,"3 sets \u00d7 12 reps","Use push-up handles so your chest can sink below your hands. Pause 1 second at the bottom. The drawing shows rings; the shape is the same. Easier: Hands on a bench or box.","Push-ups on handles, deep"],[-1,"3 sets \u00d7 12 reps, each side","Kneel tall with your palm facing in. Press up and reach at the top without leaning. Easier: Lighter weight, or sit on your shins.","One-arm hammer press, kneeling"],[34,"3 sets \u00d7 12 reps","Reach long at the bottom and let your shoulder blades spread. Pull the rings to your ribs. Easier: Walk your feet back so you stand taller. No rings up yet? Do dumbbell rows.","Ring rows, full reach"],[-1,"2 sets \u00d7 14 reps","Straighten your arms completely at the bottom of every rep. Easier: Lighter weight.","Curls, full stretch"],[35,"2 sets \u00d7 12 reps","Light band, long stretch behind your head"],[61],[62],[42,"2 sets \u00d7 20 seconds","Hang loose from the bar. Let your spine and lats lengthen, and breathe. Easier: Keep your feet on the floor and take some of the weight.","Dead hang"],[-1,"2 sets \u00d7 4 reps","Start every rep from a full, long hang. Lower for 3 seconds. Easier: When you can\u2019t get another clean rep, finish the set with ring rows.","Pull-ups from a full hang"],[-1,"2 sets \u00d7 8 reps, each side","Let the weight pull your shoulder down and forward. Then row and turn your chest open. Easier: Lighter weight and a smaller turn.","Dumbbell row with a turn"],[-1,"2 sets \u00d7 8 reps","Sit on your shins like picture 3, ribs down, back tall. Press both dumbbells straight up and lower slowly. Easier: Put a cushion on your heels, or kneel tall.","Shoulder press, sitting on your shins"],[43,"2 sets \u00d7 10 reps","Big overhead stretch, light band"],[63],[22,"2 sets \u00d7 10 reps, each side","Stand on a step so the heel can drop below it. Pause 2 seconds at the bottom of every rep. Easier: No weight, both feet.","Calf raise, full stretch"],[64],[-1,"2 sets \u00d7 8 reps","Use push-up handles so your chest can sink below your hands. Pause 1 second at the bottom. The drawing shows rings; the shape is the same. Easier: Hands on a bench or box.","Push-ups on handles, deep"],[-1,"2 sets \u00d7 8 reps, each side","Kneel tall with your palm facing in. Press up and reach at the top without leaning. Easier: Lighter weight, or sit on your shins.","One-arm hammer press, kneeling"],[34,"2 sets \u00d7 8 reps","Reach long at the bottom and let your shoulder blades spread. Pull the rings to your ribs. Easier: Walk your feet back so you stand taller. No rings up yet? Do dumbbell rows.","Ring rows, full reach"],[65],[66],[24,"2 sets \u00d7 60 seconds, each side","Shin on a box or bench, long spine, lean from the hips"],[37,"2 sets \u00d7 60 seconds","No weights. Soles together, sink and stay. Sit on a cushion if your back rounds"],[42,"3 sets \u00d7 20 seconds","Hang loose from the bar. Let your spine and lats lengthen, and breathe. Easier: Keep your feet on the floor and take some of the weight.","Dead hang"],[-1,"3 sets \u00d7 4 reps","Start every rep from a full, long hang. Lower for 3 seconds. Easier: When you can\u2019t get another clean rep, finish the set with ring rows.","Pull-ups from a full hang"],[-1,"3 sets \u00d7 8 reps, each side","Let the weight pull your shoulder down and forward. Then row and turn your chest open. Easier: Lighter weight and a smaller turn.","Dumbbell row with a turn"],[-1,"3 sets \u00d7 8 reps","Sit on your shins like picture 3, ribs down, back tall. Press both dumbbells straight up and lower slowly. Easier: Put a cushion on your heels, or kneel tall.","Shoulder press, sitting on your shins"],[32,"2 sets \u00d7 60 seconds","Hands on a couch, sink your chest and rest there"],[67],[12,"2 sets \u00d7 60 seconds","Hands on a chair or the floor. Bend one knee at a time, then stay down"],[13,"2 sets \u00d7 60 seconds, each side","No weight. Back foot on the couch, stay tall, squeeze the back glute"],[40,"3 sets \u00d7 20 seconds","High and pain free. Hold a door frame if you need it"],[68],[69],[70],[71],[7,"2 sets \u00d7 60 seconds, each side","Ball of the foot on a block. Go in and out, then stay in it"],[40,"3 sets \u00d7 30 seconds","High and pain free. Hold a door frame if you need it"],[72],[73],[40,"3 sets \u00d7 40 seconds","High and pain free. Hold a door frame if you need it"],[74,"2 sets \u00d7 10 reps, each side","Start with no weight"],[-1,"3 sets \u00d7 10 reps, each side","Fold at the hip with a long spine until you feel the hamstring stretch, then stand. Easier: Keep one hand on a wall, or keep the back toes down.","Single leg hinge, slow"],[75],[76],[77],[78],[79],[40,"2 sets \u00d7 20 seconds","High and pain free. Hold a door frame if you need it"],[74,"2 sets \u00d7 6 reps, each side","Start with no weight"],[-1,"2 sets \u00d7 6 reps, each side","Fold at the hip with a long spine until you feel the hamstring stretch, then stand. Easier: Keep one hand on a wall, or keep the back toes down.","Single leg hinge, slow"],[24,"2 sets \u00d7 90 seconds, each side","Shin on a box or bench, long spine, lean from the hips"],[37,"2 sets \u00d7 90 seconds","No weights. Soles together, sink and stay. Sit on a cushion if your back rounds"],[32,"2 sets \u00d7 90 seconds","Hands on a couch, sink your chest and rest there"],[12,"2 sets \u00d7 90 seconds","Hands on a chair or the floor. Bend one knee at a time, then stay down"],[13,"2 sets \u00d7 90 seconds, each side","No weight. Back foot on the couch, stay tall, squeeze the back glute"],[-1,"3 sets \u00d7 6 reps","Hold one dumbbell at your chest, heels on a thin book. Take 3 seconds down to a depth that is pain free. Easier: Hold a door frame instead of a weight.","Goblet squat, slow"],[-1,"3 sets \u00d7 6 reps, each side","Fold at the hip with a long spine until you feel the hamstring stretch, then stand. Easier: Keep one hand on a wall, or keep the back toes down.","Single leg hinge, slow"],[-1,"3 sets \u00d7 8 reps","Hold one dumbbell at your chest, heels on a thin book. Take 3 seconds down to a depth that is pain free. Easier: Hold a door frame instead of a weight.","Goblet squat, slow"],[74,"2 sets \u00d7 8 reps, each side","Start with no weight"],[-1,"3 sets \u00d7 8 reps, each side","Fold at the hip with a long spine until you feel the hamstring stretch, then stand. Easier: Keep one hand on a wall, or keep the back toes down.","Single leg hinge, slow"],[-1,"3 sets \u00d7 10 reps","Hold one dumbbell at your chest, heels on a thin book. Take 3 seconds down to a depth that is pain free. Easier: Hold a door frame instead of a weight.","Goblet squat, slow"],[-1,"2 sets \u00d7 6 reps","Hold one dumbbell at your chest, heels on a thin book. Take 3 seconds down to a depth that is pain free. Easier: Hold a door frame instead of a weight.","Goblet squat, slow"],[80,"1 set \u00d7 8 reps, each side",""],[81,"1 set \u00d7 20 seconds, each side",""],[82,"1 set \u00d7 5 reps, each side",""],[13],[83],[84],[74],[85],[86],[87],[88],[89],[90],[91],[24,"2 sets \u00d7 2 minutes, each side","Shin on a box or bench, long spine, lean from the hips"],[37,"2 sets \u00d7 2 minutes","No weights. Soles together, sink and stay. Sit on a cushion if your back rounds"],[32,"2 sets \u00d7 2 minutes","Hands on a couch, sink your chest and rest there"],[92],[93],[22],[94],[95],[96],[97],[98],[99],[12,"2 sets \u00d7 2 minutes","Hands on a chair or the floor. Bend one knee at a time, then stay down"],[13,"2 sets \u00d7 2 minutes, each side","No weight. Back foot on the couch, stay tall, squeeze the back glute"],[16],[100],[101],[19],[102],[103],[104],[105],[106],[107],[108],[109],[37],[110],[111],[5],[112],[113],[114],[115],[116],[117],[118],[119],[120],[121],[122],[123],[124],[125],[126],[127],[128],[129],[130],[131],[132],[133],[134],[135],[136],[137],[138],[139],[140],[141],[142],[143],[144],[145],[146],[147],[148],[149],[150],[151],[152],[153],[154],[155],[156],[157],[158],[159],[160],[161],[162],[163],[164],[165],[166],[167],[168],[169],[42],[170],[171],[172],[173],[43],[174],[175],[176],[177],[178],[179],[180],[-1,"2 sets \u00d7 10 reps","Sit on your shins like picture 3, ribs down, back tall. Press both dumbbells straight up and lower slowly. Easier: Put a cushion on your heels, or kneel tall.","Shoulder press, sitting on your shins"],[181],[182],[183],[184],[-1,"2 sets \u00d7 10 reps, each side","Kneel tall with your palm facing in. Press up and reach at the top without leaning. Easier: Lighter weight, or sit on your shins.","One-arm hammer press, kneeling"],[-1,"2 sets \u00d7 12 reps","Sit on your shins like picture 3, ribs down, back tall. Press both dumbbells straight up and lower slowly. Easier: Put a cushion on your heels, or kneel tall.","Shoulder press, sitting on your shins"],[-1,"2 sets \u00d7 12 reps, each side","Kneel tall with your palm facing in. Press up and reach at the top without leaning. Easier: Lighter weight, or sit on your shins.","One-arm hammer press, kneeling"],[185],[186],[187],[188],[189],[35],[190],[191],[192],[34],[193],[194],[195],[196],[197],[198],[199],[200],[201],[202],[203],[204],[205],[206],[207],[208],[209],[210],[211],[212],[213],[214],[215],[216],[217],[218],[219],[220],[221],[222],[223],[224],[225],[2,"1 set \u00d7 10 reps, each side",""],[32,"1 set \u00d7 15 reps",""],[-1,"1 set \u00d7 3 minutes","Hug your knees and rock along your back. Then roll slowly onto each side and back, and let the floor press into the tight spots. Breathe slowly. Easier: Use a mat or carpet. If rocking bothers your lower back, only roll side to side.","Floor rolling"],[0,"1 set \u00d7 20 reps","Small and slow"],[14,"1 set \u00d7 10 reps",""],[17,"2 sets \u00d7 20 seconds, each side","The coach\u2019s pick for lower back relief"],[5,"1 set \u00d7 15 reps, each side",""],[24,"1 set \u00d7 60 seconds, each side",""],[226,"2 sets \u00d7 10 reps, each side","Gentle. Stop for tingling"],[12,"2 sets \u00d7 45 seconds",""],[7,"1 set \u00d7 60 seconds, each side",""],[45,"1 set \u00d7 60 seconds, each side",""],[-1,"2 sets \u00d7 5 reps, each way","Chin to chest, then roll your ear toward one shoulder and back. Keep your shoulders down. Easier: Smaller half circles. Never force your head back.","Slow neck half circles"],[52,"1 set \u00d7 8 reps","Slow circles with your shoulder blades"],[227,"1 set \u00d7 10 reps",""],[12,"1 set \u00d7 60 seconds",""],[13,"1 set \u00d7 60 seconds, each side","No weight"],[17,"2 sets \u00d7 20 seconds, each side",""],[228,"1 set \u00d7 10 reps, each side",""],[37,"1 set \u00d7 2 minutes","No weights"],[229,"1 set \u00d7 2 minutes",""]],
    "secs":[["Wake up your spine",8,"",[0,1,2,3]],["Open your feet and hips",6,"",[4,5,6,7]],["Ankles and knees, level 1",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[8,9,10,11]],["Core and whole body",15,"",[12]],["Long stretch",6,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[13,14]],["Wake up your spine",8,"",[0,15,16,17]],["Open your feet and hips",6,"",[18,19,20,21]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[22,23,24,25,26,27]],["Long stretch",4,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[28]],["Wake up your spine",8,"",[0,2,29]],["Open your feet and hips",6,"",[4,5,30,6]],["Spine, shoulders and hamstrings, level 1",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[31,32,33,34,35]],["Core and whole body",15,"",[36]],["Long stretch",6,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[14,37]],["Wake up your spine",8,"",[0,3,15,17]],["Open your feet and hips",6,"",[38,39,20]],["Push, row and arms",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[40,41,42,43,44,45]],["Long stretch",4,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[14]],["Wake up your spine",8,"",[0,15,2,46]],["Open your feet and hips",6,"",[4,38,7,30]],["Core and whole body",15,"",[47]],["Long stretch",8,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[48,13,14]],["Wake up your spine",8,"",[0,15,3,29]],["Open your feet and hips",6,"",[4,5,21]],["Hips, level 1",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[49,50,51,52,53]],["Core and whole body",15,"",[54]],["Long stretch",5,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[48,13]],["Wake up your spine",8,"",[0,46,29,17]],["Open your feet and hips",6,"",[38,39,30]],["Pull and press",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[55,56,57,58,59,60]],["Long stretch",3,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[37]],["Ankles and knees, level 1",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[61,62,63,64]],["Core and whole body",15,"",[65]],["Long stretch",6,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[13,66]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[22,67,68,69,70,71]],["Spine, shoulders and hamstrings, level 1",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[72,73,74,75,76]],["Core and whole body",15,"",[77]],["Push, row and arms",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[78,79,80,59,81,82]],["Core and whole body",15,"",[83]],["Open your feet and hips",6,"",[4,5]],["Hips, level 1",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[84,85,86,87,88,89]],["Core and whole body",15,"",[90]],["Long stretch",6,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay.",[28,48]],["Pull and press",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[91,92,93,94,95,96]],["Core and whole body",15,"",[97]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[98,99,100,101,102,103]],["Core and whole body",15,"",[104]],["Push, row and arms",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[105,106,107,95,108,109]],["Core and whole body",15,"",[110]],["Core and whole body",15,"",[111]],["Pull and press",30,"Easy week: fewer sets, same weight. Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[112,113,114,115,27,116]],["Core and whole body",15,"",[117]],["Legs through full range",30,"Easy week: fewer sets, same weight. Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[98,23,24,118,26,27]],["Core and whole body",15,"",[119]],["Push, row and arms",30,"Easy week: fewer sets, same weight. Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[120,121,122,27,44,45]],["Core and whole body",15,"",[123]],["Core and whole body",15,"",[124]],["Long stretch",8,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[125,126]],["Pull and press",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[127,128,129,130,43,116]],["Long stretch",3,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[131]],["Core and whole body",15,"",[132]],["Long stretch",8,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[133,134]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[135,23,24,25,26,27]],["Long stretch",5,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[125]],["Core and whole body",15,"",[136]],["Long stretch",8,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[134,131]],["Long stretch",5,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[134]],["Core and whole body",15,"",[137]],["Long stretch",11,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[126,133,134]],["Core and whole body",15,"",[138]],["Long stretch",6,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[126,133]],["Core and whole body",15,"",[139]],["Long stretch",8,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[133,140]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[141,67,68,69,70,71]],["Core and whole body",15,"",[142]],["Core and whole body",15,"",[143]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[144,145,146,101,102,103]],["Wake up your spine",8,"",[0,2,29,46]],["Open your feet and hips",6,"",[4,5,6]],["Core",15,"",[147,148,149,150,151]],["Legs through full range",30,"Easy week: fewer sets, same weight. Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[152,153,154,118,26,27]],["Long stretch",11,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[155,156]],["Long stretch",4,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[157]],["Long stretch",11,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[158,159]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[160,153,161,25,26,27]],["Long stretch",7,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[155]],["Long stretch",11,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[159,157]],["Long stretch",7,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[159]],["Long stretch",15,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[156,158,159]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[162,163,164,69,70,71]],["Legs through full range",30,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[165,145,146,101,102,103]],["Legs through full range",30,"Easy week: fewer sets, same weight. Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[166,153,154,118,26,27]],["Wake up your spine",8,"",[0,167,3,29]],["Open your feet and hips",6,"",[4,168,21,169]],["Hips, level 2",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[170,171,172,173,174,175]],["Spine, shoulders and hamstrings, level 2",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[176,177,178,179,180]],["Long stretch",14,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[181,182]],["Open your feet and hips",6,"",[38,39,169]],["Long stretch",5,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[183]],["Open your feet and hips",6,"",[4,168,6,7]],["Ankles and knees, level 2",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[184,185,186,187]],["Spine, shoulders and hamstrings, level 2",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[188,189,190,191,192]],["Long stretch",14,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[193,194]],["Wake up your spine",8,"",[0,167,16,17]],["Open your feet and hips",6,"",[20,21]],["Leg warm-up",5,"",[195,196,197]],["Standing legs, level 1",20,"Lower Skills. Never skip a level. Pain free depth only.",[198,199,200,201]],["Legs through full range",20,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[161,25,26,27]],["Long stretch",9,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[181]],["Open your feet and hips",6,"",[4,168,169]],["Ankles and knees, level 2",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[202,203,204,205]],["Hips, level 2",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[206,207,208,209,210]],["Long stretch",14,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[183,181]],["Wake up your spine",8,"",[0,3,167,17]],["Long stretch",9,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[194]],["Wake up your spine",8,"",[0,167,2,46]],["Open your feet and hips",6,"",[4,38,7,169]],["Core",15,"",[211,212,213,214,215]],["Long stretch",19,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[182,193,194]],["Legs through full range",20,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[164,69,70,71]],["Legs through full range",20,"Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[146,101,102,103]],["Legs through full range",20,"Easy week: fewer sets, same weight. Slow, deep reps with 2 left in the tank. Rest about 60 seconds. Reps climb for 3 weeks, then an easy week, then add a little weight.",[154,118,26,27]],["Hips, level 3",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[216,217,218,219,220,221]],["Spine, shoulders and hamstrings, level 3",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[222,223,224,225,226]],["Ankles and knees, level 3",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[227,228,229,230]],["Spine, shoulders and hamstrings, level 3",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[231,232,233,234,235]],["Standing legs, level 2",20,"Lower Skills. Never skip a level. Pain free depth only.",[236,237,238,239]],["Open your feet and hips",6,"",[4,168,169,6]],["Ankles and knees, level 3",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[240,241,242,243]],["Hips, level 3",15,"Loaded mobility: strength at the end of your range. A goal is what you build up to, so start light.",[244,245,246,247,248]],["Long stretch",14,"You are warm now. Ease in to a mild stretch, breathe slowly, and stay. If the time is too long, stay with last month\u2019s.",[194,183]],["Core",15,"",[249,250,251,252,253,254]],["Standing legs, level 2",20,"Lower Skills. Never skip a level. Pain free depth only.",[255,256,257,258]],["Ring warm-up",14,"",[259,260,261]],["Rings, phase 1, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[262,263,264,265,266,267,268,269]],["Shoulders, always in",7,"",[43,115]],["Standing legs, level 3",20,"Lower Skills. Never skip a level. Pain free depth only.",[270,271,272,273]],["Rings, phase 1, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[274,275,276,277,278,279,280,281]],["Shoulders, always in",7,"",[43,121]],["Rings, phase 1, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[262,263,264,265,266,267,268,269]],["Shoulders, always in",7,"",[59,282]],["Standing legs, level 3",20,"Lower Skills. Never skip a level. Pain free depth only.",[283,284,285,286]],["Rings, phase 1, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[274,275,276,277,278,279,280,281]],["Shoulders, always in",7,"",[59,287]],["Rings, phase 1, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[262,263,264,265,266,267,268,269]],["Shoulders, always in",7,"",[95,288]],["Rings, phase 1, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[274,275,276,277,278,279,280,281]],["Shoulders, always in",7,"",[95,289]],["Rings, phase 2, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[290,291,292,293,294,295,296]],["Shoulders, always in",7,"",[27,115]],["Rings, phase 2, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[297,298,299,300,301,302,303]],["Shoulders, always in",7,"",[27,121]],["Rings, phase 2, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[290,291,292,293,294,295,296]],["Rings, phase 2, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[297,298,299,300,301,302,303]],["Rings, phase 2, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[290,291,292,293,294,295,296]],["Rings, phase 2, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[297,298,299,300,301,302,303]],["Rings, phase 3, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[304,305,306,307,308,309,310]],["Rings, phase 3, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[311,312,313,314,315,316,317]],["Rings, phase 3, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[304,305,306,307,308,309,310]],["Rings, phase 3, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[311,312,313,314,315,316,317]],["Rings, phase 3, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[304,305,306,307,308,309,310]],["Rings, phase 3, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[311,312,313,314,315,316,317]],["Rings, phase 4, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[318,319,320,321,322,323,324]],["Rings, phase 4, week 1 of 3",30,"Use row W1 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[325,326,327,328,329,330,331,332]],["Rings, phase 4, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[318,319,320,321,322,323,324]],["Rings, phase 4, week 2 of 3",30,"Use row W2 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[325,326,327,328,329,330,331,332]],["Rings, phase 4, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[318,319,320,321,322,323,324]],["Rings, phase 4, week 3 of 3",30,"Use row W3 in the coach\u2019s table. Same letter means a pair: one set of each, rest 90 seconds, repeat.",[325,326,327,328,329,330,331,332]]],
    "days":[[1,0,[0,1,2,3,4]],[1,1,[5,6,7,8]],[1,0,[9,10,11,12,13]],[1,1,[14,15,16,17]],[1,2,[18,19,20,21]],[2,0,[22,23,24,25,26]],[2,1,[27,28,29,30]],[2,0,[0,1,31,32,33]],[2,1,[5,6,34,8]],[2,0,[9,10,35,36,13]],[2,1,[14,15,37,17]],[2,2,[18,19,38,21]],[3,0,[22,39,40,41,42]],[3,1,[27,28,43,30]],[3,0,[0,1,2,44,4]],[3,1,[5,6,45,8]],[3,0,[9,10,11,46,13]],[3,1,[14,15,47,17]],[3,2,[18,19,48,21]],[4,0,[22,23,24,49,26]],[4,1,[27,28,50,30]],[4,0,[0,1,31,51,33]],[4,1,[5,6,52,8]],[4,0,[9,10,35,53,13]],[4,1,[14,15,54,17]],[4,2,[18,19,55,21]],[5,0,[22,39,40,56,57]],[5,1,[27,28,58,59]],[5,0,[0,1,2,60,61]],[5,1,[5,6,62,63]],[5,0,[9,10,11,64,65]],[5,1,[14,15,16,66]],[5,2,[18,19,67,68]],[6,0,[22,23,24,69,70]],[6,1,[27,28,29,59]],[6,0,[0,1,31,71,72]],[6,1,[5,6,73,63]],[6,0,[9,10,35,74,65]],[6,1,[14,15,37,66]],[6,2,[18,19,75,68]],[7,0,[22,39,40,11,57]],[7,1,[27,28,43,59]],[7,0,[0,1,2,35,61]],[7,1,[5,6,76,63]],[7,0,[77,78,31,24,65]],[7,1,[14,15,47,66]],[7,2,[18,19,79,68]],[8,0,[22,39,40,11,57]],[8,1,[27,28,50,59]],[8,0,[0,1,2,35,61]],[8,1,[5,6,80,63]],[8,0,[77,78,31,24,65]],[8,1,[14,15,54,66]],[8,2,[18,19,79,68]],[9,0,[22,39,40,11,81]],[9,1,[27,28,58,82]],[9,0,[0,1,2,35,83]],[9,1,[5,6,84,85]],[9,0,[77,78,31,24,86]],[9,1,[14,15,16,87]],[9,2,[18,19,79,88]],[10,0,[22,39,40,11,81]],[10,1,[27,28,29,82]],[10,0,[0,1,2,35,83]],[10,1,[5,6,89,85]],[10,0,[77,78,31,24,86]],[10,1,[14,15,37,87]],[10,2,[18,19,79,88]],[11,0,[22,39,40,11,81]],[11,1,[27,28,43,82]],[11,0,[0,1,2,35,83]],[11,1,[5,6,90,85]],[11,0,[77,78,31,24,86]],[11,1,[14,15,47,87]],[11,2,[18,19,79,88]],[12,0,[22,39,40,11,81]],[12,1,[27,28,50,82]],[12,0,[0,1,2,35,83]],[12,1,[5,6,91,85]],[12,0,[77,78,31,24,86]],[12,1,[14,15,54,87]],[12,2,[18,19,79,88]],[13,0,[92,93,94,95,96]],[13,1,[27,97,58,98]],[13,0,[0,99,100,101,102]],[13,1,[103,104,105,106,107,108]],[13,0,[77,109,110,111,112]],[13,1,[113,15,16,114]],[13,2,[115,116,117,118]],[14,0,[92,93,94,95,96]],[14,1,[27,97,29,98]],[14,0,[0,99,100,101,102]],[14,1,[103,104,105,106,119,108]],[14,0,[77,109,110,111,112]],[14,1,[113,15,37,114]],[14,2,[115,116,117,118]],[15,0,[92,93,94,95,96]],[15,1,[27,97,43,98]],[15,0,[0,99,100,101,102]],[15,1,[103,104,105,106,120,108]],[15,0,[77,109,110,111,112]],[15,1,[113,15,47,114]],[15,2,[115,116,117,118]],[16,0,[92,93,94,95,96]],[16,1,[27,97,50,98]],[16,0,[0,99,100,101,102]],[16,1,[103,104,105,106,121,108]],[16,0,[77,109,110,111,112]],[16,1,[113,15,54,114]],[16,2,[115,116,117,118]],[17,0,[92,93,94,95,96]],[17,1,[27,97,58,98]],[17,0,[0,99,100,101,102]],[17,1,[103,104,105,106,107,108]],[17,0,[77,109,110,111,112]],[17,1,[113,15,16,114]],[17,2,[115,116,117,118]],[18,0,[92,93,94,95,96]],[18,1,[27,97,29,98]],[18,0,[0,99,100,101,102]],[18,1,[103,104,105,106,119,108]],[18,0,[77,109,110,111,112]],[18,1,[113,15,37,114]],[18,2,[115,116,117,118]],[19,0,[92,93,94,95,96]],[19,1,[27,97,43,98]],[19,0,[0,99,100,101,102]],[19,1,[103,104,105,106,120,108]],[19,0,[77,109,110,111,112]],[19,1,[113,15,47,114]],[19,2,[115,116,117,118]],[20,0,[92,93,94,95,96]],[20,1,[27,97,50,98]],[20,0,[0,99,100,101,102]],[20,1,[103,104,105,106,121,108]],[20,0,[77,109,110,111,112]],[20,1,[113,15,54,114]],[20,2,[115,116,117,118]],[21,0,[92,93,122,123,96]],[21,1,[27,97,58,98]],[21,0,[0,99,124,125,102]],[21,1,[103,104,105,126,107,108]],[21,0,[77,127,128,129,130]],[21,1,[113,15,16,114]],[21,2,[115,116,131,118]],[22,0,[92,93,122,123,96]],[22,1,[27,97,29,98]],[22,0,[0,99,124,125,102]],[22,1,[103,104,105,132,119,108]],[22,0,[77,127,128,129,130]],[22,1,[113,15,37,114]],[22,2,[115,116,131,118]],[23,0,[92,93,122,123,96]],[23,1,[27,97,43,98]],[23,0,[0,99,124,125,102]],[23,1,[103,104,105,126,120,108]],[23,0,[77,127,128,129,130]],[23,1,[113,15,47,114]],[23,2,[115,116,131,118]],[24,0,[92,93,122,123,96]],[24,1,[27,97,50,98]],[24,0,[0,99,124,125,102]],[24,1,[103,104,105,132,121,108]],[24,0,[77,127,128,129,130]],[24,1,[113,15,54,114]],[24,2,[115,116,131,118]],[25,0,[92,93,122,123,96]],[25,1,[27,97,58,98]],[25,0,[0,99,124,125,102]],[25,1,[103,104,105,126,107,108]],[25,0,[77,127,128,129,130]],[25,1,[113,15,16,114]],[25,2,[115,116,131,118]],[26,0,[92,93,122,123,96]],[26,1,[27,97,29,98]],[26,0,[0,99,124,125,102]],[26,1,[103,104,105,132,119,108]],[26,0,[77,127,128,129,130]],[26,1,[113,15,37,114]],[26,2,[115,116,131,118]],[27,0,[92,93,122,123,96]],[27,1,[27,97,43,98]],[27,0,[0,99,124,125,102]],[27,1,[103,104,105,126,120,108]],[27,0,[77,127,128,129,130]],[27,1,[113,15,47,114]],[27,2,[115,116,131,118]],[28,0,[92,93,122,123,96]],[28,1,[27,97,50,98]],[28,0,[0,99,124,125,102]],[28,1,[103,104,105,132,121,108]],[28,0,[77,127,128,129,130]],[28,1,[113,15,54,114]],[28,2,[115,116,131,118]],[29,0,[92,93,122,123,96]],[29,1,[27,97,133,134,135,98]],[29,0,[0,99,124,125,102]],[29,1,[103,104,105,136,107,108]],[29,0,[77,127,128,129,130]],[29,1,[113,15,133,137,138,114]],[29,2,[115,116,131,118]],[30,0,[92,93,122,123,96]],[30,1,[27,97,133,139,140,98]],[30,0,[0,99,124,125,102]],[30,1,[103,104,105,141,119,108]],[30,0,[77,127,128,129,130]],[30,1,[113,15,133,142,143,114]],[30,2,[115,116,131,118]],[31,0,[92,93,122,123,96]],[31,1,[27,97,133,144,145,98]],[31,0,[0,99,124,125,102]],[31,1,[103,104,105,136,120,108]],[31,0,[77,127,128,129,130]],[31,1,[113,15,133,146,147,114]],[31,2,[115,116,131,118]],[32,0,[92,93,122,123,96]],[32,1,[27,97,133,148,149,98]],[32,0,[0,99,124,125,102]],[32,1,[103,104,105,141,121,108]],[32,0,[77,127,128,129,130]],[32,1,[113,15,133,150,151,114]],[32,2,[115,116,131,118]],[33,0,[92,93,122,123,96]],[33,1,[27,97,133,152,135,98]],[33,0,[0,99,124,125,102]],[33,1,[103,104,105,136,107,108]],[33,0,[77,127,128,129,130]],[33,1,[113,15,133,153,138,114]],[33,2,[115,116,131,118]],[34,0,[92,93,122,123,96]],[34,1,[27,97,133,154,140,98]],[34,0,[0,99,124,125,102]],[34,1,[103,104,105,141,119,108]],[34,0,[77,127,128,129,130]],[34,1,[113,15,133,155,143,114]],[34,2,[115,116,131,118]],[35,0,[92,93,122,123,96]],[35,1,[27,97,133,156,145,98]],[35,0,[0,99,124,125,102]],[35,1,[103,104,105,136,120,108]],[35,0,[77,127,128,129,130]],[35,1,[113,15,133,157,147,114]],[35,2,[115,116,131,118]],[36,0,[92,93,122,123,96]],[36,1,[27,97,133,158,149,98]],[36,0,[0,99,124,125,102]],[36,1,[103,104,105,141,121,108]],[36,0,[77,127,128,129,130]],[36,1,[113,15,133,159,151,114]],[36,2,[115,116,131,118]],[37,0,[92,93,122,123,96]],[37,1,[27,97,133,160,135,98]],[37,0,[0,99,124,125,102]],[37,1,[103,104,105,136,107,108]],[37,0,[77,127,128,129,130]],[37,1,[113,15,133,161,138,114]],[37,2,[115,116,131,118]],[38,0,[92,93,122,123,96]],[38,1,[27,97,133,162,140,98]],[38,0,[0,99,124,125,102]],[38,1,[103,104,105,141,119,108]],[38,0,[77,127,128,129,130]],[38,1,[113,15,133,163,143,114]],[38,2,[115,116,131,118]],[39,0,[92,93,122,123,96]],[39,1,[27,97,133,164,145,98]],[39,0,[0,99,124,125,102]],[39,1,[103,104,105,136,120,108]],[39,0,[77,127,128,129,130]],[39,1,[113,15,133,165,147,114]],[39,2,[115,116,131,118]],[40,0,[92,93,122,123,96]],[40,1,[27,97,133,166,149,98]],[40,0,[0,99,124,125,102]],[40,1,[103,104,105,141,121,108]],[40,0,[77,127,128,129,130]],[40,1,[113,15,133,167,151,114]],[40,2,[115,116,131,118]]],
    "types":["Deep mobility day","Lift day","Easy day"],
    "extras":[["What feels tight?",[["Upper back and ribs","8 min",[2,46,333,334]],["Lower back","8 min",[335,336,337,338]],["Hips","9 min",[21,7,339,340]],["Hamstrings","7 min",[19,341,342]],["Ankles and calves","7 min",[4,343,344]],["Shoulders and neck","8 min",[345,29,346,347]],["Everything","10 min",[335,337,6,348,46]]]],["What are you doing today?",[["Desk day","7 min",[349,29,345,21]],["Long drive","7 min",[350,46,337,18]],["Going for a run","6 min",[19,18,39,351]],["Can\u2019t get to sleep yet","8 min",[335,352,353]]]]]
  };
  var MW_START = [2026, 11, 29];
  var DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  // One checkmark per workout, kept on this device.
  var mwDone = load('mwDone', {});
  try { localStorage.removeItem('mtv.mwChecks'); } catch (e) { /* ignore */ }

  function dayAdd(d, n) { return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n); }
  function dayDiff(a, b) {
    return Math.round((Date.UTC(a.getFullYear(), a.getMonth(), a.getDate()) - Date.UTC(b.getFullYear(), b.getMonth(), b.getDate())) / 864e5);
  }
  function dayKey(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }

  // Everything planned for one date, in order.
  function mwDay(d) {
    var day = MW.days[dayDiff(d, new Date(MW_START[0], MW_START[1], MW_START[2]))];
    if (!day) return null;
    return {
      week: day[0], type: MW.types[day[1]],
      parts: day[2].map(function (n) { var s = MW.secs[n]; return { part: s[0], min: s[1], note: s[2], items: s[3].map(mwItem) }; })
    };
  }
  // [lesson, sets and reps, how to do it, name]. No sets and reps here means the coach's own notes are shown.
  function mwItem(n) {
    var it = MW.items[n];
    return { mid: it[0] < 0 ? null : MW.ids[it[0]], dose: it[1] || '', tip: it[2] || '', name: it[3] || '' };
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

    function lessonsFor(parts, key) {
      var out = [];
      parts.forEach(function (p, pi) {
        var first = true;
        p.items.forEach(function (it, n) {
          var hit = it.mid ? byId[it.mid] : null;
          if (it.mid && !hit && !it.name) return;
          var l = hit ? hit.l : {};
          out.push({
            id: hit ? l.id : 'mw' + key + pi + '-' + n, mid: l.mid, title: it.name || l.title, video: l.video || null, thumb: l.thumb, ms: l.ms || 0,
            cid: hit ? hit.c.id : null, plan: true, part: p.part, head: first ? { n: pi + 1, min: p.min, note: p.note } : null, tip: it.tip, dose: it.dose
          });
          first = false;
        });
      });
      return out;
    }

    function section(d, group, id) {
      var day = mwDay(d);
      if (!day) return;
      var key = dayKey(d);
      var lessons = lessonsFor(day.parts, key);
      if (!lessons.length) return;
      var name = DAYS[d.getDay()] + ', ' + MONTHS[d.getMonth()] + ' ' + d.getDate();
      var min = 0;
      day.parts.forEach(function (p) { min += p.min; });
      sections.push({ id: 'mw:' + id, title: name, group: group, label: name, big: String(d.getDate()), prefix: DAYS[d.getDay()], kind: 'num', lessons: lessons, workout: key, week: day.week, type: day.type, min: min });
    }

    section(today, today === now ? 'Today' : 'Starts here', 'today');
    MW.extras.forEach(function (g, gi) {
      g[1].forEach(function (x, xi) {
        sections.push({ id: 'mw:x' + gi + '-' + xi, title: x[0], group: '', row: 'x' + gi + '-' + Math.floor(xi / 3), rowLabel: xi === 0 ? g[0] : '', label: x[0], kind: 'word', extra: true, sub: x[1],
          lessons: lessonsFor([{ part: 'Optional, after your workout', min: parseInt(x[1], 10), note: 'Keep it light. Stop while you feel better than when you started.', items: x[2].map(mwItem) }], 'x' + gi + xi) });
      });
    });
    var sun = dayAdd(today, -today.getDay());
    for (var i = 0; i < 14; i++) {
      var d = dayAdd(sun, i);
      var info = mwDay(d);
      if (info) section(d, 'Week ' + info.week, dayKey(d));
    }
    if (!sections.length || !sections[0].workout) return null;
    var first = null;
    sections[0].lessons.forEach(function (l) { if (!first && l.mid) first = byId[l.mid]; });
    if (!first) return null;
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
      if (l.dose || !l.mid) return false;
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
    if (s.workout || s.extra) { var ok = !!mwDone[s.workout]; return { done: ok ? 1 : 0, total: 1, complete: ok, started: ok, ms: 0 }; }
    var n = 0, ms = 0;
    s.lessons.forEach(function (l) { if (isDone(l)) n++; ms += l.ms; });
    return { done: n, total: s.lessons.length, complete: n === s.lessons.length, started: n > 0, ms: ms };
  }
  function courseStats(c) {
    if (c.mw) {
      var wk = c.sections.filter(function (s) { return s.id !== 'mw:today' && s.workout && s.week === c.sections[0].week; });
      return { done: wk.filter(function (s) { return mwDone[s.workout]; }).length, total: wk.length };
    }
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
      var n = P.ctx.i + 1;
      while (n < P.ctx.s.lessons.length && !P.ctx.s.lessons[n].video) n++;
      if (n < P.ctx.s.lessons.length) advance(n);
      else returnToList((P.lesson.plan ? 'v:' : 'd:') + P.ctx.i);
    },
    tolist: function () { returnToList(P.ctx ? 'v:' + P.ctx.i : null); },
    novideo: function () { toast('No video for this one. Sets and reps are on the right.'); },
    finish: function (el) {
      var k = el.getAttribute('data-k');
      if (mwDone[k]) delete mwDone[k]; else mwDone[k] = 1;
      save('mwDone', mwDone);
      var cur = current();
      cur.focus = 'finish';
      render();
      toast(mwDone[k] ? 'Workout done' : 'Workout not done');
    },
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
        toast(want ? 'Marked done on Skool' : 'Marked not done on Skool');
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
        '<div class="meta">' + cs.done + ' of ' + (c.mw ? plural(cs.total, 'workout', 'workouts') + ' this week' : plural(cs.total, 'lesson', 'lessons') + ' complete') + '</div></div>' +
        '</div></div>';

      var rows = [];
      c.sections.forEach(function (s) {
        var key = s.row || s.group || (s.kind === 'word' ? '' : '#');
        var last = rows[rows.length - 1];
        if (last && last.key === key) last.items.push(s);
        else rows.push({ key: key, label: s.rowLabel || s.group || '', items: [s] });
      });

      var grid = rows.map(function (r, ri) {
        var tiles = r.items.map(function (s) {
          var st = secStats(s);
          var wide = s.kind === 'word' || String(s.big).length > 2;
          var cls = 'tile' + (s.extra ? ' extra' : wide ? ' wide' : '') + (s.workout ? ' day' : '') + (s === ns && !st.complete ? ' next' : '');
          var head = s.kind === 'word'
            ? '<div class="nm">' + esc(s.label) + '</div>'
            : '<div class="dn" data-fit="34"><span class="dd">' + esc(s.kind === 'day' ? 'Day' : (s.prefix || '')) + '</span>' + esc(s.big) + '</div>';
          return '<div class="' + cls + '" data-f' + (s === c.sections[0] ? ' data-default' : '') + ' data-key="s:' + attr(s.id) + '" data-act="section" data-c="' + attr(c.id) + '" data-s="' + attr(s.id) + '">' +
            head +
            '<div class="dl">' + esc(s.workout ? s.type.replace(' mobility', '') + ', ' + s.min + ' min' : s.extra ? s.sub : plural(st.total, 'exercise', 'exercises') + ', ' + minutes(st.ms)) + '</div>' +
            (st.complete ? '<div class="badge">' + CHECK + '</div>' : '') +
            (st.started && !st.complete ? '<div class="mini"><i data-w="' + (st.done / st.total) + '"></i></div>' : '') +
            '</div>';
        }).join('');
        return '<div class="grp" data-group="g' + ri + '"><div class="grp-l' + (r.items[0].extra ? ' small' : '') + '">' + esc(r.label) + '</div>' + tiles + '</div>';
      }).join('');

      return topBar(false, true) + side + '<div class="p-main"><div class="vs" data-scroll="y"><div class="vs-inner">' + grid + '</div></div></div>';
    }
  };

  // 3. A day: header band, then a scrolling list of exercises (video + coach's notes)
  function hasDose(t) { return t.length < 120 && /\d+\s*(x|\u00d7)\s*\d+|\d+\s*(sets?|reps?|rounds?|secs?|seconds|mins?|minutes)\b/i.test(t); }
  function notesHtml(l) {
    // When Move Well sets its own sets and reps, those replace the coach's target, which comes later in the plan.
    if (l.dose) return (l.dose ? '<div class="line dose">' + esc(l.dose) + '</div>' : '') + (l.tip ? '<div class="line">' + esc(l.tip) + '</div>' : '');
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
        '<div class="prog"><div>' + (s.workout ? esc(s.type) + ', about ' + s.min + ' min' : s.extra ? 'About ' + esc(s.sub) : st.done + ' of ' + plural(st.total, 'exercise', 'exercises') + ' done, ' + 'about ' + minutes(st.ms)) + '</div>' +
          (c.mw ? '' : pill(st.done, st.total)) + '</div></div>';

      var rows = s.lessons.map(function (l, i) {
        var d = !l.plan && isDone(l);
        var ref = ' data-c="' + attr(c.id) + '" data-s="' + attr(s.id) + '" data-i="' + i + '"';
        var h = l.head;
        return (h ? '<div class="part"><div class="pt">' + (s.workout ? h.n + '. ' : '') + esc(l.part) + '<span>' + h.min + ' min</span></div>' + (h.note ? '<div class="pn">' + esc(h.note) + '</div>' : '') + '</div>' : '') +
          '<div class="ex2' + (d ? ' done' : '') + '">' +
          '<div class="vid' + (l.video ? '' : ' text') + '" data-f' + (i === 0 ? ' data-default' : '') + ' data-key="v:' + i + '"' + (l.video ? playAttrs(c, s, i) : ' data-act="novideo"') + '>' +
            (l.video ? '<div class="th" data-bg="' + attr(l.thumb) + '"></div><div class="play"></div>' : '<div class="tx">' + esc(l.dose) + '</div>') +
            (l.ms ? '<div class="len">' + clock(l.ms / 1000) + '</div>' : '') + '</div>' +
          '<div class="info">' +
            '<div class="k">' + 'Exercise ' + (i + 1) + ' of ' + s.lessons.length + '</div>' +
            '<div class="t">' + esc(l.title) + '</div>' +
            '<div class="notes" id="notes-' + i + '">' + notesHtml(l) + '</div>' +
            (l.plan ? '' : '<div class="btn done-btn' + (d ? ' on' : '') + '" data-f data-key="d:' + i + '" data-act="toggleDone"' + ref + '>' +
              (d ? CHECK + ' Done' : 'Mark done') + '</div>') +
          '</div></div>';
      }).join('');

      if (s.workout) {
        rows += '<div class="finish"><div class="btn done-btn' + (st.complete ? ' on' : '') + '" data-f data-key="finish" data-act="finish" data-k="' + attr(s.workout) + '">' +
          (st.complete ? CHECK + ' Workout done' : 'Finish workout') + '</div><div class="pn">Still tight? Press Back and pick an extra. They are optional.</div></div>';
      }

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
    $('pl-notes').textContent = l.dose ? l.dose + '   ' + l.tip : (notesFor(l) || []).filter(function (t) { return t.indexOf('[img]') !== 0; }).join('   ');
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
    if (P.lesson.plan) { returnToList(i + 1 < P.ctx.s.lessons.length ? 'v:' + (i + 1) : P.ctx.s.workout ? 'finish' : 'v:' + i); return; }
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
