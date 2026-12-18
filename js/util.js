'use strict';

// Versioned rooms isolate this protocol from the upstream demo and old clients.
const PEER_PREFIX = 'quiznight-v2-' + location.host.replace(/[^a-zA-Z0-9-]/g, '-') + '-';
const CONNECT_TIMEOUT_MS = 15000;
const nowMs = () => performance.now();

function roomPin() {
  const bytes = new Uint32Array(1);
  crypto.getRandomValues(bytes);
  return String(100000 + (bytes[0] % 900000));
}

function sessionToken() {
  return Array.from(crypto.getRandomValues(new Uint8Array(24)), b => b.toString(16).padStart(2, '0')).join('');
}

function safeSend(conn, message) {
  if (!conn || !conn.open) return false;
  try { conn.send(message); return true; }
  catch { try { conn.close(); } catch {} return false; }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
// Lettered answers distinguish this interface without relying only on colour.
const SHAPES = ['A', 'B', 'C', 'D'];

const $ = sel => document.querySelector(sel);

function esc(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}

function uid() {
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
}

function showView(id) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === id));
  window.scrollTo(0, 0);
}

function showSub(root, id) {
  document.querySelectorAll(`#${root} > div`).forEach(v => v.classList.toggle('active', v.id === id));
  window.scrollTo(0, 0);
}

function ordinal(n) {
  const s = ['th', 'st', 'nd', 'rd'], v = n % 100;
  return n + (s[(v - 20) % 10] || s[v] || s[0]);
}

function joinUrl(pin) {
  return location.origin + location.pathname + '#join/' + pin;
}
