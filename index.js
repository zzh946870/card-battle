/**
 * 3 人联机抽卡战斗 · 服务器入口（服务器权威）
 * - HTTP 静态托管 public/
 * - WebSocket 消息：客户端只发操作意图，状态由引擎计算
 * - 断线保留席位与完整状态，重连恢复；日志落盘支持复盘
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { Room } = require('./engine');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = __dirname;
const LOG_DIR = path.join(__dirname, 'logs');
const NO_FILE_LOG = process.env.NO_FILE_LOG === '1';
try { if (!NO_FILE_LOG && !fs.existsSync(LOG_DIR)) fs.mkdirSync(LOG_DIR, { recursive: true }); } catch { /* 只读磁盘则跳过文件日志 */ }

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
};

// 单房间（固定 3 人）；种子来自启动参数，便于复盘复现
const seed = (Number(process.env.SEED) >>> 0) || Math.floor(Math.random() * 0xffffffff);
const room = new Room('room-1', seed);

const sockets = new Map(); // playerId -> ws

room.hooks.broadcast = (msg) => {
  for (const [id, ws] of sockets) {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
  }
};
room.hooks.send = (playerId, msg) => {
  const ws = sockets.get(playerId);
  if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(msg));
};
room.hooks.log = (entry) => {
  if (NO_FILE_LOG) return;
  try {
    fs.appendFileSync(path.join(LOG_DIR, 'battle.log'), JSON.stringify(entry) + '\n');
  } catch { /* 磁盘只读/超时不影响对局 */ }
};

const server = http.createServer((req, res) => {
  const url = decodeURIComponent(req.url.split('?')[0]);
  if (url === '/healthz') { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end('ok'); }
  if (url === '/logs.json') {
    const file = path.join(LOG_DIR, 'battle.log');
    const lines = fs.existsSync(file) ? fs.readFileSync(file, 'utf-8').trim().split('\n').filter(Boolean) : [];
    res.setHeader('Content-Type', MIME['.json']);
    return res.end(JSON.stringify(lines.map(l => JSON.parse(l))));
  }
  let filePath = url === '/' ? '/index.html' : url;
  const abs = path.join(PUBLIC_DIR, filePath);
  if (!abs.startsWith(PUBLIC_DIR) || !fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
    res.writeHead(404); return res.end('404');
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(abs)] || 'application/octet-stream' });
  fs.createReadStream(abs).pipe(res);
});

const wss = new WebSocketServer({ server });

function reply(ws, msg) { ws.send(JSON.stringify(msg)); }

wss.on('connection', (ws) => {
  let playerId = null;

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    if (msg.act === 'join') {
      // 上一局已结束：新玩家入场时清空状态开新局
      if (room.finished) room.reset();
      // 重连：携带上次 playerId；新客户端由引擎分配席位
      playerId = msg.playerId || ('p' + Math.random().toString(36).slice(2, 8));
      const r = room.connect(playerId, msg.name);
      if (!r.ok) { reply(ws, { type: 'error', reason: r.reason }); return; }
      sockets.set(playerId, ws);
      reply(ws, { type: 'joined', playerId, seed: room.seed });
      room.hooks.send(playerId, { type: 'state', state: room.snapshotFor(playerId) });
      return;
    }

    if (!playerId) return;
    const p = room.player(playerId);
    if (!p) return;

    let res;
    switch (msg.act) {
      case 'pick':       res = room.chooseCharacter(playerId, msg.charId); break;
      case 'draw':       res = room.choosePool(playerId, msg.pool); break;
      case 'star':       res = room.starChoose(playerId, msg.defId); break;
      case 'redraw':     res = room.redraw(playerId); break;
      case 'discard':    res = room.chooseDiscard(playerId, msg.uids || []); break;
      case 'hideDef':    res = room.hideDefense(playerId, msg.cardUid, msg.targetId); break;
      case 'cancelDef':  res = room.cancelDefense(playerId, msg.targetId); break;
      case 'hideSpec':   res = room.hideSpecial(playerId, msg.cardUid, msg.targetId); break;
      case 'cancelSpec': res = room.cancelSpecial(playerId); break;
      case 'pass':       res = room.pass(playerId); break;
      case 'attack':     res = room.playAttack(playerId, msg.cardUid, msg.targetId); break;
      case 'special':    res = room.playSpecialNow(playerId, msg.cardUid, msg.targetId); break;
      case 'penman':     res = room.penmanChoose(playerId, msg.pool); break;
      case 'exploreView':  res = room.exploreView(playerId, msg.targetId); break;
      case 'exploreSeal':  res = room.exploreSeal(playerId, msg.targetId, msg.cardUid); break;
      case 'transformOffer': res = room.transformOffer(playerId, msg.cardUid, msg.targetId); break;
      case 'transformPick':   res = room.transformPick(playerId, msg.defId); break;
      default: res = { ok: false, reason: '未知指令' };
    }
    if (res && res.ok === false) reply(ws, { type: 'error', reason: res.reason });
    room.hooks.send(playerId, { type: 'state', state: room.snapshotFor(playerId) });
  });

  ws.on('close', () => {
    if (playerId) {
      room.disconnect(playerId);
      // 断线保留席位；不立即移除，等待重连
    }
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`三人群战服务器已启动: http://0.0.0.0:${PORT}  seed=${room.seed}`);
});
