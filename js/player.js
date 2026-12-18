'use strict';

/* Connection state belongs to this tab. The private resume token is held in
   memory, not localStorage, URLs, analytics or the host's public lobby. */
const player = {
  peer: null, conn: null, name: '', pin: '', token: null, qIndex: -1, round: 0,
  ticker: null, timeout: null, deadline: 0, pending: false, gameOver: false,
  joining: false, connected: false, answerTimeout: null,
};

function closePlayerTransport() {
  clearInterval(player.ticker);
  clearTimeout(player.timeout);
  clearTimeout(player.answerTimeout);
  const peer = player.peer;
  player.peer = null; // ignore events from obsolete connections
  player.conn = null;
  player.joining = false;
  player.connected = false;
  player.pending = false;
  if (peer) peer.destroy();
}

function playerTeardown() {
  closePlayerTransport();
  player.token = null;
  player.pin = '';
  player.gameOver = false;
  player.qIndex = -1;
  player.round = 0;
  $('#p-join').disabled = false;
  $('#p-join').textContent = 'Join!';
  $('#view-play').querySelectorAll('.psub').forEach(s => s.classList.remove('active'));
}

function playerShowJoinForm(pin) {
  playerTeardown();
  showSub('view-play', 'play-join');
  $('#p-pin').value = (pin || '').replace(/\D/g, '').slice(0, 6);
  $('#p-join-err').textContent = '';
  setCleanup(playerTeardown);
  ($('#p-pin').value ? $('#p-name') : $('#p-pin')).focus();
}

function playerJoin() {
  if (player.joining || player.connected) return;
  const pin = $('#p-pin').value.replace(/\D/g, '');
  const name = $('#p-name').value.trim().slice(0, 20);
  const errEl = $('#p-join-err');
  if (pin.length !== 6) { errEl.textContent = 'The game PIN is 6 digits.'; return; }
  if (!name) { errEl.textContent = 'Choose a nickname.'; return; }
  player.token = null;
  player.pin = pin;
  player.name = name;
  connectPlayer(false);
}

function showPlayerDrop(message, canRetry) {
  closePlayerTransport();
  $('#pd-msg').textContent = message;
  $('#p-reconnect').hidden = !canRetry;
  showSub('view-play', 'play-dropped');
}

function connectPlayer(resume) {
  if (player.joining || player.connected || (resume && !player.token)) return;
  closePlayerTransport();
  player.joining = true;
  player.gameOver = false;
  showSub('view-play', 'play-join');
  $('#p-join').disabled = true;
  $('#p-join').textContent = resume ? 'Reconnecting…' : 'Connecting…';
  $('#p-join-err').textContent = '';
  $('#p-pin').value = player.pin;
  $('#p-name').value = player.name;
  let peer;
  const fail = (message, invalidResume = false) => {
    closePlayerTransport();
    if (invalidResume) player.token = null;
    if (resume && player.token) {
      showPlayerDrop(message, true);
    } else {
      showSub('view-play', 'play-join');
      $('#p-join').disabled = false;
      $('#p-join').textContent = 'Join!';
      $('#p-join-err').textContent = message;
    }
  };
  try { peer = new Peer({ debug: 1 }); }
  catch { fail('Unable to start a connection. Please retry.'); return; }
  player.peer = peer;
  const active = () => player.peer === peer;
  player.timeout = setTimeout(() => {
    if (active() && player.joining) fail('Connection timed out. Check the PIN and internet connection, then retry.');
  }, CONNECT_TIMEOUT_MS);
  peer.on('open', () => {
    if (!active() || player.conn) return;
    let conn;
    try { conn = peer.connect(PEER_PREFIX + player.pin, { reliable: true }); }
    catch { fail('Unable to connect to the room. Please retry.'); return; }
    player.conn = conn;
    const current = () => active() && player.conn === conn;
    conn.on('open', () => {
      if (!current()) return;
      if (!safeSend(conn, { t: 'join', name: player.name, ...(resume ? { token: player.token } : {}) })) {
        fail('Could not send the join request. Please retry.');
      }
    });
    conn.on('data', d => {
      if (!current() || !isRecord(d)) return;
      if (d.t === 'resume-invalid') { fail('The previous session has ended. Join again as a new player.', true); return; }
      if (d.t === 'kick' && player.joining) { fail(typeof d.reason === 'string' ? d.reason : 'Unable to join.', true); return; }
      if (d.t === 'welcome' && player.joining) {
        if (typeof d.token !== 'string' || !/^[0-9a-f]{48}$/.test(d.token) || typeof d.name !== 'string') {
          fail('The room is running an incompatible version. Reload both devices.', true); return;
        }
        clearTimeout(player.timeout);
        player.joining = false;
        player.connected = true;
        player.token = d.token;
        player.name = d.name;
        $('#p-join').disabled = false;
        $('#p-join').textContent = 'Join!';
      }
      if (player.connected) playerOnMessage(d);
    });
    const lost = () => {
      if (!current()) return;
      if (player.joining) fail('Connection closed before joining. Please retry.');
      else showPlayerDrop('Connection lost. Reconnect in this tab to recover your score while the host room is open.', !!player.token);
    };
    conn.on('close', lost);
    conn.on('error', lost);
  });
  peer.on('error', err => {
    if (!active()) return;
    if (player.joining) fail(err.type === 'peer-unavailable' ? 'Game not found — check the PIN.' : 'Connection failed. Check your internet connection and retry.');
    else if (!player.conn?.open && !player.gameOver) showPlayerDrop('Connection interrupted. Reconnect to continue.', !!player.token);
  });
  peer.on('disconnected', () => {
    if (!active()) return;
    // Signaling is not required for an already open WebRTC data channel.
    if (!player.conn?.open && !player.joining && !player.gameOver) showPlayerDrop('Connection interrupted. Reconnect to continue.', !!player.token);
  });
}

function playerWait(inGame = false) {
  clearInterval(player.ticker);
  clearTimeout(player.answerTimeout);
  player.pending = false;
  player.gameOver = false;
  $('#pw-name').textContent = player.name;
  $('#play-wait .muted').textContent = inGame
    ? 'Game in progress — wait for the next question.'
    : 'Waiting for the host to start…';
  showSub('view-play', 'play-wait');
}

function playerOnMessage(d) {
  switch (d.t) {
    case 'welcome':
      playerWait(d.inGame === true);
      break;
    case 'lobby':
      player.qIndex = -1;
      playerWait();
      break;
    case 'q': {
      clearTimeout(player.answerTimeout);
      if (!Number.isInteger(d.round) || !Number.isInteger(d.i) || !Number.isInteger(d.n) ||
          d.i < 0 || d.i >= d.n || typeof d.text !== 'string' ||
          !Array.isArray(d.answers) || d.answers.length < 2 || d.answers.length > 4 ||
          d.answers.some(a => typeof a !== 'string') ||
          !Number.isFinite(d.remainingMs) || d.remainingMs < 0 || d.remainingMs > 90000) return;
      player.qIndex = d.i;
      player.round = d.round;
      player.gameOver = false;
      player.pending = false;
      $('#pq-progress').textContent = (d.i + 1) + ' / ' + d.n;
      $('#pq-text').textContent = d.text;
      $('#pq-grid').innerHTML = d.answers.map((a, k) =>
        '<button type="button" class="answer-tile c' + k + '" data-c="' + k + '">' +
        '<span class="shape" aria-hidden="true">' + SHAPES[k] + '</span><span class="atext">' + esc(a) + '</span></button>').join('');
      player.deadline = nowMs() + d.remainingMs;
      clearInterval(player.ticker);
      const tick = () => {
        const left = Math.max(0, Math.ceil((player.deadline - nowMs()) / 1000));
        $('#pq-timer').textContent = left;
        if (left <= 0) {
          clearInterval(player.ticker);
          $('#pq-grid').querySelectorAll('button').forEach(b => b.disabled = true);
        }
      };
      player.ticker = setInterval(tick, 100);
      tick();
      showSub('view-play', 'play-question');
      break;
    }
    case 'accepted':
      clearTimeout(player.answerTimeout);
      if (!Number.isInteger(d.i) || !Number.isInteger(d.round)) return;
      player.round = d.round;
      player.qIndex = d.i;
      player.pending = false;
      clearInterval(player.ticker);
      $('#pa-message').textContent = 'Answer locked in!';
      showSub('view-play', 'play-answered');
      break;
    case 'reveal': {
      clearTimeout(player.answerTimeout);
      clearInterval(player.ticker);
      player.pending = false;
      const box = $('#play-result');
      box.classList.remove('good', 'bad');
      box.classList.add(d.gotIt ? 'good' : 'bad');
      $('#pr-verdict').textContent = d.gotIt ? 'Correct! ✔' : (d.answered ? 'Wrong ✘' : 'Too slow ⌛');
      $('#pr-points').textContent = '+' + d.points;
      $('#pr-streak').textContent = d.streak >= 2 ? '🔥 Answer streak: ' + d.streak : '';
      $('#pr-rank').textContent = 'You’re in ' + ordinal(d.rank) + ' place of ' + d.total;
      showSub('view-play', 'play-result');
      break;
    }
    case 'end': {
      clearTimeout(player.answerTimeout);
      clearInterval(player.ticker);
      player.gameOver = true;
      const medal = d.rank === 1 ? '🥇' : d.rank === 2 ? '🥈' : d.rank === 3 ? '🥉' : '🎉';
      $('#pe-medal').textContent = medal;
      $('#pe-rank').textContent = ordinal(d.rank) + ' place, ' + player.name + '!';
      $('#pe-score').textContent = 'Final score: ' + d.score + ' points';
      showSub('view-play', 'play-end');
      break;
    }
    case 'kick':
      player.token = null;
      player.gameOver = true;
      showPlayerDrop(typeof d.reason === 'string' ? d.reason : 'You were removed from the game.', false);
      break;
  }
}

function initPlayerEvents() {
  $('#p-join').addEventListener('click', playerJoin);
  $('#p-name').addEventListener('keydown', e => { if (e.key === 'Enter') playerJoin(); });
  $('#p-pin').addEventListener('keydown', e => { if (e.key === 'Enter') $('#p-name').focus(); });
  $('#p-reconnect').addEventListener('click', () => connectPlayer(true));
  $('#p-cancel').addEventListener('click', () => { location.hash = ''; });
  $('#pq-grid').addEventListener('click', e => {
    const btn = e.target.closest('button[data-c]');
    if (!btn || btn.disabled || !player.connected || player.pending || nowMs() >= player.deadline) return;
    player.pending = true;
    $('#pq-grid').querySelectorAll('button').forEach(b => b.disabled = true);
    $('#pa-message').textContent = 'Submitting answer…';
    showSub('view-play', 'play-answered');
    player.answerTimeout = setTimeout(() => {
      if (player.pending) showPlayerDrop('The answer was not confirmed. Reconnect to check your score.', !!player.token);
    }, CONNECT_TIMEOUT_MS);
    if (!safeSend(player.conn, { t: 'a', round: player.round, i: player.qIndex, c: +btn.dataset.c })) {
      showPlayerDrop('Your answer could not be confirmed. Reconnect to continue.', !!player.token);
    }
  });
}
