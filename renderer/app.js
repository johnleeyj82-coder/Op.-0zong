(() => {
  'use strict';
  const { animate, stagger } = anime;
  const M = window.Motion;
  const api = window.sonata;              // present only inside the desktop app
  const IS_APP = !!api;
  if (!IS_APP) document.body.classList.add('web');
  const REDUCE = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const $ = (id) => document.getElementById(id);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const rand = (a, b) => a + Math.random() * (b - a);

  /* ================= settings ================= */
  const prefs = {
    get(k, d) { try { const v = localStorage.getItem('ts2:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('ts2:' + k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  };
  const state = {
    on: false,
    mode: ((m) => (m === 'flow' ? 'flow' : 'strike'))(prefs.get('mode', 'strike')),
    volume: prefs.get('volume', 70),
    pace: prefs.get('pace', 300),           // 타/분 at which the piece plays at its written tempo
    songId: prefs.get('songId', 'liz_et3'),
    pinned: prefs.get('pinned', true),
    mini: prefs.get('mini', false),
  };

  /* ================= audio =================
     Salamander Grand Piano, 3 velocity layers (p / mf / f), one shared set of
     buffers, voiced through three register bands placed across the stereo field
     (bass left, treble right — the pianist's seat), into a hall reverb. */
  const LAYERS = [5, 10, 15];
  const LAYER_EDGES = [0, 0.42, 0.7, 1.01];
  const BANDS = [{ max: 47, pan: -0.28 }, { max: 71, pan: 0 }, { max: 128, pan: 0.28 }];
  const LOOKAHEAD = 0.06;                   // seconds; gives the audio thread a steady schedule
  let voices = null;                         // voices[band][layer] = Tone.Sampler
  let synthFallback = null;
  let audioPromise = null;
  let audioReady = false;

  function sampleNames() {
    const out = [];
    for (let o = 0; o <= 7; o++) for (const n of ['C', 'D#', 'F#', 'A']) {
      if (o === 0 && n !== 'A') continue;
      out.push(n + o);
    }
    out.push('C8');
    return out;
  }

  function initAudio() {
    if (audioPromise) return audioPromise;
    audioPromise = (async () => {
      await Tone.start();
      Tone.getContext().lookAhead = 0;     // a key press should sound now, not 100 ms later
      setVolume(state.volume);
      setHint('loading');
      const limiter = new Tone.Limiter(-1).toDestination();
      const reverb = new Tone.Reverb({ decay: 3.2, preDelay: 0.025, wet: 0.26 }).connect(limiter);
      const tone = new Tone.EQ3({ low: 1.5, mid: 0, high: -1.5, lowFrequency: 220, highFrequency: 3800 }).connect(reverb);
      const bus = new Tone.Gain(3).connect(tone);
      try {
        if (window.TS_NO_SAMPLES) throw new Error('no samples');
        const names = sampleNames();
        const urls = {};
        for (const L of LAYERS) for (const n of names) urls[`${n}_${L}`] = `samples/${n.replace('#', 's')}_v${L}.ogg`;
        const buffers = await new Promise((res, rej) => {
          const b = new Tone.ToneAudioBuffers({ urls, onload: () => res(b), onerror: rej });
          setTimeout(() => rej(new Error('timeout')), 20000);
        });
        voices = BANDS.map((band) => {
          const pan = new Tone.Panner(band.pan).connect(bus);
          return LAYERS.map((L) => {
            const map = {};
            for (const n of names) map[n] = buffers.get(`${n}_${L}`);
            return new Tone.Sampler({ urls: map, release: 0.7, curve: 'exponential' }).connect(pan);
          });
        });
      } catch {
        voices = null;
        synthFallback = new Tone.PolySynth(Tone.FMSynth, {
          harmonicity: 3.01, modulationIndex: 6,
          envelope: { attack: 0.002, decay: 1.4, sustain: 0, release: 1.4 },
          modulationEnvelope: { attack: 0.002, decay: 0.35, sustain: 0, release: 0.4 },
        }).connect(bus);
        synthFallback.maxPolyphony = 128;
        synthFallback.volume.value = -10;
        if (!window.TS_NO_SAMPLES) toast('피아노 샘플을 못 불러와 오르골 음색으로 연주해요');
      }
      audioReady = true;
      setHint(state.on ? 'ready' : 'off');
    })();
    return audioPromise;
  }

  function setVolume(v) {
    state.volume = v;
    Tone.Destination.volume.value = v <= 0 ? -Infinity : 20 * Math.log10(v / 100);
    $('volume').style.setProperty('--fill', v + '%');
  }

  function sound(n, at, dur) {
    const note = Tone.Frequency(n.m, 'midi').toNote();
    if (voices) {
      const band = BANDS.findIndex((b) => n.m <= b.max);
      let li = 0;
      while (n.v >= LAYER_EDGES[li + 1]) li++;
      const lo = LAYER_EDGES[li], hi = Math.min(1, LAYER_EDGES[li + 1]);
      const gain = 0.62 + 0.38 * clamp((n.v - lo) / (hi - lo), 0, 1);
      try { voices[band][li].triggerAttackRelease(note, dur, at, gain); } catch { /* ignore */ }
    } else if (synthFallback) {
      try { synthFallback.triggerAttackRelease(note, dur, at, n.v); } catch { /* ignore */ }
    }
  }

  /* ================= songs ================= */
  const library = { builtin: [], user: [] };   // entries: {id, title, sub, search, load()}
  let song = null;

  // Turn a MIDI file into notes whose lengths include the sustain pedal, the way
  // the strings actually ring on a real piano.
  function parseMidi(data) {
    const midi = new Midi(data);
    const raw = [];
    const pedal = [];
    for (const tr of midi.tracks) {
      if (tr.instrument && tr.instrument.percussion) continue;
      for (const n of tr.notes) raw.push({ t: n.time, d: Math.max(0.04, n.duration), m: n.midi, v: clamp(n.velocity, 0.05, 1) });
      for (const c of (tr.controlChanges[64] || [])) pedal.push({ t: c.time, down: c.value >= 0.5 });
    }
    return withPedal(raw, pedal);
  }

  // built-in performances on the web preview ship as JSON: {notes: [[time, dur, midi, vel]], pedal: [[time, down]]}
  function parseJson(j) {
    const raw = j.notes.map(([t, d, m, v]) => ({ t, d: Math.max(0.04, d), m, v: clamp(v, 0.05, 1) }));
    const pedal = j.pedal.map(([t, down]) => ({ t, down: !!down }));
    return withPedal(raw, pedal);
  }

  function withPedal(raw, pedal) {
    if (!raw.length) throw new Error('no notes');
    pedal.sort((a, b) => a.t - b.t);
    const spans = [];
    let downAt = null;
    for (const p of pedal) {
      if (p.down && downAt === null) downAt = p.t;
      else if (!p.down && downAt !== null) { spans.push([downAt, p.t]); downAt = null; }
    }
    if (downAt !== null) spans.push([downAt, Infinity]);

    raw.sort((a, b) => a.t - b.t || a.m - b.m);
    const t0 = raw[0].t;
    const nextSame = {};
    for (let i = raw.length - 1; i >= 0; i--) {
      const n = raw[i];
      let end = n.t + n.d;
      const s = spans.find(([a, b]) => a <= end && end < b);
      if (s) end = Math.min(s[1], end + 8);
      const nx = nextSame[n.m];
      if (nx !== undefined) end = Math.min(end, nx + 0.03);    // re-striking a key damps its old sound
      nextSame[n.m] = n.t;
      n.d = Math.max(0.05, end - n.t);
      n.t -= t0;
    }
    return raw;
  }

  function finalize(base, notes) {
    notes = notes.filter((n) => n.m >= 21 && n.m <= 108);
    const groups = [];
    for (let i = 0; i < notes.length; i++) {
      const g = groups[groups.length - 1];
      if (g && notes[i].t - g.t < 0.045) g.end = i + 1;
      else groups.push({ t: notes[i].t, start: i, end: i + 1 });
    }
    const last = notes[notes.length - 1];
    let lo = 127, hi = 0;
    for (const n of notes) { if (n.m < lo) lo = n.m; if (n.m > hi) hi = n.m; }
    return { ...base, notes, groups, lo, hi, end: last.t + Math.min(last.d, 2) + 0.3 };
  }

  for (const def of window.BUILTIN_SONGS) {
    library.builtin.push({
      id: def.id, title: def.title, famous: !!def.famous,
      sub: def.famous ? `${def.composer} · ${def.ko}` : `${def.composer}${def.year ? ' · ' + def.year : ''}`,
      search: [def.title, def.ko, def.kc, def.composer, def.year, def.id].join(' ').toLowerCase(),
      async load() {
        const res = await fetch(`library/${def.id}.${window.TS_WEB ? 'json' : 'mid'}`);
        if (!res.ok) throw new Error('missing');
        return finalize(this, window.TS_WEB ? parseJson(await res.json()) : parseMidi(await res.arrayBuffer()));
      },
    });
  }

  function userEntry(f) {
    const name = f.name.replace(/\.(mid|midi)$/i, '');
    return {
      id: 'file:' + f.id, fileId: f.id, title: name, sub: '내 MIDI 파일', user: true,
      search: name.toLowerCase() + ' 내 파일 midi',
      async load() { return finalize(this, parseMidi(f.data)); },
    };
  }

  /* storage for user MIDI files: desktop app → app folder, web → IndexedDB */
  const files = IS_APP ? {
    list: () => api.listSongs(),
    add: (arr) => api.addSongs(arr),
    remove: (id) => api.removeSong(id),
  } : (() => {
    let dbp = null;
    const db = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('typing-sonata', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('songs', { keyPath: 'id' });
      r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error);
    }));
    const tx = async (mode, fn) => {
      const d = await db();
      return new Promise((res, rej) => {
        const t = d.transaction('songs', mode); const s = t.objectStore('songs');
        const out = fn(s); t.oncomplete = () => res(out && out.result); t.onerror = () => rej(t.error);
      });
    };
    const mem = [];
    return {
      async list() { try { return await tx('readonly', (s) => s.getAll()); } catch { return mem.slice(); } },
      async add(arr) {
        for (const f of arr) {
          const rec = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), name: f.name, data: new Uint8Array(f.data) };
          try { await tx('readwrite', (s) => s.put(rec)); } catch { mem.push(rec); }
        }
        return this.list();
      },
      async remove(id) {
        try { await tx('readwrite', (s) => s.delete(id)); } catch { /* ignore */ }
        const i = mem.findIndex((m) => m.id === id); if (i >= 0) mem.splice(i, 1);
        return this.list();
      },
    };
  })();

  async function refreshUser(list) {
    const arr = list || await files.list();
    library.user = (arr || []).map(userEntry);
  }

  const allEntries = () => [...library.builtin, ...library.user];
  const findEntry = (id) => allEntries().find((e) => e.id === id);

  let loadToken = 0;
  async function selectSong(id, { quiet } = {}) {
    const entry = findEntry(id) || library.builtin[0];
    const token = ++loadToken;
    let next;
    try { next = await entry.load(); } catch {
      toast(`"${entry.title}"을(를) 읽지 못했어요`);
      if (entry !== library.builtin[0]) return selectSong(library.builtin[0].id, { quiet: true });
      return;
    }
    if (token !== loadToken) return;
    song = next;
    buildAnchors();
    state.songId = entry.id; prefs.set('songId', entry.id);
    resetPlayhead();
    $('songTitle').textContent = entry.title;
    $('songSub').textContent = entry.sub;
    $('pieceBtn').title = `${entry.title} — 곡 바꾸기`;
    if (IS_APP && api.reportState) api.reportState({ on: state.on, title: entry.title });
    buildKeyboard();
    if (!quiet && !REDUCE) {
      animate(['#songTitle', '#songSub'], { opacity: [0, 1], y: [8, 0], delay: stagger(70), duration: 520, ease: 'outCubic' });
    }
  }

  /* ================= engine =================
     Strike (타건): every key press lands on the next accented moment of the
     piece — a melody note, a chord, a downbeat — and sounds at that instant.
     The quieter notes in between (arpeggios, accompaniment) are filled in over
     the time your next key press is expected, so the music moves with your
     hands. If you stop, it waits at the next accent, the pedal still ringing.

     Flow (흐름): typing sets a playback speed (your 타/분 ÷ 기준 타속) and the
     music runs continuously at that speed, easing to a stop when you pause. */
  let pos = 0, idx = 0, ai = 0;
  let seg = null;           // strike: the notes between the last accent and the next
  let speed = 0;            // flow: music-seconds per real second; 0 = resting
  let interval = null;      // smoothed time between keystrokes (ms)
  let lastKey = 0;
  let firstOfBurst = 0;
  const log = [];
  const recent = [];        // recent keystroke intervals, for 내 속도로 맞추기

  function resetPlayhead() { pos = 0; idx = 0; ai = 0; seg = null; }

  const targetSpeed = () => {
    const kpm = interval ? 60000 / interval : state.pace;
    return clamp(kpm / state.pace, 0.35, 2.2);
  };

  // Pick the accents: about one per keystroke at the 기준 타속, choosing within
  // each window the most salient onset (loud, high, or a full chord).
  function buildAnchors() {
    if (!song) return;
    const G = song.groups, N = song.notes;
    const p = 60 / state.pace;
    const sal = G.map((g) => {
      let v = 0, top = 0;
      for (let i = g.start; i < g.end; i++) { v = Math.max(v, N[i].v); top = Math.max(top, N[i].m); }
      return v + top * 0.003 + (g.end - g.start > 2 ? 0.06 : 0);
    });
    const A = [0];
    let i = 0;
    for (;;) {
      const t0 = G[i].t;
      let best = -1, bs = -1;
      for (let j = i + 1; j < G.length; j++) {
        const dt = G[j].t - t0;
        if (dt < 0.45 * p) continue;
        if (dt > 1.7 * p) break;
        if (sal[j] > bs + 0.04) { bs = sal[j]; best = j; }
      }
      if (best < 0) {
        let j = i + 1;
        while (j < G.length && G[j].t - t0 < 0.45 * p) j++;
        best = j < G.length ? j : -1;
      }
      if (best < 0) break;
      A.push(best); i = best;
    }
    song.anchors = A;
  }

  function onKey() {
    if (!state.on || !song) return;
    const now = performance.now();
    if (lastKey && now - lastKey < 1500) {
      const iv = clamp(now - lastKey, 35, 1500);
      interval = interval ? interval * 0.6 + iv * 0.4 : iv;
      if (iv < 1000) { recent.push(iv); if (recent.length > 60) recent.shift(); }
    } else {
      interval = null; firstOfBurst = now;
    }
    lastKey = now;
    log.push(now);
    if (hintState !== 'none') setHint('none');
    if (!audioReady) { initAudio(); return; }
    if (state.mode === 'flow') {
      if (speed < 0.05) speed = clamp(targetSpeed(), 0.6, 1.2);   // start right away, no slow fade-in
    } else {
      strike();
    }
  }

  function play(n, at, scale, accent) {
    const dur = clamp(n.d * clamp(scale, 0.55, 1.8), 0.1, 9);
    sound(accent ? { ...n, v: Math.min(1, n.v * 1.1 + 0.04) } : n, at, dur);
    const delay = Math.max(0, (at - Tone.now()) * 1000);
    if (delay < 8) press(n.m, dur, accent); else setTimeout(() => press(n.m, dur, false), delay);
  }

  function strike() {
    const G = song.groups, N = song.notes, A = song.anchors;
    if (ai >= A.length) return nextSong();
    const g = G[A[ai]];
    const nextT = ai + 1 < A.length ? G[A[ai + 1]].t : song.end;
    const S = Math.max(0.04, nextT - g.t);                                     // music time to the next accent
    const D = clamp((interval || 60000 / state.pace) / 1000, 0.08, 0.75);     // real time to your next key
    const scale = D / S;
    const at = Tone.now() + 0.003;
    let topNote = null;
    for (let i = g.start; i < g.end; i++) if (!topNote || N[i].m > topNote.m) topNote = N[i];
    for (let i = g.start; i < g.end; i++) play(N[i], at + Math.min(0.03, N[i].t - g.t), scale, N[i] === topNote);
    seg = { start: at, t0: g.t, scale, fi: g.end, stop: ai + 1 < A.length ? G[A[ai + 1]].start : N.length };
    pos = g.t; idx = g.end; ai++;
    flashStrike();
  }

  if (window.TS_DEBUG) window.TS_DEBUG.engine = () => ({ ai, anchors: song && song.anchors.length, pos });

  function syncFromPos() {
    if (!song) return;
    const G = song.groups, A = song.anchors;
    ai = A.findIndex((k) => G[k].t >= pos - 1e-6);
    if (ai < 0) ai = A.length;
    idx = song.notes.findIndex((n) => n.t >= pos - 1e-6);
    if (idx < 0) idx = song.notes.length;
    seg = null;
  }

  let advancing = false;
  async function nextSong() {
    if (advancing) return;
    advancing = true;
    const list = allEntries();
    const i = list.findIndex((e) => e.id === state.songId);
    const nx = list[(i + 1) % list.length];
    await selectSong(nx.id);
    toast(`다음 곡: ${nx.title}`);
    advancing = false;
  }

  let lastTick = performance.now();
  let meterShown = 0, meterTick = 0;
  function tick() {
    const now = performance.now();
    const dt = Math.min(0.1, (now - lastTick) / 1000);
    lastTick = now;

    if (state.on && song && audioReady && state.mode === 'strike' && seg) {
      const horizon = Tone.now() + LOOKAHEAD;
      const N = song.notes;
      while (seg.fi < seg.stop) {
        const n = N[seg.fi];
        const at = seg.start + (n.t - seg.t0) * seg.scale;
        if (at > horizon) break;
        play(n, Math.max(at, Tone.now()), seg.scale, false);
        pos = n.t; seg.fi++;
      }
      if (seg.fi >= seg.stop) seg = null;
    }

    if (state.on && song && audioReady && state.mode === 'flow' && speed > 0) {
      const since = now - lastKey;
      const hold = clamp(2.4 * (interval || 380), 360, 1300);
      if (since < hold) speed += (targetSpeed() - speed) * Math.min(1, dt * 3.5);
      else { speed *= Math.exp(-dt * 3.2); if (speed < 0.06) speed = 0; }   // ritardando
      if (speed > 0) {
        const from = pos;
        const to = pos + dt * speed;
        const base = Tone.now() + LOOKAHEAD;
        const notes = song.notes;
        while (idx < notes.length && notes[idx].t < to) {
          const n = notes[idx++];
          play(n, base + Math.max(0, n.t - from) / speed, speed);
        }
        pos = to;
        if (pos >= song.end) nextSong();
      }
    }

    meterTick += dt;
    if (meterTick > 0.12) {
      meterTick = 0;
      while (log.length && now - log[0] > 2500) log.shift();
      const span = Math.max(0.6, Math.min(2.5, (now - Math.max(firstOfBurst, now - 2500)) / 1000));
      const target = now - lastKey > 1500 ? 0 : (log.length / span) * 60;
      meterShown += (target - meterShown) * 0.35;
      if (meterShown < 1 && target === 0) meterShown = 0;
      const k = Math.round(meterShown);
      $('kpm').textContent = k;
      const live = $('gaugeLive');
      live.classList.toggle('on', k > 0);
      if (k > 0) live.style.left = gaugePct(k) + '%';
      live.classList.toggle('match', k > 0 && Math.abs(k - state.pace) <= state.pace * 0.1);
      if (tipOpen) renderTip();
      $('miniKpm').innerHTML = k ? `${k}<small>타/분</small>` : '';
      if (song) $('progress').style.width = (100 * clamp(pos / song.end, 0, 1)).toFixed(2) + '%';
    }
  }
  setInterval(tick, 15);   // interval (not rAF) so it keeps running while the window is hidden

  /* ================= keyboard ================= */
  let keyEls = {};
  const isBlack = (m) => [1, 3, 6, 8, 10].includes(m % 12);

  function buildKeyboard() {
    const box = $('keyboard');
    let lo = song ? song.lo : 60, hi = song ? song.hi : 71;
    lo -= lo % 12; hi += 11 - (hi % 12);
    let flip = false;
    while (hi - lo + 1 < 36) { if ((flip = !flip) && lo >= 24) lo -= 12; else hi += 12; }
    lo = Math.max(21, lo); hi = Math.min(108, hi);

    const whites = [];
    for (let m = lo; m <= hi; m++) if (!isBlack(m)) whites.push(m);
    const W = 100 / whites.length;
    const keys = document.createElement('div');
    keys.className = 'keys';
    keyEls = {};
    whites.forEach((m) => {
      const el = document.createElement('div');
      el.className = 'key-w';
      if (m % 12 === 0 && whites.length <= 36) {
        const lab = document.createElement('span');
        lab.className = 'c-label'; lab.textContent = 'C' + (m / 12 - 1);
        el.appendChild(lab);
      }
      keys.appendChild(el); keyEls[m] = el;
    });
    for (let m = lo; m <= hi; m++) {
      if (!isBlack(m)) continue;
      const wi = whites.indexOf(m - 1);
      if (wi < 0) continue;
      const el = document.createElement('div');
      el.className = 'key-b';
      el.style.width = (W * 0.62) + '%';
      el.style.left = `calc(${(wi + 1) * W}% - ${W * 0.31}%)`;
      keys.appendChild(el); keyEls[m] = el;
    }
    box.replaceChildren(keys);
    if (!REDUCE && !document.hidden) {
      animate(keys.querySelectorAll('.key-w, .key-b'), {
        opacity: [0, 1], y: [-10, 0], delay: stagger(6, { from: 'center' }), duration: 480, ease: 'outQuart',
      });
    }
  }

  // a gilt ring that bursts from the key on each strike
  function ripple(el) {
    const box = $('keyboard');
    const br = box.getBoundingClientRect();
    const kr = el.getBoundingClientRect();
    const r = document.createElement('div');
    r.className = 'key-ripple';
    r.style.left = (kr.left + kr.width / 2 - br.left) + 'px';
    box.appendChild(r);
    animate(r, { scale: [0.35, 1.25], opacity: [1, 0], duration: 420, ease: 'outQuad', onComplete: () => r.remove() });
  }

  /* pressed keys + notes that float up over the staff */
  const GLYPHS = [
    '<svg viewBox="0 0 14 18"><path d="M9 1h1.2v11.3a3 2.4 0 1 1-1.2-1.9z"/></svg>',
    '<svg viewBox="0 0 14 18"><path d="M5 1h1.2v1.3c2.6 1 5.6 2.7 4.6 7.2.9-3.2-1.6-4.4-4.6-5.1v8a3 2.4 0 1 1-1.2-1.9z"/></svg>',
  ];
  let lastFly = 0;

  function press(m, dur, accent) {
    const el = keyEls[m];
    if (!el || document.hidden) return;
    el.classList.add('down');
    el.classList.toggle('accent', !!accent);
    clearTimeout(el._up);
    el._up = setTimeout(() => el.classList.remove('down', 'accent'), clamp(dur * 1000, 120, 700));
    if (REDUCE) return;
    if (accent) {
      animate(el, { scaleY: [0.93, 1], duration: 240, ease: 'outQuad' });
      if (!state.mini) ripple(el);
    }
    if (state.mini) return;
    const now = performance.now();
    if (!accent && now - lastFly < 90) return;
    lastFly = now;
    const flight = $('flight');
    const fr = flight.getBoundingClientRect();
    const kr = el.getBoundingClientRect();
    const fly = document.createElement('div');
    fly.className = 'note-fly' + (accent ? ' accent' : '');
    fly.innerHTML = GLYPHS[Math.random() < 0.6 ? 0 : 1];
    fly.style.left = (kr.left + kr.width / 2 - fr.left) + 'px';
    flight.appendChild(fly);
    animate(fly, {
      y: [0, -fr.height * 0.92],
      x: [0, rand(-16, 16)],
      rotate: [rand(-8, 8), rand(-28, 28)],
      scale: [0.55, rand(0.9, 1.15)],
      opacity: { from: 1, to: 0, ease: 'inCubic' },
      duration: rand(1300, 1900),
      ease: 'outCubic',
      onComplete: () => fly.remove(),
    });
  }

  // a soft gilt pulse across the staff on every strike, so each key press visibly lands
  function flashStrike() {
    if (REDUCE || document.hidden || state.mini) return;
    animate('#strikeGlow', { opacity: [0.55, 0], scale: [0.96, 1.04], duration: 380, ease: 'outQuad' });
  }

  /* ================= UI ================= */
  let hintState = 'off';
  function setHint(s) {
    hintState = s;
    $('hint').textContent = {
      off: '켜면 연주가 준비돼요',
      loading: '피아노 소리를 불러오는 중…',
      ready: IS_APP ? '어느 창에서든 타자를 치면 연주돼요' : '이 페이지에서 아무 글자나 쳐 보세요',
      none: '',
    }[s];
  }

  function setOn(on) {
    state.on = on; prefs.set('on', on);
    const p = $('power');
    p.setAttribute('aria-checked', String(on));
    $('powerLabel').textContent = on ? '켜짐' : '꺼짐';
    const knob = p.querySelector('.power-knob');
    if (M && !REDUCE && !document.hidden) M.animate(knob, { x: on ? 24 : 0 }, { type: M.spring, stiffness: 520, damping: 26 });
    else knob.style.transform = `translateX(${on ? 24 : 0}px)`;
    if (on && !REDUCE && !document.hidden) animate(p.querySelector('.power-track'), { scale: [1, 1.08, 1], duration: 420, ease: 'outQuad' });
    if (on) { initAudio(); setHint(audioReady ? 'ready' : 'loading'); }
    else { speed = 0; setHint('off'); }
    if (IS_APP && api.reportState) api.reportState({ on, title: $('songTitle').textContent });
  }

  $('power').addEventListener('click', () => setOn(!state.on));

  // play mode
  const segBtns = document.querySelectorAll('.seg button');
  function movePill(instant) {
    const b = [...segBtns].find((x) => x.dataset.mode === state.mode);
    const pill = $('segPill');
    if (!b || !b.offsetWidth) return;
    const to = { x: b.offsetLeft - 3, width: b.offsetWidth };
    if (instant || REDUCE || !M) { pill.style.width = to.width + 'px'; pill.style.transform = `translateX(${to.x}px)`; return; }
    M.animate(pill, { x: to.x, width: to.width }, { type: M.spring, stiffness: 420, damping: 32 });
  }
  function setMode(mode, instant) {
    state.mode = mode; prefs.set('mode', mode);
    segBtns.forEach((b) => b.setAttribute('aria-checked', String(b.dataset.mode === mode)));
    movePill(instant);
    speed = 0;
    syncFromPos();
  }
  segBtns.forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));

  // volume
  $('volume').value = state.volume;
  $('volume').style.setProperty('--fill', state.volume + '%');
  $('volume').addEventListener('input', (e) => { setVolume(+e.target.value); prefs.set('volume', state.volume); });

  // your usual typing speed (기준 타속): at this speed the piece plays at its written tempo
  const GAUGE_MIN = 100, GAUGE_MAX = 800;
  const gaugePct = (k) => (100 * (clamp(k, GAUGE_MIN, GAUGE_MAX) - GAUGE_MIN)) / (GAUGE_MAX - GAUGE_MIN);
  function showPace() {
    $('pace').value = String(state.pace);
    $('pace').style.setProperty('--fill', gaugePct(state.pace) + '%');
    $('paceNum').textContent = state.pace;
  }
  function setPace(k, { announce } = {}) {
    state.pace = clamp(Math.round(k / 10) * 10, GAUGE_MIN, GAUGE_MAX);
    prefs.set('pace', state.pace);
    showPace();
    buildAnchors(); syncFromPos();
    if (announce) toast(`내 타속을 ${state.pace}타/분으로 맞췄어요`);
  }
  showPace();
  $('pace').addEventListener('input', (e) => { state.pace = +e.target.value; showPace(); });
  $('pace').addEventListener('change', (e) => setPace(+e.target.value));
  // what 내 속도로 맞추기 will do, computed live: median of recent key intervals → 타/분
  function suggestion() {
    if (recent.length < 12) return null;
    const sorted = [...recent].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const raw = 60000 / median;
    return { n: recent.length, median: Math.round(median), raw: Math.round(raw), kpm: clamp(Math.round(raw / 10) * 10, GAUGE_MIN, GAUGE_MAX) };
  }
  let tipOpen = false;
  function renderTip() {
    const sug = suggestion();
    $('tipCalc').innerHTML = sug
      ? `<span class="muted">최근 ${sug.n}번 친 간격의 중간값 ${sug.median}ms</span><br>` +
        `<span class="eq">60,000 ÷ ${sug.median} ≈ ${sug.raw}타/분</span><br>` +
        `<span class="muted">10 단위로 반올림해서</span> 내 타속 <b>${state.pace} → ${sug.kpm}</b>`
      : `<span class="muted">아직 ${recent.length}번 쳤어요.</span> 평소처럼 <b>12번 이상</b> 친 다음 누르면 계산돼요.`;
  }
  function showTip(show) {
    if (show === tipOpen) return;
    tipOpen = show;
    const t = $('matchTip');
    if (show) { renderTip(); t.classList.add('show'); }
    if (REDUCE) { t.style.opacity = show ? 1 : 0; if (!show) t.classList.remove('show'); return; }
    animate(t, { opacity: show ? [0, 1] : 0, y: show ? [6, 0] : 4, duration: show ? 220 : 160, ease: 'outQuad',
      onComplete: () => { if (!tipOpen) t.classList.remove('show'); } });
  }
  const mb = $('matchBtn');
  let tipTimer = null;
  mb.addEventListener('mouseenter', () => { clearTimeout(tipTimer); tipTimer = setTimeout(() => showTip(true), 250); });
  mb.addEventListener('mouseleave', () => { clearTimeout(tipTimer); showTip(false); });
  mb.addEventListener('focus', () => showTip(true));
  mb.addEventListener('blur', () => showTip(false));
  mb.addEventListener('click', () => {
    const sug = suggestion();
    if (!sug) { renderTip(); showTip(true); toast('평소처럼 타자를 12번 이상 친 다음 눌러 주세요'); return; }
    setPace(sug.kpm, { announce: true });
    renderTip();
    if (!REDUCE) {
      animate('#paceNum', { scale: [1.3, 1], duration: 480, ease: 'outBack' });
      animate('.gauge input', { opacity: [0.5, 1], duration: 420, ease: 'outQuad' });
    }
  });

  // toast
  let toastAnim = null;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    if (toastAnim) toastAnim.pause();
    if (REDUCE || document.hidden) { t.style.opacity = 1; clearTimeout(t._h); t._h = setTimeout(() => { t.style.opacity = 0; }, 2200); return; }
    toastAnim = anime.createTimeline()
      .add(t, { opacity: [0, 1], y: [6, 0], duration: 260, ease: 'outQuad' })
      .add(t, { opacity: 0, duration: 400, ease: 'inQuad' }, '+=1900');
  }

  /* ---------- mini (popup) mode ---------- */
  function setMini(mini, { boot } = {}) {
    state.mini = mini; prefs.set('mini', mini);
    if (mini && drawerOpen) closeDrawer();
    document.body.classList.toggle('mini', mini);
    if (IS_APP) api.setMini(mini);
    if (!boot && !REDUCE) animate('.shell', { opacity: [0.4, 1], scale: [0.97, 1], duration: 360, ease: 'outCubic' });
  }
  $('miniBtn').addEventListener('click', () => setMini(true));
  $('expandBtn').addEventListener('click', () => setMini(false));

  /* ---------- drawer ---------- */
  const drawer = $('drawer'), scrim = $('scrim');
  let drawerOpen = false;

  function openDrawer() {
    if (drawerOpen) return;
    if (state.mini) setMini(false);
    drawerOpen = true;
    drawer.hidden = false; scrim.hidden = false;
    renderList();
    if (M && !REDUCE) {
      M.animate(drawer, { x: ['104%', '0%'], opacity: [0.6, 1] }, { type: M.spring, stiffness: 380, damping: 34 });
      M.animate(scrim, { opacity: [0, 1] }, { duration: 0.2 });
    }
    setTimeout(() => $('search').focus(), 60);
  }
  async function closeDrawer() {
    if (!drawerOpen) return;
    drawerOpen = false;
    drawer.classList.remove('dragging');
    if (M && !REDUCE) {
      M.animate(scrim, { opacity: 0 }, { duration: 0.18 });
      await M.animate(drawer, { x: '104%' }, { duration: 0.22, ease: 'easeIn' });
    }
    drawer.hidden = true; scrim.hidden = true;
  }
  $('pieceBtn').addEventListener('click', openDrawer);
  $('drawerClose').addEventListener('click', closeDrawer);
  scrim.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && drawerOpen) closeDrawer(); });

  function renderList() {
    const q = $('search').value.trim().toLowerCase();
    const ul = $('songlist');
    const match = (e) => !q || q.split(/\s+/).every((w) => e.search.includes(w));
    const built = library.builtin.filter(match);
    const mine = library.user.filter(match);
    const frag = document.createDocumentFragment();
    const group = (label, arr) => {
      if (!arr.length) return;
      const h = document.createElement('li'); h.className = 'group-label'; h.textContent = label; frag.appendChild(h);
      for (const e of arr) {
        const li = document.createElement('li'); li.className = 'item' + (e.user ? ' mine' : '');
        const b = document.createElement('button'); b.className = 'song';
        b.setAttribute('aria-current', String(e.id === state.songId));
        b.innerHTML = '<span class="song-t"></span><span class="song-s"></span>';
        b.children[0].textContent = e.title; b.children[1].textContent = e.sub;
        b.addEventListener('click', () => { selectSong(e.id); closeDrawer(); });
        li.appendChild(b);
        if (e.user) {
          const x = document.createElement('button'); x.className = 'song-x'; x.title = '목록에서 삭제';
          x.innerHTML = '<svg viewBox="0 0 12 12"><path d="M3 3l6 6M9 3l-6 6"/></svg>';
          x.addEventListener('click', async () => {
            await refreshUser(await files.remove(e.fileId));
            if (state.songId === e.id) selectSong(library.builtin[0].id);
            renderList(); toast(`"${e.title}"을(를) 삭제했어요`);
          });
          li.appendChild(x);
        }
        frag.appendChild(li);
      }
    };
    group('유명한 곡', built.filter((e) => e.famous));
    group(q ? '전체 곡' : `전체 곡 · ${built.filter((e) => !e.famous).length}곡 (작곡가순)`, built.filter((e) => !e.famous));
    group('내 파일', mine);
    if (!built.length && !mine.length) {
      const li = document.createElement('li'); li.className = 'empty';
      li.textContent = `"${$('search').value.trim()}"에 맞는 곡이 없어요. 아래에서 무료 악보 MIDI를 찾아 내려받은 뒤 이 창에 끌어다 놓으세요.`;
      frag.appendChild(li);
    } else if (!library.user.length && !q) {
      const li = document.createElement('li'); li.className = 'empty';
      li.textContent = '갖고 있는 MIDI 파일을 이 창에 끌어다 놓으면 내 곡으로 추가돼요.';
      frag.appendChild(li);
    }
    ul.replaceChildren(frag);
    if (!REDUCE) animate([...ul.querySelectorAll('li')].slice(0, 18), { opacity: [0, 1], x: [10, 0], delay: stagger(22), duration: 360, ease: 'outQuad' });
  }
  $('search').addEventListener('input', renderList);
  $('search').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { const first = $('songlist').querySelector('.song'); if (first) first.click(); }
  });

  $('findBtn').addEventListener('click', () => {
    const q = $('search').value.trim();
    const url = 'https://www.mutopiaproject.org/cgibin/make-table.cgi?searchingfor=' + encodeURIComponent(q || 'piano');
    if (IS_APP) api.openExternal(url); else window.open(url, '_blank', 'noopener');
  });

  async function addFiles(list) {
    const ok = [], bad = [];
    for (const f of list) {
      try { parseMidi(f.data); ok.push(f); } catch { bad.push(f.name); }
    }
    if (bad.length) toast(`MIDI가 아니거나 음표가 없어요: ${bad[0]}`);
    if (!ok.length) return;
    const before = new Set(library.user.map((e) => e.id));
    await refreshUser(await files.add(ok));
    const added = library.user.find((e) => !before.has(e.id));
    if (added) await selectSong(added.id);
    if (drawerOpen) renderList();
    if (!bad.length) toast(ok.length > 1 ? `${ok.length}곡을 추가했어요` : `"${added ? added.title : ok[0].name}"을(를) 추가했어요`);
  }

  $('addBtn').addEventListener('click', async () => {
    if (IS_APP) { const picked = await api.pickSongs(); if (picked && picked.length) addFiles(picked); }
    else $('fileInput').click();
  });
  $('fileInput').addEventListener('change', async (e) => {
    const arr = await Promise.all([...e.target.files].map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) })));
    e.target.value = '';
    addFiles(arr);
  });

  const shell = $('shell');
  let dragDepth = 0;
  const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
  shell.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault(); dragDepth++;
    openDrawer(); drawer.classList.add('dragging');
  });
  shell.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
  shell.addEventListener('dragleave', () => { if (--dragDepth <= 0) { dragDepth = 0; drawer.classList.remove('dragging'); } });
  shell.addEventListener('drop', async (e) => {
    e.preventDefault(); dragDepth = 0; drawer.classList.remove('dragging');
    const fl = [...e.dataTransfer.files].filter((f) => /\.(mid|midi)$/i.test(f.name));
    if (!fl.length) { toast('.mid 또는 .midi 파일만 넣을 수 있어요'); return; }
    addFiles(await Promise.all(fl.map(async (f) => ({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) }))));
  });

  /* ---------- window + tray (desktop app) ---------- */
  const pinBtn = $('pinBtn');
  pinBtn.setAttribute('aria-pressed', String(state.pinned));
  if (IS_APP) {
    api.setPin(state.pinned);
    pinBtn.addEventListener('click', () => {
      state.pinned = !state.pinned; prefs.set('pinned', state.pinned);
      pinBtn.setAttribute('aria-pressed', String(state.pinned));
      api.setPin(state.pinned);
      toast(state.pinned ? '항상 위에 둬요' : '다른 창 뒤로 갈 수 있어요');
    });
    $('hideBtn').addEventListener('click', () => api.win('hide'));
    api.onKey(onKey);
    api.onToggle(() => setOn(!state.on));
    api.onCommand((cmd) => {
      if (cmd === 'on') setOn(true);
      if (cmd === 'off') setOn(false);
      if (cmd === 'mini') setMini(true);
      if (cmd === 'full') setMini(false);
      if (cmd === 'next') nextSong();
    });
    api.onNotice((msg) => toast(msg));
  } else {
    const IGNORE = new Set(['Shift', 'Control', 'Alt', 'Meta', 'CapsLock', 'Escape', 'Tab', 'Fn', 'Process', 'HangulMode', 'HanjaMode']);
    document.addEventListener('keydown', (e) => {
      if (e.repeat || IGNORE.has(e.key)) return;
      if (e.target.closest && e.target.closest('input, select, textarea')) return;
      if (e.ctrlKey && e.altKey && e.code === 'KeyS') { setOn(!state.on); return; }
      if (e.key === ' ' && e.target.closest && e.target.closest('button')) e.preventDefault();
      onKey();
    });
  }

  /* ---------- boot ---------- */
  setMode(state.mode, true);
  requestAnimationFrame(() => movePill(true));
  document.fonts && document.fonts.ready.then(() => movePill(true));
  setHint('off');
  if (state.mini) setMini(true, { boot: true });
  const savedId = state.songId;
  refreshUser().catch(() => {}).finally(() => selectSong(findEntry(savedId) ? savedId : library.builtin[0].id, { quiet: true }));
  if (IS_APP && prefs.get('on', false)) setOn(true);      // resident mode: remember that it was on
  if (!REDUCE) {
    animate('.now, .stage, .controls', { opacity: [0, 1], y: [10, 0], delay: stagger(90, { start: 120 }), duration: 650, ease: 'outCubic' });
  }
})();
