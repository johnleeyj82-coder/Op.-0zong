// Builds renderer/library/*.mid and renderer/songs.js
//   node tools/build-library.js <piano-midi.de dataset dir> <goldberg midi dir>
const fs = require('fs');
const path = require('path');
const { Midi } = require('@tonejs/midi');

const [, , CPM, GOLD] = process.argv;
const OUT = path.join(__dirname, '..', 'renderer', 'library');
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const KO = {
  Albeniz: '알베니스', Bach: '바흐', Balakirev: '발라키레프', Beethoven: '베토벤', Borodin: '보로딘', Brahms: '브람스',
  Burgmueller: '부르크뮐러', Chopin: '쇼팽', Clementi: '클레멘티', Debussy: '드뷔시', Godowsky: '고도프스키', Granados: '그라나도스',
  Grieg: '그리그', Haydn: '하이든', Liszt: '리스트', Mendelssohn: '멘델스존', Moszkowski: '모슈코프스키', Mozart: '모차르트',
  Mussorgsky: '무소륵스키', Rachmaninoff: '라흐마니노프', Ravel: '라벨', Schubert: '슈베르트', Schumann: '슈만', Sinding: '신딩',
  Tchaikovsky: '차이콥스키', Christmas: '크리스마스',
};
const FULLNAME = {
  Bach: 'J. S. Bach', Beethoven: 'L. van Beethoven', Chopin: 'Frédéric Chopin', Mozart: 'W. A. Mozart', Liszt: 'Franz Liszt',
  Schubert: 'Franz Schubert', Schumann: 'Robert Schumann', Debussy: 'Claude Debussy', Ravel: 'Maurice Ravel',
  Rachmaninoff: 'S. Rachmaninoff', Tchaikovsky: 'P. I. Tchaikovsky', Grieg: 'Edvard Grieg', Mendelssohn: 'F. Mendelssohn',
  Brahms: 'Johannes Brahms', Haydn: 'Joseph Haydn', Mussorgsky: 'M. Mussorgsky', Albeniz: 'Isaac Albéniz', Sinding: 'Christian Sinding',
  Balakirev: 'Mily Balakirev', Christmas: 'Christmas fantasias',
};

// pinned at the top of the list, in this order
const FAMOUS = [
  ['liz_et3', 'La Campanella', '라 캄파넬라'],
  ['goldberg-aria', 'Goldberg Variations: Aria', '골드베르크 변주곡 · 아리아', 'Bach', 1741],
  ['goldberg-complete', 'Goldberg Variations (complete)', '골드베르크 변주곡 전곡', 'Bach', 1741],
  ['deb_clai', 'Clair de lune', '달빛'],
  ['mond_1', 'Moonlight Sonata, I', '월광 소나타 1악장'],
  ['mond_3', 'Moonlight Sonata, III', '월광 소나타 3악장'],
  ['elise', 'Für Elise', '엘리제를 위하여'],
  ['chpn_op66', 'Fantaisie-Impromptu', '환상 즉흥곡'],
  ['mz_331_3', 'Rondo alla Turca', '터키 행진곡'],
  ['liz_liebestraum', 'Liebestraum No. 3', '사랑의 꿈 3번'],
  ['chpn_op27_2', 'Nocturne Op. 27 No. 2', '녹턴 27-2'],
  ['chpn_op10_e12', 'Revolutionary Étude', '혁명 에튀드'],
  ['scn15_7', 'Träumerei', '트로이메라이'],
  ['pathetique_2', 'Pathétique, II', '비창 소나타 2악장'],
  ['pathetique_1', 'Pathétique, I', '비창 소나타 1악장'],
  ['bach_846', 'Prelude & Fugue in C', '평균율 1권 1번'],
  ['chpn_op25_e11', 'Winter Wind Étude', '겨울바람 에튀드'],
  ['chpn_op10_e05', 'Black Key Étude', '흑건'],
  ['chpn_op25_e1', 'Aeolian Harp Étude', '에올리안 하프'],
  ['chpn_op23', 'Ballade No. 1', '발라드 1번'],
  ['chpn_op53', 'Heroic Polonaise', '영웅 폴로네즈'],
  ['chpn_op35_3', 'Funeral March', '장송 행진곡'],
  ['chpn-p15', 'Raindrop Prelude', '빗방울 전주곡'],
  ['chpn-p4', 'Prelude in E minor', '전주곡 4번'],
  ['chp_op18', 'Grande Valse Brillante', '화려한 대왈츠'],
  ['chp_op31', 'Scherzo No. 2', '스케르초 2번'],
  ['liz_rhap02', 'Hungarian Rhapsody No. 2', '헝가리 광시곡 2번'],
  ['liz_et_trans4', 'Mazeppa', '초절기교 연습곡 4번 마제파'],
  ['mz_545_1', 'Sonata facile K. 545, I', '소나타 K.545 1악장'],
  ['mz_331_1', 'Sonata K. 331, I', '소나타 K.331 1악장'],
  ['appass_3', 'Appassionata, III', '열정 소나타 3악장'],
  ['schuim-3', 'Impromptu Op. 90 No. 3', '즉흥곡 3번'],
  ['schuim-2', 'Impromptu Op. 90 No. 2', '즉흥곡 2번'],
  ['schumm-3', 'Moment Musical No. 3', '악흥의 순간 3번'],
  ['ty_juni', 'June: Barcarolle', '사계 · 6월 뱃노래'],
  ['ty_november', 'November: Troika', '사계 · 11월 트로이카'],
  ['grieg_wedding', 'Wedding Day at Troldhaugen', '트롤하우겐의 결혼식 날'],
  ['grieg_zwerge', 'March of the Dwarfs', '난쟁이의 행진'],
  ['rac_op3_2', 'Prelude in C♯ minor', '전주곡 올림다단조 (종)'],
  ['rav_eau', "Jeux d'eau", '물의 유희'],
  ['rav_ondi', 'Ondine', '밤의 가스파르 · 옹딘'],
  ['debussy_cc_6', "Golliwogg's Cakewalk", '골리워그의 케이크워크'],
  ['fruehlingsrauschen', 'Rustle of Spring', '봄의 속삭임'],
  ['alb_se5', 'Asturias', '아스투리아스'],
  ['muss_8', 'The Great Gate of Kiev', '전람회의 그림 · 키예프의 대문'],
  ['islamei', 'Islamey', '이슬라메이'],
  ['mendel_op19_6', 'Venetian Gondola Song', '베네치아의 뱃노래'],
  ['brahms_opus117_1', 'Intermezzo Op. 117 No. 1', '인터메조 117-1'],
];

const pretty = (s) => s
  .replace(/withoug/g, 'without').replace(/Uuit/g, 'Nuit').replace(/Nocrne/g, 'Nocturne').replace(/pearis/g, 'Pearls')
  .replace(/Ilvecchio/g, 'Il vecchio').replace(/_/g, ' ').replace(/\bOpus\b/g, 'Op.').replace(/\s+/g, ' ').trim();

/* ---------- piano-midi.de collection ---------- */
const rows = fs.readFileSync(path.join(CPM, 'metadata.csv'), 'utf8').trim().split('\n').slice(1).map((l) => {
  const [composer, title, year, midi] = l.split(',');
  return { composer, title, year: +year || null, midi };
});
// the csv's letter case doesn't always match the files on disk
const onDisk = {};
for (const dir of fs.readdirSync(path.join(CPM, 'midis'))) {
  for (const f of fs.readdirSync(path.join(CPM, 'midis', dir))) onDisk[(dir + '/' + f).toLowerCase()] = path.join(CPM, 'midis', dir, f);
}
const entries = {};
for (const r of rows) {
  const id = path.basename(r.midi, '.mid').toLowerCase();
  const src = onDisk[r.midi.replace(/^midis\//, '').toLowerCase()];
  if (!src) { console.warn('skip', r.midi); continue; }
  fs.copyFileSync(src, path.join(OUT, id + '.mid'));
  entries[id] = { id, title: pretty(r.title), composer: FULLNAME[r.composer] || r.composer, ko: KO[r.composer] || '', kc: KO[r.composer] || '', year: r.year };
}

/* ---------- Goldberg Variations (Mutopia, rendered from LilyPond) ---------- */
// The score renders have flat dynamics, so add a player's touch: beat accents,
// a singing top voice, and a little natural unevenness.
function humanize(file) {
  const m = new Midi(fs.readFileSync(file));
  const ppq = m.header.ppq;
  const all = [];
  for (const tr of m.tracks) for (const n of tr.notes) all.push({ ticks: n.ticks, time: n.time, duration: n.duration, midi: n.midi });
  const topAt = {};
  for (const n of all) topAt[n.ticks] = Math.max(topAt[n.ticks] || 0, n.midi);
  let seed = 7;
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280) - 0.5;
  for (const n of all) {
    let v = 0.56 + rnd() * 0.06;
    if (n.ticks % ppq === 0) v += 0.07; else if (n.ticks % (ppq / 2) === 0) v += 0.02; else v -= 0.03;
    if (n.midi === topAt[n.ticks]) v += 0.08;
    n.velocity = Math.max(0.2, Math.min(0.92, v));
  }
  return { notes: all, length: Math.max(...all.map((n) => n.time + n.duration)) };
}
function writeMerged(files, out, gap = 1.6) {
  const m = new Midi();
  m.header.setTempo(120);
  const tr = m.addTrack();
  let t = 0;
  for (const f of files) {
    const h = humanize(f);
    for (const n of h.notes) tr.addNote({ midi: n.midi, time: t + n.time, duration: n.duration, velocity: n.velocity });
    t += h.length + gap;
  }
  fs.writeFileSync(out, Buffer.from(m.toArray()));
}
const g = (name) => path.join(GOLD, `bwv-988-${name}.mid`);
const vars = Array.from({ length: 30 }, (_, i) => g('v' + String(i + 1).padStart(2, '0')));
writeMerged([g('aria')], path.join(OUT, 'goldberg-aria.mid'));
writeMerged([g('aria'), ...vars, g('aria')], path.join(OUT, 'goldberg-complete.mid'));

/* ---------- song list ---------- */
const list = [];
const used = new Set();
for (const [id, title, ko, comp, year] of FAMOUS) {
  const e = entries[id] || { id, composer: FULLNAME[comp], kc: KO[comp], year };
  if (!fs.existsSync(path.join(OUT, id + '.mid'))) throw new Error('missing ' + id);
  list.push({ id, title, ko, kc: e.kc, composer: e.composer, year: e.year, famous: true, src: id.startsWith('goldberg') ? 'mutopia' : 'krueger' });
  used.add(id);
}
const rest = Object.values(entries).filter((e) => !used.has(e.id))
  .sort((a, b) => a.composer.localeCompare(b.composer) || a.title.localeCompare(b.title, 'en', { numeric: true }));
for (const e of rest) list.push({ id: e.id, title: e.title, ko: e.ko, kc: e.kc, composer: e.composer, year: e.year, src: 'krueger' });

fs.writeFileSync(path.join(__dirname, '..', 'renderer', 'songs.js'),
  `/* Generated by tools/build-library.js — do not edit by hand.
   Performances: Bernd Krüger, piano-midi.de (CC BY-SA 3.0 DE).
   Goldberg Variations: Mutopia Project LilyPond editions (CC BY-SA 3.0), humanized. */
window.BUILTIN_SONGS = ${JSON.stringify(list)};\n`);
console.log('songs', list.length, 'famous', FAMOUS.length);
