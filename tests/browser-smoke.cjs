/*
  Optional UI smoke test. Run with Playwright available and a local
  static HTTP server. A deterministic BroadcastChannel transport stands
  in for PeerJS so this test never depends on public signaling or TURN.
*/
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

function installFakePeer() {
  const bus = new BroadcastChannel('quiznight-ui-test');
  const handlers = {};
  const listen = (kind, cb) => (handlers[kind] ||= []).push(cb);
  bus.onmessage = ({ data }) => { for (const cb of handlers[data.kind] || []) cb(data); };
  class Emitter {
    events = {};
    on(event, cb) { (this.events[event] ||= []).push(cb); }
    emit(event, ...args) { for (const cb of this.events[event] || []) cb(...args); }
  }
  class Connection extends Emitter {
    constructor(id, source, target) {
      super(); this.id = id; this.source = source; this.target = target; this.open = false;
      listen('data', m => { if (m.id === id && m.to === source && this.open) this.emit('data', m.data); });
      listen('close', m => { if (m.id === id && m.to === source && this.open) { this.open = false; this.emit('close'); } });
    }
    send(data) { if (!this.open) throw Error('closed'); bus.postMessage({kind:'data',id:this.id,to:this.target,data}); }
    close() {
      if (!this.open) return;
      this.open = false; bus.postMessage({kind:'close',id:this.id,to:this.target}); this.emit('close');
    }
  }
  window.Peer = class extends Emitter {
    constructor(id) {
      super(); this.id = typeof id === 'string' ? id : crypto.randomUUID(); this.destroyed = false;
      this.connections = [];
      listen('connect', m => {
        if (m.to !== this.id || this.destroyed) return;
        const conn = new Connection(m.id, this.id, m.from); this.connections.push(conn);
        this.emit('connection',conn); conn.open = true; conn.emit('open');
        bus.postMessage({kind:'open',id:m.id,to:m.from});
      });
      setTimeout(() => { if (!this.destroyed) this.emit('open',this.id); }, 0);
    }
    connect(id) {
      const conn = new Connection(crypto.randomUUID(),this.id,id);
      this.connections.push(conn);
      listen('open',m => { if (m.id === conn.id && m.to === this.id && !this.destroyed) { conn.open = true; conn.emit('open'); } });
      bus.postMessage({kind:'connect', id:conn.id, from:this.id, to:id}); return conn;
    }
    destroy() { this.destroyed = true; for (const c of this.connections) c.close(); }
    reconnect() { this.emit('open',this.id); }
  };
  window.qrcode = () => ({addData(){},make(){},createSvgTag(){return '<svg></svg>';}});
}

(async () => {
  const browser = await chromium.launch(process.env.CHROMIUM ? {executablePath:process.env.CHROMIUM} : {});
  try {
    const context = await browser.newContext({viewport:{width:1366,height:900}});
    await context.addInitScript(installFakePeer);
    await context.route('https://cdn.jsdelivr.net/**', r => r.fulfill({contentType:'application/javascript',body:''}));
    await context.route('https://fonts.googleapis.com/**',r=>r.abort());
    await context.route('https://fonts.gstatic.com/**',r=>r.abort());
    const errors = [];
    context.on('page', p => p.on('pageerror', e => errors.push(e.message)));
    const host = await context.newPage(), one = await context.newPage(), two = await context.newPage();
    await one.setViewportSize({width:320,height:640});
    await two.setViewportSize({width:390,height:844});
    const base=process.env.QUIZNIGHT_TEST_URL || 'http://127.0.0.1:8080/';
    await host.goto(base);
    // Create a Unicode question via the real editor, exercising local storage.
    await host.getByRole('button',{name:'My quizzes'}).click();
    await host.getByRole('button',{name:'+ New quiz'}).click();
    await host.getByLabel('Quiz title').fill('Malta / Malti');
    await host.getByLabel('Question text').fill('X’jissejjaħ dan?');
    await host.getByLabel('Answer 1',{exact:true}).fill('Cheese / Ġobon');
    await host.getByLabel('Answer 2',{exact:true}).fill('Bread / Ħobż');
    await host.getByLabel('Mark answer 1 correct').check();
    await host.getByRole('button',{name:'Host ▶'}).click();
    const pin=await host.locator('#h-pin').innerText();
    assert.match(pin,/^\d{6}$/);
    async function join(page, name) {
      await page.goto(base+'#join/'+pin);
      await page.getByLabel('Nickname').fill(name);
      await page.getByRole('button',{name:'Join!',exact:true}).click();
      await page.locator('#play-wait.active').waitFor();
    }
    await join(one,'Elia'); await join(two,'Friend');
    await host.getByRole('button',{name:'Start',exact:true}).click();
    await one.locator('#play-question.active').waitFor(); await two.locator('#play-question.active').waitFor();
    // Assert narrow-screen document does not horizontally overflow.
    assert.ok(await one.evaluate(()=>document.documentElement.scrollWidth <= innerWidth));
    await one.getByRole('button',{name:'Cheese / Ġobon'}).click();
    await one.getByText('Answer locked in!',{exact:true}).waitFor();
    await two.getByRole('button',{name:'Bread / Ħobż'}).click();
    await one.locator('#play-result.active').waitFor(); await two.locator('#play-result.active').waitFor();
    assert.match(await one.locator('#pr-verdict').innerText(),/Correct/);
    assert.match(await two.locator('#pr-verdict').innerText(),/Wrong/);
    await host.getByRole('button',{name:'Final results'}).click();
    await one.locator('#play-end.active').waitFor();
    assert.match(await one.locator('#pe-rank').innerText(),/1st place/);
    await host.getByRole('button',{name:'Play again'}).click();
    await one.locator('#play-wait.active').waitFor();
    await two.locator('#play-wait.active').waitFor();
    // Exercise same-tab recovery using the mocked transport.
    await one.evaluate(()=>player.conn.close());
    await one.getByRole('button',{name:'Reconnect'}).click();
    await one.locator('#play-wait.active').waitFor();
    await host.waitForFunction(()=>document.querySelector('#h-count').textContent === '2');
    assert.deepEqual(errors,[]);
    console.log('PASS: desktop host + two mobile-width players, editor, Unicode, lobby, answer/reveal, podium, replay and reconnect (mocked transport).');
  } finally { await browser.close(); }
})().catch(err => { console.error(err); process.exitCode = 1; });
