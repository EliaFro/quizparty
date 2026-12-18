const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const html = fs.readFileSync('index.html', 'utf8');
const css = fs.readFileSync('css/style.css', 'utf8');
const scripts = ['app', 'editor', 'host', 'player'].map(name => fs.readFileSync('js/' + name + '.js', 'utf8')).join('\n');
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);

test('QuizNight identity is consistent across home and metadata', () => {
  assert.match(html, /<title>QuizNight — Live quiz parties<\/title>/);
  assert.match(html, /rel="icon" type="image\/png"/);
  assert.match(html, /github\.com\/EliaFro\/quizparty/);
  assert.doesNotMatch(html, /Quiz<span>Party|Kahoot-style live quizzes/);
  assert.doesNotMatch(html, /maximum-scale|user-scalable=no/);
});

test('static DOM ids are unique and all expected JS selector ids exist', () => {
  assert.equal(new Set(ids).size, ids.length);
  const referenced = [...scripts.matchAll(/\$\('#([\w-]+)(?:[^']*)'\)/g)].map(m => m[1]);
  // Reject accidental replacement of control IDs during a visual redesign.
  const missing = [...new Set(referenced.filter(id => !ids.includes(id)))];
  assert.deepEqual(missing, []);
});

test('key routes and actions retained, plus accessible room-copy feedback', () => {
  for (const id of ['view-home','view-library','view-editor','view-host','view-play',
    'home-pin','home-join','home-host','lib-import','lib-new','ed-host','h-pin','h-qr',
    'h-copy-link','h-copy-status','h-players','h-start','pq-grid','p-join','p-reconnect',
    'host-question','host-reveal','host-board','host-podium','play-result','play-end']) {
    assert.ok(ids.includes(id), 'Missing: ' + id);
  }
  assert.match(html, /id="h-copy-status" role="status"/);
  assert.match(html, /label for="home-pin"/);
  assert.match(html, /label for="p-name"/);
  assert.match(scripts, /navigator\.clipboard\.writeText\(joinUrl\(this\.pin\)\)/);
});

test('lettered answer identity and responsive/accessibility styles are present', () => {
  assert.match(fs.readFileSync('js/util.js','utf8'), /const SHAPES = \['A', 'B', 'C', 'D'\]/);
  assert.match(css, /repeat\(2, minmax\(0, 1fr\)\)/);
  assert.match(css, /@media \(max-width: 340px\)/);
  assert.match(css, /prefers-reduced-motion/);
  assert.match(css, /:focus-visible/);
});

// Contrast checks for principal text/background pairs in the design tokens.
function lumen(hex) {
  const values = hex.match(/\w{2}/g).map(x => parseInt(x, 16)/255)
    .map(x => x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4);
  return values[0]*.2126 + values[1]*.7152 + values[2]*.0722;
}
test('core design token text pairs meet WCAG AA contrast', () => {
  const token = name => css.match(new RegExp('--' + name + ': #([a-f0-9]{6})', 'i'))[1];
  for (const pair of [['ink','bg'],['ink','surface'],['muted','surface'],['muted','raised'],
    ['accent','surface'],['accent-ink','accent'],['bad','surface']]) {
    const [a,b] = pair.map(n=>lumen(token(n)));
    assert.ok((Math.max(a,b)+.05)/(Math.min(a,b)+.05) >= 4.5, pair.join('/'));
  }
  for (const answer of ['a','b','c','d']) {
    const a = lumen(token(answer)), b = lumen('142324');
    assert.ok((a+.05)/(b+.05) >= 4.5, answer);
  }
});
