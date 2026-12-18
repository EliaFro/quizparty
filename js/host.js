'use strict';

/* The host's browser IS the game server. It opens a PeerJS peer whose id encodes
   the 6-digit game PIN; players connect directly over WebRTC data channels. */

let hostGame = null;

function startHost(quizId) {
  const stored = getQuiz(quizId);
  if (!stored) { location.hash = 'library'; return; }
  const problems = validateQuiz(stored);
  if (problems.length) {
    alert('Fix this before hosting:\n\n' + problems.join('\n'));
    location.hash = 'editor/' + stored.id;
    return;
  }
  showView('view-host');
  hostGame = new HostGame(normalizeQuiz(stored));
  hostGame.openRoom();
  setCleanup(() => { if (hostGame) { hostGame.destroy(); hostGame = null; } });
}

class HostGame {
  constructor(quiz) {
    this.quiz = quiz;
    this.players = new Map();   // stable public player id -> private session state
    this.connections = new Map(); // DataConnection -> pending handshake or player
    this.round = 1;
    this.openTimer = null;
    this.reconnectTimer = null;
    this.roomReady = false;
    this.qIndex = -1;
    this.phase = 'lobby';
    this.peer = null;
    this.ticker = null;
    this.idTries = 0;
    this.destroyed = false;
  }

  /* ---------- room / connections ---------- */

  openRoom() {
    this.pin = roomPin();
    showSub('view-host', 'host-connecting');
    let peer;
    try { peer = new Peer(PEER_PREFIX + this.pin, { debug: 1 }); }
    catch { this.fatal('Could not start the connection. Please retry.'); return; }
    this.peer = peer;
    const active = () => !this.destroyed && this.peer === peer;
    this.openTimer = setTimeout(() => {
      if (active() && !this.roomReady) this.fatal('Opening the room timed out. Check your connection and retry.');
    }, CONNECT_TIMEOUT_MS);
    peer.on('open', () => {
      if (!active()) return;
      clearTimeout(this.openTimer);
      clearTimeout(this.reconnectTimer);
      this.setStatus('');
      if (!this.roomReady) {
        this.roomReady = true;
        this.renderLobby();
      }
    });
    peer.on('connection', conn => {
      if (active()) this.onConnection(conn);
      else conn.close();
    });
    peer.on('error', err => {
      if (!active()) return;
      if (!this.roomReady && err.type === 'unavailable-id' && this.idTries++ < 4) {
        clearTimeout(this.openTimer);
        this.peer = null;
        peer.destroy();
        this.openRoom();
      } else if (err.type !== 'peer-unavailable') {
        if (!this.roomReady) this.fatal('Could not reach the signaling service. Check your internet connection and retry.');
        else this.setStatus('New joins may be unavailable. Existing players can continue.', true);
      }
    });
    peer.on('disconnected', () => {
      if (active() && this.roomReady) this.tryReconnect();
    });
  }

  setStatus(message, canRetry = false) {
    const status = $('#host-connection-status');
    status.hidden = !message;
    $('#host-status-text').textContent = message;
    $('#host-reconnect').hidden = !canRetry;
    $('#host-reconnect').onclick = () => this.tryReconnect();
  }

  tryReconnect() {
    if (this.destroyed || !this.peer || this.peer.destroyed) {
      this.setStatus('The signaling connection ended. Return to your quizzes to open a new room.');
      return;
    }
    if (!this.peer.disconnected) return;
    clearTimeout(this.reconnectTimer);
    this.setStatus('Reconnecting room access…');
    this.reconnectTimer = setTimeout(() => {
      if (!this.destroyed && this.peer?.disconnected) {
        this.setStatus('Room access could not reconnect. Existing players may continue.', true);
      }
    }, CONNECT_TIMEOUT_MS);
    try { this.peer.reconnect(); }
    catch { this.setStatus('Room access could not reconnect.', true); }
  }

  fatal(msg) {
    clearTimeout(this.openTimer);
    clearTimeout(this.reconnectTimer);
    const peer = this.peer;
    this.peer = null;
    if (peer) peer.destroy();
    this.setStatus('');
    $('#host-error-msg').textContent = msg;
    showSub('view-host', 'host-error');
  }

  onConnection(conn) {
    if (this.connections.has(conn)) return;
    const state = { player: null, timer: null };
    this.connections.set(conn, state);
    state.timer = setTimeout(() => {
      if (this.connections.get(conn) === state && !state.player) {
        this.connections.delete(conn);
        conn.close();
      }
    }, CONNECT_TIMEOUT_MS);
    conn.on('data', d => this.onMessage(conn, d));
    conn.on('close', () => this.onDisconnect(conn));
    conn.on('error', () => {
      this.onDisconnect(conn);
      try { conn.close(); } catch {}
    });
  }

  onDisconnect(conn) {
    const state = this.connections.get(conn);
    if (!state) return;
    clearTimeout(state.timer);
    this.connections.delete(conn);
    const p = state.player;
    if (!p || p.conn !== conn) return;
    p.conn = null; // keep the score and session until the room closes
    if (this.destroyed) return;
    if (this.phase === 'lobby') this.renderPlayerChips();
    if (this.phase === 'question') this.checkAllAnswered();
  }

  onMessage(conn, d) {
    if (this.destroyed || !this.connections.has(conn) || !isRecord(d)) return;
    if (d.t === 'join') this.handleJoin(conn, d);
    else if (d.t === 'a') this.handleAnswer(conn, d);
  }

  handleJoin(conn, d) {
    const state = this.connections.get(conn);
    if (!state || state.player) return; // duplicate join must never reset scores
    const name = typeof d.name === 'string' ? d.name.trim().slice(0, 20) : '';
    if (!name) { this.rejectJoin(conn, 'Choose a nickname.'); return; }

    let p;
    if (d.token !== undefined && d.token !== null) {
      if (typeof d.token !== 'string' || !/^[0-9a-f]{48}$/.test(d.token)) {
        this.rejectJoin(conn, 'Reconnection session is invalid.', 'resume-invalid'); return;
      }
      p = [...this.players.values()].find(candidate => candidate.token === d.token);
      if (!p) { this.rejectJoin(conn, 'Your previous session has ended. Join again as a new player.', 'resume-invalid'); return; }
      // A token is sent only to its own player, never rendered or broadcast.
      const previous = p.conn;
      p.conn = conn;
      if (previous && previous !== conn) {
        this.onDisconnect(previous);
        previous.close();
      }
    } else {
      if (this.phase === 'end') { this.rejectJoin(conn, 'This game has ended. Wait for the host to play again.'); return; }
      const taken = new Set([...this.players.values()].map(item => item.name.toLowerCase()));
      let final = name, n = 2;
      while (taken.has(final.toLowerCase())) final = name.slice(0, 17) + ' ' + n++;
      const id = sessionToken().slice(0, 24);
      p = { id, token: sessionToken(), conn, name: final, score: 0, streak: 0,
        choice: null, answerMs: 0, joinedAtQ: this.qIndex, lastResult: null };
      this.players.set(id, p);
    }
    clearTimeout(state.timer);
    state.player = p;
    if (!safeSend(conn, { t: 'welcome', name: p.name, token: p.token, inGame: this.phase !== 'lobby' })) return;
    this.syncPlayer(p);
    if (this.phase === 'lobby') this.renderPlayerChips();
  }

  rejectJoin(conn, reason, t = 'kick') {
    const state = this.connections.get(conn);
    if (state) clearTimeout(state.timer);
    this.connections.delete(conn);
    safeSend(conn, { t, reason });
    // Allow the reliable data channel to flush the rejection before closing.
    setTimeout(() => conn.close(), 250);
  }

  questionMessage() {
    const q = this.question();
    return { t: 'q', round: this.round, i: this.qIndex, n: this.quiz.questions.length,
      text: q.text, answers: q.answers.map(a => a.text),
      remainingMs: Math.max(0, this.qDeadline - nowMs()) };
  }

  syncPlayer(p) {
    if (this.phase === 'lobby') {
      safeSend(p.conn, { t: 'lobby' });
    } else if (this.phase === 'question' && p.joinedAtQ !== this.qIndex) {
      if (p.choice !== null) safeSend(p.conn, { t: 'accepted', round: this.round, i: this.qIndex });
      else if (nowMs() < this.qDeadline) safeSend(p.conn, this.questionMessage());
      else this.endQuestion();
    } else if ((this.phase === 'reveal' || this.phase === 'board') && p.lastResult && p.joinedAtQ !== this.qIndex) {
      safeSend(p.conn, p.lastResult);
    } else if (this.phase === 'end') {
      const ranked = this.ranking();
      safeSend(p.conn, { t: 'end', rank: ranked.indexOf(p) + 1, total: ranked.length, score: p.score });
    }
  }

  handleAnswer(conn, d) {
    const p = this.connections.get(conn)?.player;
    if (!p || p.conn !== conn || this.phase !== 'question' || d.round !== this.round || d.i !== this.qIndex) return;
    if (p.joinedAtQ === this.qIndex) return;
    if (p.choice !== null) {
      safeSend(conn, { t: 'accepted', round: this.round, i: this.qIndex });
      return;
    }
    if (nowMs() >= this.qDeadline) { this.endQuestion(); return; }
    if (!Number.isInteger(d.c) || d.c < 0 || d.c >= this.question().answers.length) return;
    p.choice = d.c;
    p.answerMs = nowMs() - this.qStartedAt;
    safeSend(conn, { t: 'accepted', round: this.round, i: this.qIndex });
    $('#hq-answered').textContent = this.answeredCount();
    this.checkAllAnswered();
  }

  broadcast(msg) {
    for (const p of this.players.values()) safeSend(p.conn, msg);
  }

  question() { return this.quiz.questions[this.qIndex]; }
  answeredCount() { return [...this.players.values()].filter(p => p.choice !== null).length; }
  connectedCount() { return [...this.players.values()].filter(p => p.conn?.open).length; }
  checkAllAnswered() {
    if (this.phase !== 'question') return;
    const eligible = [...this.players.values()].filter(p => p.conn?.open && p.joinedAtQ !== this.qIndex);
    if (eligible.length && eligible.every(p => p.choice !== null)) this.endQuestion();
  }

  /* ---------- lobby ---------- */

  renderLobby() {
    this.phase = 'lobby';
    showSub('view-host', 'host-lobby');
    $('#h-pin').textContent = this.pin;
    $('#h-quiz-title').textContent = this.quiz.title;
    $('#h-url').textContent = location.host + location.pathname.replace(/index\.html$/, '');
    // QR is an optional shortcut; the PIN and join URL still work if its CDN fails.
    try {
      const qr = qrcode(0, 'M');
      qr.addData(joinUrl(this.pin));
      qr.make();
      $('#h-qr').innerHTML = qr.createSvgTag({ cellSize: 3, margin: 2 });
    } catch {
      $('#h-qr').textContent = 'Enter the PIN to join';
    }
    this.renderPlayerChips();

    $('#h-start').onclick = () => this.startQuestion(0);
    $('#h-copy-status').textContent = '';
    $('#h-copy-link').onclick = async () => {
      try {
        await navigator.clipboard.writeText(joinUrl(this.pin));
        if (!this.destroyed) $('#h-copy-status').textContent = 'Join link copied.';
      } catch {
        if (!this.destroyed) $('#h-copy-status').textContent = 'Copy the address and share the PIN, or scan the code.';
      }
    };
    $('#h-players').onclick = e => {
      const chip = e.target.closest('.chip');
      if (!chip) return;
      const p = this.players.get(chip.dataset.id);
      if (p && confirm(`Remove ${p.name}?`)) {
        const conn = p.conn;
        this.players.delete(chip.dataset.id);
        if (conn) {
          safeSend(conn, { t: 'kick', reason: 'The host removed you from the game.' });
          this.onDisconnect(conn);
          setTimeout(() => conn.close(), 250);
        }
        this.renderPlayerChips();
      }
    };
  }

  renderPlayerChips() {
    const chips = [...this.players.entries()]
      .map(([id, p]) => `<button type="button" class="chip" data-id="${id}" aria-label="Remove ${esc(p.name)}">${esc(p.name)}${p.conn?.open ? '' : ' (offline)'}</button>`).join('');
    $('#h-players').innerHTML = chips;
    $('#h-count').textContent = this.connectedCount();
    $('#h-hint').textContent = this.connectedCount() ? 'Select a player to remove them.' : 'Waiting for players…';
    $('#h-start').disabled = this.connectedCount() === 0;
  }

  /* ---------- question flow ---------- */

  startQuestion(i) {
    if (!['lobby', 'board'].includes(this.phase) || i !== this.qIndex + 1 || i >= this.quiz.questions.length) return;
    if (this.phase === 'lobby' && !this.connectedCount()) return;
    this.qIndex = i;
    this.phase = 'question';
    const q = this.question();
    for (const p of this.players.values()) {
      p.choice = null;
      p.answerMs = 0;
      p.lastResult = null;
      if (p.joinedAtQ >= i) p.joinedAtQ = i - 1;   // never exclude players from future questions
    }
    /* players who joined during the lobby are eligible immediately */
    if (i === 0) for (const p of this.players.values()) p.joinedAtQ = -1;

    this.qStartedAt = nowMs();
    this.qDeadline = this.qStartedAt + q.time * 1000;
    this.broadcast(this.questionMessage());

    showSub('view-host', 'host-question');
    $('#hq-progress').textContent = `Question ${i + 1} of ${this.quiz.questions.length}`;
    $('#hq-text').textContent = q.text;
    $('#hq-answered').textContent = '0';
    $('#hq-grid').innerHTML = q.answers.map((a, k) => `
      <div class="answer-tile c${k}"><span class="shape">${SHAPES[k]}</span>${esc(a.text)}</div>`).join('');
    $('#hq-skip').onclick = () => this.endQuestion();

    const timerEl = $('#hq-timer');
    const endAt = this.qDeadline;
    const tick = () => {
      const left = Math.max(0, endAt - nowMs());
      timerEl.textContent = Math.ceil(left / 1000);
      timerEl.classList.toggle('low', left < 5100);
      if (left <= 0) this.endQuestion();
    };
    tick();
    this.ticker = setInterval(tick, 100);
  }

  endQuestion() {
    if (this.phase !== 'question') return;
    this.phase = 'reveal';
    clearInterval(this.ticker);

    const q = this.question();
    const correctSet = new Set(q.answers.map((a, k) => a.correct ? k : -1).filter(k => k >= 0));
    const timeMs = q.time * 1000;
    const mult = q.points === 'double' ? 2 : q.points === 'none' ? 0 : 1;

    for (const p of this.players.values()) {
      if (p.joinedAtQ === this.qIndex) continue;
      const gotIt = p.choice !== null && correctSet.has(p.choice);
      let pts = 0;
      if (gotIt) {
        p.streak++;
        const speed = 1 - Math.min(p.answerMs, timeMs) / timeMs / 2;  // Kahoot-style: 500–1000 base
        pts = Math.round(1000 * speed) * mult;
        pts += Math.min(p.streak - 1, 5) * 100 * (mult ? 1 : 0);      // streak bonus
      } else {
        p.streak = 0;
      }
      p.lastPts = pts;
      p.lastGotIt = gotIt;
      p.score += pts;
    }

    const ranked = this.ranking();
    for (const p of this.players.values()) {
      if (p.joinedAtQ === this.qIndex) continue;
      p.lastResult = {
        t: 'reveal',
        gotIt: p.lastGotIt,
        answered: p.choice !== null,
        points: p.lastPts,
        score: p.score,
        streak: p.streak,
        rank: ranked.indexOf(p) + 1,
        total: ranked.length,
      };
      safeSend(p.conn, p.lastResult);
    }

    /* host reveal screen: histogram + correct answers */
    const counts = q.answers.map((_, k) => [...this.players.values()].filter(p => p.choice === k).length);
    const max = Math.max(1, ...counts);
    $('#hr-text').textContent = q.text;
    $('#hr-histo').innerHTML = counts.map((c, k) => `
      <div class="bar-wrap">
        <span class="bar-count">${c}</span>
        <div class="bar c${k}" style="height:${Math.round(120 * c / max) + 6}px"></div>
        <span class="bar-shape">${SHAPES[k]}${correctSet.has(k) ? ' ✓' : ''}</span>
      </div>`).join('');
    $('#hr-grid').innerHTML = q.answers.map((a, k) => `
      <div class="answer-tile c${k} ${correctSet.has(k) ? '' : 'faded'}">
        <span class="shape">${SHAPES[k]}</span>${esc(a.text)}
        ${correctSet.has(k) ? '<span class="mark">✓</span>' : ''}
      </div>`).join('');
    showSub('view-host', 'host-reveal');

    const last = this.qIndex === this.quiz.questions.length - 1;
    $('#hr-next').textContent = last ? 'Final results' : 'Leaderboard';
    $('#hr-next').onclick = () => last ? this.showPodium() : this.showScoreboard();
  }

  ranking() {
    return [...this.players.values()].sort((a, b) => b.score - a.score);
  }

  showScoreboard() {
    if (this.phase !== 'reveal') return;
    this.phase = 'board';
    const ranked = this.ranking().slice(0, 5);
    $('#hb-rows').innerHTML = ranked.map((p, i) => `
      <div class="board-row ${i === 0 ? 'gold' : ''}">
        <span class="rank">${i + 1}</span><span class="name">${esc(p.name)}</span>
        <span class="pts">${p.score}</span>
      </div>`).join('');
    showSub('view-host', 'host-board');
    $('#hb-next').onclick = () => this.startQuestion(this.qIndex + 1);
  }

  showPodium() {
    if (this.phase !== 'reveal') return;
    this.phase = 'end';
    const ranked = this.ranking();
    for (const p of ranked) {
      safeSend(p.conn, {
        t: 'end', rank: ranked.indexOf(p) + 1, total: ranked.length, score: p.score,
      });
    }
    const step = (p, cls, place) => p ? `
      <div class="step ${cls}">
        <span class="p-name">${esc(p.name)}</span>
        <span class="p-pts">${p.score}</span>
        <div class="block">${place}</div>
      </div>` : '';
    $('#hp-podium').innerHTML =
      step(ranked[1], 's2', '2') + step(ranked[0], 's1', '1') + step(ranked[2], 's3', '3');
    $('#hp-rest').innerHTML = ranked.slice(3).map((p, i) => `
      <div class="board-row">
        <span class="rank">${i + 4}</span><span class="name">${esc(p.name)}</span>
        <span class="pts">${p.score}</span>
      </div>`).join('');
    showSub('view-host', 'host-podium');
    $('#hp-again').onclick = () => {
      if (this.phase !== 'end') return;
      for (const p of this.players.values()) { p.score = 0; p.streak = 0; p.joinedAtQ = -1; p.choice = null; p.lastResult = null; }
      this.round++;
      this.qIndex = -1;
      this.renderLobby();
      this.broadcast({ t: 'lobby' });
    };
  }

  destroy() {
    this.destroyed = true;
    clearInterval(this.ticker);
    clearTimeout(this.openTimer);
    clearTimeout(this.reconnectTimer);
    for (const state of this.connections.values()) clearTimeout(state.timer);
    this.connections.clear();
    this.setStatus('');
    if (this.peer) this.peer.destroy();
  }
}
