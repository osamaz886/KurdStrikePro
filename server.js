// KurdStrike Pro - Wi-Fi multiplayer server (no dependencies).
// Run:  node server.js        (Node 16+, works in Termux too)
// Then on every phone/PC on the same Wi-Fi open  http://<this-device-ip>:3000
// or type that address inside the app (Wi-Fi menu).
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');

const PORT = process.env.PORT || 3000;
const KILL_LIMIT = 15;
const MAX_PLAYERS = 10;
const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';

const server = http.createServer((req, res) => {
  const f = path.join(__dirname, 'index.html');
  if (req.url === '/' || req.url.startsWith('/index.html') || req.url.startsWith('/?')) {
    fs.readFile(f, (err, data) => {
      if (err) { res.writeHead(404); res.end('index.html not found next to server.js'); return; }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(data);
    });
  } else { res.writeHead(404); res.end('Not found'); }
});

/* ---------- minimal WebSocket (RFC 6455) ---------- */
function wsSend(sock, obj) {
  if (!sock || sock.destroyed || !sock.writable) return;
  const payload = Buffer.from(JSON.stringify(obj));
  const n = payload.length;
  let head;
  if (n < 126) head = Buffer.from([0x81, n]);
  else if (n < 65536) { head = Buffer.alloc(4); head[0] = 0x81; head[1] = 126; head.writeUInt16BE(n, 2); }
  else { head = Buffer.alloc(10); head[0] = 0x81; head[1] = 127; head.writeUInt32BE(0, 2); head.writeUInt32BE(n, 6); }
  try { sock.write(Buffer.concat([head, payload])); } catch (e) { /* ignore */ }
}

function attachParser(sock, onText, onClose) {
  let buf = Buffer.alloc(0);
  let fragments = [];
  sock.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      if (buf.length < 2) return;
      const fin = (buf[0] & 0x80) !== 0;
      const op = buf[0] & 0x0f;
      const masked = (buf[1] & 0x80) !== 0;
      let len = buf[1] & 0x7f;
      let off = 2;
      if (len === 126) { if (buf.length < 4) return; len = buf.readUInt16BE(2); off = 4; }
      else if (len === 127) { if (buf.length < 10) return; len = buf.readUInt32BE(6); off = 10; }
      if (len > 1 << 20) { sock.destroy(); return; }
      const need = off + (masked ? 4 : 0) + len;
      if (buf.length < need) return;
      let payload = buf.slice(off + (masked ? 4 : 0), need);
      if (masked) {
        const mask = buf.slice(off, off + 4);
        payload = Buffer.from(payload);
        for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      }
      buf = buf.slice(need);
      if (op === 8) { sock.end(); return; }
      if (op === 9) { // ping -> pong
        const pong = Buffer.concat([Buffer.from([0x8a, payload.length]), payload]);
        try { sock.write(pong); } catch (e) { /* ignore */ }
        continue;
      }
      if (op === 1 || op === 0 || op === 2) {
        fragments.push(payload);
        if (fin) { const text = Buffer.concat(fragments).toString('utf8'); fragments = []; onText(text); }
      }
    }
  });
  sock.on('close', onClose);
  sock.on('error', () => {});
}

/* ---------- rooms ---------- */
const rooms = new Map();
let nextId = 1;

function listOf(room) {
  return [...room.players.values()].map((p) => ({ id: p.id, name: p.name, team: p.team, k: p.k, d: p.d }));
}
function broadcast(room, obj, exceptId) {
  for (const p of room.players.values()) if (p.id !== exceptId) wsSend(p.sock, obj);
}
function resetRoom(room) {
  room.score = { A: 0, B: 0 };
  room.over = false;
  for (const p of room.players.values()) { p.k = 0; p.d = 0; }
  broadcast(room, { t: 'reset', players: listOf(room), score: room.score });
}

server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || !req.url.startsWith('/ws')) { sock.destroy(); return; }
  const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + accept + '\r\n\r\n');
  sock.setNoDelay(true);

  let me = null, room = null;

  attachParser(sock, (text) => {
    let m;
    try { m = JSON.parse(text); } catch (e) { return; }
    if (m.t === 'join') {
      if (me) return;
      const code = String(m.room || '1111').slice(0, 12);
      room = rooms.get(code);
      if (!room) { room = { code, players: new Map(), score: { A: 0, B: 0 }, over: false }; rooms.set(code, room); }
      if (room.players.size >= MAX_PLAYERS) { wsSend(sock, { t: 'full' }); sock.end(); return; }
      let a = 0, b = 0;
      for (const p of room.players.values()) p.team === 'A' ? a++ : b++;
      me = { id: nextId++, name: String(m.name || 'یاریزان').slice(0, 16), team: a <= b ? 'A' : 'B', k: 0, d: 0, sock };
      room.players.set(me.id, me);
      wsSend(sock, { t: 'welcome', id: me.id, team: me.team, room: room.code, players: listOf(room), score: room.score, limit: KILL_LIMIT });
      broadcast(room, { t: 'players', players: listOf(room) }, me.id);
      console.log(`[${room.code}] + ${me.name} (team ${me.team}) -> ${room.players.size} players`);
      return;
    }
    if (!me || !room) return;
    if (m.t === 'st') {
      broadcast(room, { t: 'st', id: me.id, x: m.x, y: m.y, a: m.a, hp: m.hp, al: m.al, w: m.w }, me.id);
    } else if (m.t === 'shot') {
      broadcast(room, { t: 'shot', id: me.id, w: m.w }, me.id);
    } else if (m.t === 'hit') {
      const target = room.players.get(m.to);
      const d = Math.max(0, Math.min(120, Number(m.d) || 0));
      if (target && target.team !== me.team && !room.over) wsSend(target.sock, { t: 'hit', from: me.id, d });
    } else if (m.t === 'die') {
      if (room.over) return;
      me.d++;
      const killer = room.players.get(m.by);
      if (killer && killer.id !== me.id && killer.team !== me.team) { killer.k++; room.score[killer.team]++; }
      broadcast(room, { t: 'kill', killer: killer ? killer.id : 0, victim: me.id, score: room.score, players: listOf(room) });
      if (room.score.A >= KILL_LIMIT || room.score.B >= KILL_LIMIT) {
        room.over = true;
        broadcast(room, { t: 'end', winner: room.score.A >= KILL_LIMIT ? 'A' : 'B', score: room.score, players: listOf(room) });
        setTimeout(() => { if (rooms.get(room.code) === room) resetRoom(room); }, 8000);
      }
    }
  }, () => {
    if (me && room) {
      room.players.delete(me.id);
      console.log(`[${room.code}] - ${me.name} -> ${room.players.size} players`);
      if (room.players.size === 0) rooms.delete(room.code);
      else broadcast(room, { t: 'players', players: listOf(room) });
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('KurdStrike Pro server is running. Open one of these on every device (same Wi-Fi):');
  for (const list of Object.values(os.networkInterfaces()))
    for (const i of list || []) if (i.family === 'IPv4' && !i.internal) console.log('   http://' + i.address + ':' + PORT);
  console.log('   (inside the app type just the address, e.g. ' + '192.168.1.5:' + PORT + ')');
});
