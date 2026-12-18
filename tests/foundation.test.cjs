const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const crypto = require('node:crypto').webcrypto;
const { EventEmitter } = require('node:events');

class Conn extends EventEmitter {
  constructor() { super(); this.open = true; this.sent = []; }
  send(message) { this.sent.push(JSON.parse(JSON.stringify(message))); }
  close() { this.open = false; this.emit('close'); }
}
class Peer extends EventEmitter {
  constructor() { super(); this.destroyed = false; this.disconnected = false; }
  destroy() { this.destroyed = true; }
  reconnect() { this.disconnected = false; this.emit('open'); }
  connect() { this.connection = new Conn(); return this.connection; }
}
function harness() {
  let time = 0, next = 0;
  const timers = new Map(), nodes = new Map(), views = [], saved = new Map();
  const element = selector => {
    if (!nodes.has(selector)) nodes.set(selector, { textContent: '', innerHTML: '', value: '', hidden: false,
      disabled: false, classList: { toggle() {}, add() {}, remove() {} },
      querySelectorAll: () => [], addEventListener() {}, focus() {} });
    return nodes.get(selector);
  };
  const ctx = vm.createContext({ console, crypto, Peer, location: { host: 'localhost:8000', pathname: '/', origin: 'http://localhost:8000' },
    document: { querySelector: element, querySelectorAll: () => [] }, window: { scrollTo() {} },
    performance: { now: () => time }, localStorage: { getItem: k => saved.get(k), setItem: (k,v) => saved.set(k,v) },
    qrcode: () => ({ addData() {}, make() {}, createSvgTag: () => '' }),
    setTimeout: (fn, delay) => { const id = ++next; timers.set(id, { fn, at: time + delay }); return id; },
    clearTimeout: id => timers.delete(id), setInterval: () => ++next, clearInterval() {},
    setCleanup() {}, alert() {}, confirm: () => true });
  for (const file of ['util', 'store', 'host', 'player'])
    vm.runInContext(fs.readFileSync('js/' + file + '.js', 'utf8'), ctx);
  vm.runInContext('showSub = (root, id) => recordView(id);', Object.assign(ctx, { recordView: id => views.push(id) }));
  const run = script => vm.runInContext(script, ctx);
  function advance(ms, execute = true) {
    time += ms;
    if (execute) for (const [id, timer] of [...timers]) {
      if (timer.at <= time && timers.has(id)) { timers.delete(id); timer.fn(); }
    }
  }
  function game() {
    return run("new HostGame({title:'Test',questions:[{text:'Q1',answers:[{text:'Yes',correct:true},{text:'No',correct:false}],time:10,points:'standard'},{text:'Q2',answers:[{text:'A',correct:true},{text:'B',correct:false}],time:10,points:'double'}]})");
  }
  function join(g, name, token) {
    const conn = new Conn(); g.onConnection(conn);
    conn.emit('data', {t:'join', name, ...(token ? {token} : {})});
    const welcome = conn.sent.find(m => m.t === 'welcome');
    const p = welcome ? [...g.players.values()].find(p => p.token === welcome.token) : undefined;
    return {conn, welcome, p};
  }
  return { run, game, join, advance, element, views };
}
test('host room timeout recovers and destroys stale peer', () => {
  const h = harness(), g = h.game(); g.openRoom(); const peer = g.peer;
  h.advance(15001);
  assert.equal(g.peer, null); assert.equal(peer.destroyed, true);
  assert.equal(h.views.at(-1), 'host-error');
  peer.emit('open'); assert.equal(h.views.at(-1), 'host-error');
});
test('room collision retries with a new session and stale callbacks ignored', () => {
  const h = harness(), g = h.game(); g.openRoom(); const old = g.peer;
  old.emit('error', {type:'unavailable-id'});
  assert.notEqual(g.peer, old); assert.equal(old.destroyed, true);
  old.emit('open'); assert.equal(g.roomReady, false);
  g.peer.emit('open'); assert.equal(g.roomReady, true);
  g.destroy();
});
test('signaling reconnect does not reset game phase', () => {
  const h = harness(), g = h.game(); g.openRoom(); g.peer.emit('open');
  h.join(g, 'One'); g.startQuestion(0);
  g.peer.disconnected = true; g.peer.emit('disconnected');
  assert.equal(g.phase, 'question'); assert.equal(g.qIndex, 0); g.destroy();
});
test('wrong nickname or invalid resume token rejected; pending handshake expires', () => {
  const h = harness(), g = h.game();
  const bad = h.join(g, {fake:1}); assert.equal(bad.welcome, undefined); assert.equal(bad.conn.sent[0].t, 'kick');
  const invalid = h.join(g, 'Other', 'x'.repeat(48)); assert.equal(invalid.conn.sent[0].t, 'resume-invalid');
  const pending = new Conn(); g.onConnection(pending); h.advance(15001);
  assert.equal(pending.open, false); assert.equal(g.players.size, 0);
});
test('duplicate joins cannot reset a player; names deduplicate; token private', () => {
  const h = harness(), g = h.game(); const x = h.join(g, 'Elia'), y = h.join(g, 'elia');
  x.p.score = 1234; x.conn.emit('data', {t:'join',name:'Changed'});
  assert.equal(x.p.score, 1234); assert.equal(g.players.size,2);
  assert.equal(y.p.name,'elia 2'); assert.notEqual(x.welcome.token,y.welcome.token);
  assert.ok(!h.element('#h-players').innerHTML.includes(x.welcome.token));
});
test('host question public payload never contains answer flags or session tokens', () => {
  const h = harness(), g = h.game(), {conn} = h.join(g,'One');
  g.startQuestion(0);
  const msg = conn.sent.find(m => m.t === 'q');
  assert.deepEqual(msg.answers,['Yes','No']);
  assert.deepEqual(Object.keys(msg).sort(), ['answers','i','n','remainingMs','round','t','text']);
});
test('malformed, wrong round and duplicate submissions ignored, one score only', () => {
  const h = harness(), g = h.game(), a = h.join(g,'One'), b = h.join(g,'Two');
  g.startQuestion(0); h.advance(1000);
  for (const d of [null, [], {t:'a',round:0,i:0,c:0}, {t:'a',round:1,i:0,c:'0'}, {t:'a',round:1,i:1,c:0}, {t:'a',round:1,i:0,c:8}]) a.conn.emit('data',d);
  assert.equal(a.p.choice,null);
  a.conn.emit('data',{t:'a',round:1,i:0,c:0});
  a.conn.emit('data',{t:'a',round:1,i:0,c:1});
  assert.equal(a.p.choice,0); assert.equal(a.p.score,0);
  b.conn.emit('data',{t:'a',round:1,i:0,c:1});
  assert.equal(g.phase,'reveal'); assert.equal(a.p.score,950); assert.equal(b.p.score,0);
  g.endQuestion(); assert.equal(a.p.score,950);
});
test('deadline enforced even if host timer was delayed', () => {
  const h = harness(), g = h.game(), a = h.join(g,'One'); g.startQuestion(0);
  h.advance(10000,false); a.conn.emit('data',{t:'a',round:1,i:0,c:0});
  assert.equal(g.phase,'reveal'); assert.equal(a.p.choice,null); assert.equal(a.p.score,0);
});
test('reconnect preserves answer, score, nickname; old socket cannot answer', () => {
  const h = harness(), g = h.game(), a = h.join(g,'One'), b = h.join(g,'Two');
  g.startQuestion(0); h.advance(1000);
  a.conn.emit('data',{t:'a',round:1,i:0,c:0}); a.conn.close();
  const resumed = h.join(g, 'Impostor name', a.welcome.token);
  assert.equal(resumed.p,a.p); assert.equal(resumed.p.choice,0);
  assert.equal(resumed.welcome.name,'One');
  assert.ok(resumed.conn.sent.some(m => m.t === 'accepted'));
  a.conn.emit('data',{t:'a',round:1,i:0,c:1});
  b.conn.emit('data',{t:'a',round:1,i:0,c:1});
  assert.equal(resumed.p.score,950);
  resumed.conn.close(); const again = h.join(g,'One',a.welcome.token);
  assert.ok(again.conn.sent.some(m => m.t === 'reveal' && m.points === 950));
});
test('late join excluded from current question; eligible next; complete replay resets scores', () => {
  const h = harness(), g = h.game(), a = h.join(g,'One'); g.startQuestion(0);
  const late = h.join(g,'Late');
  late.conn.emit('data',{t:'a',round:1,i:0,c:0}); assert.equal(late.p.choice,null);
  a.conn.emit('data',{t:'a',round:1,i:0,c:0}); assert.equal(g.phase,'reveal');
  g.showScoreboard(); g.startQuestion(1); assert.equal(g.phase,'question');
  late.conn.emit('data',{t:'a',round:1,i:1,c:0}); a.conn.emit('data',{t:'a',round:1,i:1,c:0});
  assert.equal(late.p.score,2000); assert.equal(a.p.score,3100);
  g.showPodium(); assert.ok(a.conn.sent.some(m => m.t === 'end'));
  h.element('#hp-again').onclick(); assert.equal(g.round,2); assert.equal(a.p.score,0);
  assert.equal(g.phase,'lobby'); assert.equal(a.conn.sent.at(-1).t,'lobby');
  g.startQuestion(0);
  a.conn.emit('data',{t:'a',round:1,i:0,c:0}); assert.equal(a.p.choice,null);
});
test('invalid player join and stalled handshake recover retry button', () => {
  const h = harness(); h.element('#p-pin').value='123'; h.element('#p-name').value='One';
  h.run('playerJoin()'); assert.match(h.element('#p-join-err').textContent,/6 digits/);
  h.element('#p-pin').value='123456'; h.run('playerJoin()'); assert.equal(h.element('#p-join').disabled,true);
  const peer = h.run('player.peer'); h.run('playerJoin()'); assert.equal(h.run('player.peer'),peer);
  h.advance(15001); assert.equal(h.element('#p-join').disabled,false);
  assert.match(h.element('#p-join-err').textContent,/timed out/); assert.equal(peer.destroyed,true);
});
test('player errors and token-based reconnect flow', () => {
  const h = harness(); h.element('#p-pin').value='123456'; h.element('#p-name').value='One';
  h.run('playerJoin()'); let peer = h.run('player.peer'); peer.emit('error',{type:'peer-unavailable'});
  assert.match(h.element('#p-join-err').textContent,/Game not found/);
  h.run('playerJoin()'); peer = h.run('player.peer'); peer.emit('open');
  const conn = peer.connection; conn.emit('open');
  assert.equal(conn.sent[0].t,'join');
  const token = 'a'.repeat(48); conn.emit('data',{t:'welcome',token,name:'One',inGame:false});
  assert.equal(h.run('player.connected'),true);
  conn.close(); assert.equal(h.views.at(-1),'play-dropped');
  h.run('connectPlayer(true)'); peer = h.run('player.peer'); peer.emit('open');
  peer.connection.emit('open'); assert.equal(peer.connection.sent[0].token,token);
  peer.connection.emit('data',{t:'resume-invalid'}); assert.equal(h.run('player.token'),null);
  assert.equal(h.element('#p-join').disabled,false);
});
test('JSON import preserves Maltese bilingual answers and rejects malformed rows', () => {
  const h = harness();
  const quiz = h.run('importQuizJson(JSON.stringify({title:"Malta",questions:[{text:"X’jissejjaħ?",answers:[{text:"Lace / Bizzilla",correct:true},{text:"Flowers / Fjuri",correct:false}],time:20}]}))');
  assert.equal(quiz.questions[0].text,'X’jissejjaħ?'); assert.equal(quiz.questions[0].answers[0].text,'Lace / Bizzilla');
  assert.throws(() => h.run('importQuizJson(JSON.stringify({title:"Bad",questions:[null]}))'),/invalid/);
});
test('host copy link includes room PIN; denied clipboard gives fallback guidance', async () => {
  const h = harness(), g = h.game();
  g.pin = '123456';
  h.run('globalThis.navigator = {clipboard: {writeText: async value => {globalThis.copied = value;}}}');
  g.renderLobby();
  await h.element('#h-copy-link').onclick();
  assert.equal(h.run('copied'), 'http://localhost:8000/#join/123456');
  assert.match(h.element('#h-copy-status').textContent, /copied/);
  h.run('navigator.clipboard.writeText = async () => {throw new Error("denied");}');
  await h.element('#h-copy-link').onclick();
  assert.match(h.element('#h-copy-status').textContent, /share the PIN/);
});
