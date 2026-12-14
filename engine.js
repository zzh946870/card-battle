/**
 * 服务器权威游戏引擎
 * 状态机：lobby → pick → deal → draw → hidden → action → settle → 下一大回合 / over
 * 所有随机由房间种子派生；隐藏信息不下发非授权客户端。
 */
'use strict';

const {
  CHARACTERS, ATTACK_POOL, DEFENSE_POOL, SPECIAL_POOL,
  HAND_LIMIT, HIDDEN_WINDOW_MS, DRAW_WINDOW_MS, ACTION_WINDOW_MS,
  SPECIAL_OPEN_EVERY, MAX_SPECIAL_DRAWS, TOTAL_SEATS,
  cardById, poolById,
} = require('./data');
const { Rng } = require('./rng');

let UID = 1;
const nextUid = () => 'c' + (UID++);

const DRAW_TIMEOUT_MS = DRAW_WINDOW_MS;
const ACTION_TIMEOUT_MS = ACTION_WINDOW_MS;

function makeCard(defId) {
  const def = cardById(defId);
  return { uid: nextUid(), def };
}

class Room {
  constructor(roomId, seed) {
    this.roomId = roomId;
    this.rng = new Rng(seed);
    this.seed = seed >>> 0;
    this.phase = 'lobby'; // lobby | pick | draw | hidden | action | settle | over
    this.roundNo = 0;
    this.players = [];
    this.order = [];
    this.actionIdx = 0;
    this.forbidHealRounds = 0; // 九天揽月场地禁疗（来源死亡仍持续）
    this.forbidHealBy = null;
    this.logs = [];
    this.pending = {}; // 等待玩家选择的临时状态: playerId -> obj
    this.timers = [];
    this.nextSeat = 0;
    this.winner = null;
    this.finished = false;
    this.deadline = 0;
    // 外部注入：broadcast / send / onClose
    this.hooks = { broadcast: () => {}, send: () => {}, log: () => {} };
  }

  /** 一局结束后清空状态，开新局（保留外部 hooks） */
  reset() {
    this.clearTimers();
    const hooks = this.hooks;
    this.rng = new Rng((Math.random() * 0xffffffff) >>> 0);
    this.seed = this.rng.seed;
    this.phase = 'lobby';
    this.roundNo = 0;
    this.players = [];
    this.order = [];
    this.actionIdx = 0;
    this.forbidHealRounds = 0;
    this.forbidHealBy = null;
    this.logs = [];
    this.pending = {};
    this.timers = [];
    this.winner = null;
    this.finished = false;
    this.deadline = 0;
    this.hooks = hooks;
  }

  // ---------- 基础工具 ----------
  player(id) { return this.players.find(p => p.id === id); }
  alivePlayers() { return this.players.filter(p => p.alive); }
  aliveExcept(id) { return this.players.filter(p => p.alive && p.id !== id); }

  now() { return Date.now(); }

  addLog(entry) {
    const e = { t: this.now(), round: this.roundNo, seed: this.rng.calls, ...entry };
    this.logs.push(e);
    this.hooks.log(e);
  }

  setTimeout(fn, ms) {
    const t = setTimeout(() => { this.timers = this.timers.filter(x => x !== t); fn(); }, ms);
    this.timers.push(t);
    return t;
  }

  clearTimers() { this.timers.forEach(clearTimeout); this.timers = []; }

  // ---------- 连接 / 席位 ----------
  connect(playerId, name) {
    let p = this.player(playerId);
    if (!p) {
      if (this.players.length >= TOTAL_SEATS) return { ok: false, reason: '房间已满 3 人' };
      p = this._newPlayer(playerId, name || ('玩家' + (this.players.length + 1)));
      this.players.push(p);
    }
    p.disconnected = false;
    this.addLog({ player: p.id, type: 'connect', detail: p.name });
    if (this.players.length === TOTAL_SEATS && this.phase === 'lobby') {
      this.phase = 'pick';
      this.addLog({ type: 'phase', detail: '3 人满员，进入选角阶段' });
    }
    this._pushState();
    return { ok: true, playerId: p.id };
  }

  _newPlayer(id, name) {
    return {
      id, name, character: null,
      alive: true, hp: 0, maxHp: 0,
      hand: [], defSlot: null, specSlot: null,
      specialDraws: 0, sealed: {}, // uid -> 回合数（宇航员封印）
      exploreRound: -1, exploreUses: 0,
      transformRound: -1, transformUses: 0,
      starUsedRound: -1, redrawUsedRound: -1, redrawCharges: 3,
      gogogoRounds: 0, gogogoHeal: 0,
      beishui: false, bawangRounds: 0,
      pingfen: false, xianzhe: false,
      liangbaiMark: null, // { by, roundsLeft } 被谁标记
      pendingRevive: false,
      disconnected: false,
      acted: false, drew: false,
      needsDiscard: 0,
    };
  }

  disconnect(playerId) {
    const p = this.player(playerId);
    if (!p) return;
    p.disconnected = true;
    this.addLog({ player: p.id, type: 'disconnect', detail: p.name + ' 断线，状态保留等待重连' });
  }

  // ---------- 选角 ----------
  chooseCharacter(playerId, charId) {
    const p = this.player(playerId);
    if (!p || this.phase !== 'pick') return { ok: false, reason: '当前不可选角' };
    const c = CHARACTERS[charId];
    if (!c) return { ok: false, reason: '角色不存在' };
    const duplicated = this.players.some(x => x.character === charId);
    if (duplicated) return { ok: false, reason: '角色不可重复' };
    p.character = charId;
    p.maxHp = c.hp; p.hp = c.hp;
    this.addLog({ player: p.id, type: 'pick', target: charId, detail: c.name });
    if (this.players.every(x => x.character)) {
      this._dealOpening();
    }
    return { ok: true };
  }

  _dealOpening() {
    // 开局固定手牌：1 攻击 + 1 防御；不触发哲学家特性，不占用第 1 大回合抽卡
    for (const p of this.players) {
      const a = makeCard(this.rng.pick(ATTACK_POOL).id);
      const d = makeCard(this.rng.pick(DEFENSE_POOL).id);
      p.hand.push(a, d);
      this.addLog({ player: p.id, type: 'opening', detail: '开局固定手牌：' + a.def.name + ' / ' + d.def.name });
    }
    this.phase = 'draw';
    this._startRound();
  }

  // ---------- 大回合流程 ----------
  _startRound() {
    this.roundNo += 1;
    const r = this.roundNo;
    for (const p of this.alivePlayers()) {
      p.acted = false; p.drew = false; p.pingfen = false;
      p.sealed = {};
      // 鲸鱼王·回潮：每大回合开始 +1（受禁疗限制）
      if (p.character === 'whale_king') this._heal(p, 1, '回潮');
      // 鲸鱼王·天躯：第 2、4、6…大回合上限 +2
      if (p.character === 'whale_king' && r % 2 === 0) {
        p.maxHp += 2; p.hp += 2;
        this.addLog({ player: p.id, type: 'trait', detail: '天躯：血量上限 +2' });
      }
    }
    this.phase = 'draw';
    this.pending = {};
    this.addLog({ type: 'phase', detail: '第 ' + r + ' 大回合开始' });

    // 抽卡阶段超时：未抽卡者随机攻/防池抽 1
    this.deadline = this.now() + DRAW_TIMEOUT_MS;
    this.setTimeout(() => this._drawTimeout(), DRAW_TIMEOUT_MS);
    this._pushState();
  }

  specialOpen() { return this.roundNo % SPECIAL_OPEN_EVERY === 0; }

  // ---------- 抽卡 ----------
  choosePool(playerId, pool) {
    const p = this.player(playerId);
    if (!p || !p.alive || this.phase !== 'draw' || p.drew) return { ok: false, reason: '当前不可抽卡' };
    if (pool !== 'attack' && pool !== 'defense' && pool !== 'special') return { ok: false, reason: '无效卡池' };
    if (this.roundNo === 1 && pool === 'special') return { ok: false, reason: '第 1 大回合不能选特殊池' };
    if (!this.specialOpen() && pool === 'special') return { ok: false, reason: '特殊池本回合未开放' };
    if (pool === 'special') {
      if (p.specialDraws >= MAX_SPECIAL_DRAWS) return { ok: false, reason: '每局最多从特殊池抽 2 张' };
      p.specialDraws += 1;
      const card = makeCard(this._weightedDraw('special', false).id);
      p.hand.push(card);
      p.drew = true;
      this.addLog({ player: p.id, type: 'draw', target: 'special', detail: card.def.name });
      this._afterDraw(p);
      return { ok: true };
    }

    const isPhil = p.character === 'philosopher';
    // 哲学家·观星：每大回合首次从攻/防池抽卡时，抽 2 张选 1
    if (isPhil && p.starUsedRound !== this.roundNo) {
      const c1 = this._weightedDraw(pool, true);
      const c2 = this._weightedDraw(pool, true);
      this.pending[playerId] = { kind: 'star', pool, candidates: [c1.id, c2.id] };
      this.hooks.send(playerId, { type: 'star_offers', pool, candidates: [c1, c2] });
      this.addLog({ player: p.id, type: 'star', detail: '观星展示 2 张待选' });
      return { ok: true, waiting: 'star' };
    }
    const def = this._weightedDraw(pool, isPhil);
    const card = makeCard(def.id);
    p.hand.push(card);
    p.drew = true;
    this.addLog({ player: p.id, type: 'draw', target: pool, detail: card.def.name });
    this._afterDraw(p);
    return { ok: true };
  }

  starChoose(playerId, defId) {
    const p = this.player(playerId);
    const pend = this.pending[playerId];
    if (!pend || pend.kind !== 'star') return { ok: false, reason: '无可选观星牌' };
    if (!pend.candidates.includes(defId)) return { ok: false, reason: '非法选择' };
    const card = makeCard(defId);
    p.hand.push(card);
    p.starUsedRound = this.roundNo;
    p.drew = true;
    delete this.pending[playerId];
    this.addLog({ player: p.id, type: 'star_pick', detail: card.def.name });
    this._afterDraw(p);
    return { ok: true };
  }

  redraw(playerId) {
    const p = this.player(playerId);
    if (p.character !== 'philosopher') return { ok: false, reason: '非哲学家' };
    if (p.redrawUsedRound === this.roundNo) return { ok: false, reason: '本回合已重抽' };
    if (p.redrawCharges <= 0) return { ok: false, reason: '重抽次数已用完' };
    const pend = this.pending[playerId];
    if (!pend || pend.kind !== 'star') return { ok: false, reason: '当前没有可重抽的观星牌' };
    const pool = pend.pool === 'defense' ? 'defense' : 'attack';
    const c1 = this._weightedDraw(pool, true);
    const c2 = this._weightedDraw(pool, true);
    pend.candidates = [c1.id, c2.id];
    p.redrawCharges -= 1; p.redrawUsedRound = this.roundNo;
    this.hooks.send(playerId, { type: 'star_offers', pool, candidates: [c1, c2] });
    this.addLog({ player: p.id, type: 'redraw', detail: '重抽观星候选' });
    return { ok: true };
  }

  _weightedDraw(pool, useInsight) {
    const table = poolById(pool);
    const total = table.reduce((s, c) => s + (useInsight ? c.weightPhil : c.weight), 0);
    let roll = this.rng.roll() * total;
    for (const c of table) {
      roll -= (useInsight ? c.weightPhil : c.weight);
      if (roll <= 0) return c;
    }
    return table[table.length - 1];
  }

  _afterDraw(p) {
    // 手牌超 6：先进入弃牌选择；超时随机弃
    if (p.hand.length > HAND_LIMIT) {
      p.needsDiscard = p.hand.length - HAND_LIMIT;
      this.hooks.send(p.id, { type: 'need_discard', count: p.needsDiscard });
      this.addLog({ player: p.id, type: 'discard_prompt', detail: '手牌超出上限，需弃 ' + p.needsDiscard + ' 张' });
    }
    this._checkDrawDone();
  }

  chooseDiscard(playerId, uids) {
    const p = this.player(playerId);
    if (!p.needsDiscard || p.needsDiscard <= 0) return { ok: false, reason: '无需弃牌' };
    const set = new Set(uids);
    if (set.size !== p.needsDiscard) return { ok: false, reason: '弃牌数量不符' };
    p.hand = p.hand.filter(c => !set.has(c.uid));
    p.needsDiscard = 0;
    this.addLog({ player: p.id, type: 'discard', detail: '弃置 ' + set.size + ' 张' });
    this._checkDrawDone();
    return { ok: true };
  }

  _drawTimeout() {
    for (const p of this.alivePlayers()) {
      if (!p.drew) {
        const pool = this.rng.pick(['attack', 'defense']);
        const def = this._weightedDraw(pool, p.character === 'philosopher');
        p.hand.push(makeCard(def.id));
        p.drew = true;
        this.addLog({ player: p.id, type: 'auto_draw', detail: '超时随机抽 ' + def.name });
      }
      if (p.hand.length > HAND_LIMIT) {
        const excess = p.hand.length - HAND_LIMIT;
        const drop = this.rng.shuffle(p.hand).slice(0, excess);
        p.hand = p.hand.filter(c => !drop.some(d => d.uid === c.uid));
        p.needsDiscard = 0;
      }
    }
    this._enterHidden();
  }

  _checkDrawDone() {
    const waiting = this.alivePlayers().some(p => !p.drew || p.needsDiscard > 0 || this.pending[p.id]);
    if (!waiting && this.phase === 'draw') this._enterHidden();
  }

  // ---------- 自由暗置窗口 ----------
  _enterHidden() {
    this.clearTimers();
    this.phase = 'hidden';
    this.deadline = this.now() + HIDDEN_WINDOW_MS;
    this.addLog({ type: 'phase', detail: '自由暗置窗口（' + Math.round(HIDDEN_WINDOW_MS / 1000) + ' 秒）' });
    this.setTimeout(() => this._enterAction(), HIDDEN_WINDOW_MS);
    this._pushState();
  }

  hideDefense(playerId, cardUid, targetId) {
    const p = this.player(playerId);
    if (!p || !p.alive || (this.phase !== 'hidden' && this.phase !== 'action')) return { ok: false, reason: '当前不可暗置防御' };
    const card = p.hand.find(c => c.uid === cardUid);
    if (!card || card.def.kind !== 'defense') return { ok: false, reason: '不是防御卡' };
    const target = this.player(targetId);
    if (!target || !target.alive) return { ok: false, reason: '目标无效' };
    if (target.defSlot) return { ok: false, reason: '目标防御槽已有暗置（只能取消）' };
    // 每大回合每人最多成功新暗置 1 张防御
    if (p.hidDefThisRound) return { ok: false, reason: '本回合已暗置过防御' };
    p.hand = p.hand.filter(c => c.uid !== cardUid);
    target.defSlot = { card, holderId: p.id };
    p.hidDefThisRound = true;
    this.addLog({ player: p.id, type: 'hide_defense', target: targetId, detail: '进行了隐藏操作' });
    this._broadcastHidden(p);
    return { ok: true };
  }

  cancelDefense(playerId, targetId) {
    const p = this.player(playerId);
    if (!p || !p.alive) return { ok: false, reason: '不可取消' };
    const target = this.player(targetId || playerId);
    if (!target || !target.defSlot) return { ok: false, reason: '无暗置防御' };
    const slot = target.defSlot;
    if (slot.holderId !== p.id) return { ok: false, reason: '只能取消自己挂出的盾' };
    if (p.hand.length >= HAND_LIMIT) return { ok: false, reason: '手牌已满 6，不能取消' };
    p.hand.push(slot.card);
    target.defSlot = null;
    this.addLog({ player: p.id, type: 'cancel_defense', target: targetId, detail: '进行了隐藏操作' });
    this._broadcastHidden(p);
    return { ok: true };
  }

  hideSpecial(playerId, cardUid, targetId) {
    const p = this.player(playerId);
    if (!p || !p.alive || this.phase !== 'action') return { ok: false, reason: '行动阶段才能暗置特殊卡' };
    const card = p.hand.find(c => c.uid === cardUid);
    if (!card || card.def.kind !== 'special') return { ok: false, reason: '不是特殊卡' };
    if (p.specSlot) return { ok: false, reason: '特殊槽已有暗置（只能取消）' };
    if (['mingdao', 'huoshui'].includes(card.def.id) && !targetId && card.def.id === 'huoshui') {
      return { ok: false, reason: '祸水东引需指定转移目标' };
    }
    p.hand = p.hand.filter(c => c.uid !== cardUid);
    p.specSlot = { card, targetId: targetId || null };
    this.addLog({ player: p.id, type: 'hide_special', detail: '进行了隐藏操作' });
    this._finishAction(p);
    return { ok: true };
  }

  cancelSpecial(playerId) {
    const p = this.player(playerId);
    if (!p || !p.specSlot) return { ok: false, reason: '无暗置特殊卡' };
    if (p.hand.length >= HAND_LIMIT) return { ok: false, reason: '手牌已满 6，不能取消' };
    p.hand.push(p.specSlot.card);
    p.specSlot = null;
    this.addLog({ player: p.id, type: 'cancel_special', detail: '进行了隐藏操作' });
    return { ok: true };
  }

  _broadcastHidden(p) {
    this.hooks.broadcast({ type: 'hidden_action', player: p.id, name: p.name });
  }

  // ---------- 行动阶段 ----------
  _enterAction() {
    this.clearTimers();
    this.phase = 'action';
    this.order = this.rng.shuffle(this.alivePlayers().map(p => p.id));
    this.actionIdx = 0;
    this.deadline = 0;
    this.addLog({ type: 'phase', detail: '行动阶段，顺序：' + this.order.join(' → ') });
    this._nextAction();
    this._pushState();
  }

  _currentActor() {
    if (this.actionIdx >= this.order.length) return null;
    return this.player(this.order[this.actionIdx]);
  }

  _nextAction() {
    // 跳过已淘汰/已行动
    while (this.actionIdx < this.order.length) {
      const p = this.player(this.order[this.actionIdx]);
      if (p && p.alive && !p.acted) break;
      this.actionIdx += 1;
    }
    const actor = this._currentActor();
    if (!actor) { this._endRound(); return; }
    this.deadline = this.now() + ACTION_TIMEOUT_MS;
    this.setTimeout(() => {
      if (!actor.acted) {
        this.addLog({ player: actor.id, type: 'auto_pass', detail: '行动超时，放弃' });
        this._finishAction(actor);
      }
    }, ACTION_TIMEOUT_MS);
    this._pushState();
  }

  _finishAction(p) {
    p.acted = true;
    this.actionIdx += 1;
    this._nextAction();
  }

  pass(playerId) {
    const p = this.player(playerId);
    if (!p || !p.alive || this.phase !== 'action') return { ok: false, reason: '当前不可放弃' };
    if (this._currentActor()?.id !== p.id) return { ok: false, reason: '尚未轮到你' };
    this.addLog({ player: p.id, type: 'pass', detail: '进行了隐藏操作' });
    this._finishAction(p);
    return { ok: true };
  }

  playAttack(playerId, cardUid, targetId) {
    const p = this.player(playerId);
    if (!p || !p.alive || this.phase !== 'action') return { ok: false, reason: '当前不可攻击' };
    if (this._currentActor()?.id !== p.id) return { ok: false, reason: '尚未轮到你' };
    const card = p.hand.find(c => c.uid === cardUid);
    if (!card || card.def.kind !== 'attack') return { ok: false, reason: '不是攻击卡' };
    const target = this.player(targetId);
    if (!target || !target.alive || target.id === p.id) return { ok: false, reason: '目标无效' };
    if (p.sealed[cardUid]) return { ok: false, reason: '该牌已被封印' };

    p.hand = p.hand.filter(c => c.uid !== cardUid);

    if (card.def.id === 'zhongyan') {
      this._selfDamage(p, 5, '终焉寂灭反噬');
      for (const t of this.aliveExcept(p.id)) this._dealSingle(p, t, 20, card.def, true);
    } else if (card.def.id === 'pingfen') {
      // 不应出现：平分春色是特殊卡
    } else if (p.pingfen) {
      this._dealSplit(p, card);
    } else {
      let gross = card.def.base + this._attackerBonus(p);
      if (p.beishui && p.hp < 10) gross *= 2;
      this._dealSingle(p, target, gross, card.def, false);
    }
    if (card.def.id === 'jiutian') {
      this.forbidHealRounds = 2;
      this.forbidHealBy = p.id;
      this.addLog({ player: p.id, type: 'field', detail: '九天揽月：2 大回合内除自身外禁疗' });
    }
    this._finishAction(p);
    return { ok: true };
  }

  playSpecialNow(playerId, cardUid, targetId) {
    const p = this.player(playerId);
    if (!p || !p.alive || this.phase !== 'action') return { ok: false, reason: '当前不可使用特殊卡' };
    if (this._currentActor()?.id !== p.id) return { ok: false, reason: '尚未轮到你' };
    const card = p.hand.find(c => c.uid === cardUid);
    if (!card || card.def.kind !== 'special') return { ok: false, reason: '不是特殊卡' };
    if (p.sealed[cardUid]) return { ok: false, reason: '该牌已被封印' };
    const res = this._resolveSpecial(p, card, targetId);
    if (res.ok) p.hand = p.hand.filter(c => c.uid !== cardUid);
    if (res.ok) this._finishAction(p);
    return res;
  }

  _attackerBonus(p) {
    let b = 0;
    if (p.character === 'lone_warrior') b += 5;
    if (p.bawangRounds > 0) b += 10;
    return b;
  }

  _selfDamage(p, n, reason) {
    p.hp = Math.max(0, p.hp - n);
    this.addLog({ player: p.id, type: 'damage', detail: reason + ' -' + n });
    this._checkDeath(p, null);
  }

  /** 单体伤害结算：返回实际伤害 */
  _dealSingle(attacker, target, raw, def, isZhongyan) {
    if (!target.alive) return 0;
    let dmg = raw;
    const isCangqiong = def && def.id === 'cangqiong';

    // 祸水东引：转移
    if (target.specSlot && target.specSlot.card.def.id === 'huoshui') {
      const options = this.aliveExcept(target.id).filter(x => x.id !== attacker.id);
      let redirect = options.find(x => x.id === target.specSlot.targetId);
      if (!redirect || !redirect.alive) redirect = options.length ? this.rng.pick(options) : null;
      if (redirect) {
        this.addLog({ player: target.id, type: 'redirect', target: redirect.id, detail: '祸水东引转移攻击' });
        target = redirect;
      } else {
        dmg = Math.max(0, dmg - 8);
        this.addLog({ player: target.id, type: 'redirect', detail: '无可转移目标，本次伤害 -8' });
      }
    }

    const log = [];
    // 1. 月光之女（防御槽）
    if (target.defSlot && target.defSlot.card.def.mode === 'dodge') {
      if (isCangqiong) {
        this._consumeDef(target, '月光之女与苍穹之下互相抵消');
        this.addLog({ player: target.id, type: 'defense', detail: '互相抵消' });
        return 0;
      }
      this._consumeDef(target, '月光之女抵挡攻击');
      this.addLog({ player: target.id, type: 'defense', detail: '月光之女抵挡攻击' });
      return 0;
    }
    // 2. 名刀·司命（特殊槽）；苍穹之下不可挡
    if (target.specSlot && target.specSlot.card.def.id === 'mingdao' && !isCangqiong) {
      target.specSlot = null;
      this.addLog({ player: target.id, type: 'special_trigger', detail: '名刀·司命抵挡伤害' });
      return 0;
    }

    let isReflect = false;
    if (!isCangqiong) {
      const slot = target.defSlot;
      if (slot) {
        const d = slot.card.def;
        const selfUse = slot.holderId === target.id;
        if (d.mode === 'plain' || d.mode === 'overflow') {
          let block = d.block + (selfUse ? (target.character === 'lone_warrior' ? 5 : 0) + (target.bawangRounds > 0 ? 10 : 0) : 0);
          const absorbed = Math.min(block, dmg);
          dmg -= absorbed;
          if (d.mode === 'overflow') {
            const overflow = block - absorbed;
            if (overflow > 0 && !this._forbidHeal(target)) this._heal(target, overflow, '恢复之盾溢出');
          }
          this._consumeDef(target, d.name + ' 抵消 ' + absorbed);
          log.push(d.name);
        } else if (d.mode === 'pct') {
          const reduce = Math.floor(dmg * d.pct);
          dmg -= reduce;
          this._consumeDef(target, d.name + ' 免伤 ' + reduce);
          log.push(d.name);
        } else if (d.mode === 'reflect') {
          isReflect = true;
          const absorbed = Math.min(d.block, dmg);
          dmg -= absorbed;
          this._consumeDef(target, d.name + ' 抵消 ' + absorbed);
          log.push(d.name);
        }
      }
    }

    dmg = Math.max(0, Math.floor(dmg));
    if (dmg > 0) {
      target.hp = Math.max(0, target.hp - dmg);
      // 时序逆流记录实际受伤（苍穹之下不计入）
      if (target.defSlot && target.defSlot.card.def.mode === 'timeflow' && !isCangqiong) {
        target.defSlot.record = (target.defSlot.record || 0) + dmg;
      }
      this.addLog({ player: target.id, type: 'damage', target: attacker.id, detail: '受到 ' + dmg + ' 伤害（' + (def ? def.name : '技能') + '）' });
      // 反刺神甲：按实际伤害 30% 返还攻击者
      if (isReflect) {
        const back = Math.floor(dmg * 0.3);
        if (back > 0) {
          attacker.hp = Math.max(0, attacker.hp - back);
          this.addLog({ player: attacker.id, type: 'reflect', detail: '反刺返还 ' + back });
        }
      }
    }
    this._checkDeath(target, attacker);
    this._checkDeath(attacker, target);
    return dmg;
  }

  _dealSplit(attacker, card) {
    const targets = this.aliveExcept(attacker.id);
    if (!targets.length) return;
    let gross = card.def.base + this._attackerBonus(attacker); // 背水不作用于分摊
    const n = targets.length;
    const base = Math.floor(gross / n);
    let rem = gross % n;
    const extra = this.rng.shuffle(targets).slice(0, rem);
    for (const t of targets) {
      const dmg = base + (extra.includes(t) ? 1 : 0);
      this._dealSingle(attacker, t, dmg, card.def, false);
    }
    attacker.pingfen = false; // 平摊仅作用于下一次单体攻击
    this.addLog({ player: attacker.id, type: 'split', detail: '平分春色 总伤害 ' + gross });
  }

  _consumeDef(target, reason) {
    if (target.defSlot) {
      this.addLog({ player: target.id, type: 'defense_consume', detail: reason });
      target.defSlot = null;
    }
  }

  _forbidHeal(target) {
    // 九天揽月：除自身外禁疗
    return this.forbidHealRounds > 0 && (!target || target.id !== this.forbidHealBy);
  }

  _heal(p, n, reason) {
    if (this._forbidHeal(p) && reason !== '天躯') {
      this.addLog({ player: p.id, type: 'heal_blocked', detail: reason + ' 被禁疗' });
      return;
    }
    p.hp = Math.min(p.maxHp, p.hp + n);
    this.addLog({ player: p.id, type: 'heal', detail: reason + ' +' + n });
  }

  // ---------- 特殊卡结算 ----------
  _resolveSpecial(p, card, targetId) {
    const d = card.def;
    switch (d.id) {
      case 'handswap': {
        const t = this.player(targetId);
        if (!t || !t.alive) return { ok: false, reason: '目标无效' };
        if (!p.hand.length || !t.hand.length) return { ok: false, reason: '双方需有手牌' };
        const mine = this.rng.pick(p.hand);
        const theirs = this.rng.pick(t.hand);
        p.hand = p.hand.map(c => c.uid === mine.uid ? theirs : c);
        t.hand = t.hand.map(c => c.uid === theirs.uid ? mine : c);
        this.hooks.send(p.id, { type: 'swap_result', self: p.hand.map(c => c.def.name), target: t.hand.map(c => c.def.name) });
        this.hooks.send(t.id, { type: 'swap_result', self: t.hand.map(c => c.def.name), target: p.hand.map(c => c.def.name) });
        this.addLog({ player: p.id, type: 'special', detail: '神机妙手交换手牌' });
        return { ok: true };
      }
      case 'mingdao': {
        if (p.specSlot) return { ok: false, reason: '特殊槽已占用' };
        p.hand = p.hand.filter(c => c.uid !== card.uid);
        p.specSlot = { card, targetId: null };
        this.addLog({ player: p.id, type: 'special', detail: '名刀·司命已暗置' });
        return { ok: true, deferred: true };
      }
      case 'xianzhe': {
        p.xianzhe = true;
        this.addLog({ player: p.id, type: 'special', detail: '贤者之甲已记录' });
        return { ok: true };
      }
      case 'penman': {
        // 由 penmanChoose 二次选池；先挂起
        this.pending[p.id] = { kind: 'penman' };
        this.hooks.send(p.id, { type: 'penman_choose' });
        return { ok: true, deferred: true };
      }
      case 'gogogo': {
        p.gogogoRounds = 4; p.gogogoHeal = 1.5;
        this.addLog({ player: p.id, type: 'special', detail: 'gogogo：4 回合每回合结束回 1.5' });
        return { ok: true };
      }
      case 'beishui': {
        if (p.hp >= 10) return { ok: false, reason: '血量不低于 10，无法使用背水一战' };
        p.beishui = true;
        this.addLog({ player: p.id, type: 'special', detail: '背水一战生效' });
        return { ok: true };
      }
      case 'liangbai': {
        const t = this.player(targetId);
        if (!t || !t.alive || t.id === p.id) return { ok: false, reason: '目标无效' };
        p.hp = 1;
        this._dealSingle(p, t, 30, d, false);
        t.liangbaiMark = { by: p.id, roundsLeft: 3 };
        this.addLog({ player: p.id, type: 'special', detail: '两败俱伤标记 ' + t.name + ' 3 回合' });
        return { ok: true };
      }
      case 'bawang': {
        p.bawangRounds = 3;
        this.addLog({ player: p.id, type: 'special', detail: '霸王之躯：3 回合攻/防 +10' });
        return { ok: true };
      }
      case 'huoshui': {
        const t = this.player(targetId);
        if (!t || !t.alive || t.id === p.id) return { ok: false, reason: '需指定另一存活玩家' };
        p.hand = p.hand.filter(c => c.uid !== card.uid);
        p.specSlot = { card, targetId: t.id };
        this.addLog({ player: p.id, type: 'special', detail: '祸水东引已暗置' });
        return { ok: true, deferred: true };
      }
      case 'pingfen': {
        p.pingfen = true;
        this.addLog({ player: p.id, type: 'special', detail: '平分春色：下一次单体攻击平摊' });
        return { ok: true };
      }
      default:
        return { ok: false, reason: '未知特殊卡' };
    }
  }

  penmanChoose(playerId, pool) {
    const p = this.player(playerId);
    const pend = this.pending[playerId];
    if (!pend || pend.kind !== 'penman') return { ok: false, reason: '无需操作' };
    if (pool !== 'attack' && pool !== 'defense') return { ok: false, reason: '无效卡池' };
    const def = this._weightedDraw(pool, p.character === 'philosopher');
    p.hand.push(makeCard(def.id));
    delete this.pending[playerId];
    this.addLog({ player: p.id, type: 'penman', detail: '盆满钵满抽 ' + def.name });
    if (p.hand.length > HAND_LIMIT) {
      p.needsDiscard = p.hand.length - HAND_LIMIT;
      this.hooks.send(p.id, { type: 'need_discard', count: p.needsDiscard });
    }
    return { ok: true };
  }

  // ---------- 角色特性行动 ----------
  exploreView(playerId, targetId) {
    const p = this.player(playerId);
    if (!p || p.character !== 'astronaut') return { ok: false, reason: '非宇航员' };
    if (p.exploreRound === this.roundNo) return { ok: false, reason: '本回合已使用探索' };
    if (p.exploreUses >= 4) return { ok: false, reason: '探索次数已用完' };
    const t = this.player(targetId);
    if (!t || !t.alive) return { ok: false, reason: '目标无效' };
    p.exploreRound = this.roundNo; p.exploreUses += 1;
    this.hooks.send(p.id, { type: 'explore_hand', target: t.id, hand: t.hand.map(c => ({ uid: c.uid, name: c.def.name, kind: c.def.kind, icon: c.def.icon })) });
    this.addLog({ player: p.id, type: 'explore', target: t.id, detail: '查看手牌' });
    return { ok: true };
  }

  exploreSeal(playerId, targetId, cardUid) {
    const p = this.player(playerId);
    const t = this.player(targetId);
    if (!p || !t) return { ok: false, reason: '无效' };
    const card = t.hand.find(c => c.uid === cardUid);
    if (!card) return { ok: false, reason: '牌不存在' };
    t.sealed[cardUid] = this.roundNo;
    this.addLog({ player: p.id, type: 'seal', target: t.id, detail: '封印 1 张手牌' });
    this.hooks.send(t.id, { type: 'sealed_notice', card: card.def.name });
    return { ok: true };
  }

  transformOffer(playerId, cardUid, targetId) {
    const p = this.player(playerId);
    if (!p || p.character !== 'monkey_king') return { ok: false, reason: '非美侯王' };
    if (p.transformRound === this.roundNo) return { ok: false, reason: '本回合已变化' };
    if (p.transformUses >= 4) return { ok: false, reason: '变化次数已用完' };
    const t = this.player(targetId);
    if (!t || !t.alive || !t.hand.length) return { ok: false, reason: '目标无效' };
    const mine = p.hand.find(c => c.uid === cardUid);
    if (!mine) return { ok: false, reason: '手牌不存在' };
    const offers = this.rng.shuffle(t.hand).slice(0, Math.min(2, t.hand.length));
    this.pending[playerId] = { kind: 'transform', cardUid, targetId, offers: offers.map(c => c.def.id) };
    this.hooks.send(p.id, { type: 'transform_offers', cardUid, offers: offers.map(c => ({ defId: c.def.id, name: c.def.name, icon: c.def.icon })) });
    this.addLog({ player: p.id, type: 'transform', target: t.id, detail: '七十二变展示 2 张' });
    return { ok: true };
  }

  transformPick(playerId, defId) {
    const p = this.player(playerId);
    const pend = this.pending[playerId];
    if (!pend || pend.kind !== 'transform') return { ok: false, reason: '无可选变化' };
    if (!pend.offers.includes(defId)) return { ok: false, reason: '非法选择' };
    p.hand = p.hand.map(c => c.uid === pend.cardUid ? makeCard(defId) : c);
    p.transformRound = this.roundNo; p.transformUses += 1;
    delete this.pending[playerId];
    this.addLog({ player: p.id, type: 'transform_pick', detail: '复制为 ' + cardById(defId).name });
    return { ok: true };
  }

  // ---------- 淘汰 / 胜利 ----------
  _checkDeath(p, killer) {
    if (p.hp > 0 || !p.alive) return;
    // 贤者之甲优先复活
    if (p.xianzhe) {
      p.xianzhe = false;
      const base = CHARACTERS[p.character].hp;
      p.hp = Math.floor(base / 2);
      p.maxHp = Math.max(p.maxHp, p.hp);
      p.hand = p.hand.slice(0, HAND_LIMIT);
      p.defSlot = null; p.specSlot = null;
      p.gogogoRounds = 0; p.beishui = false; p.bawangRounds = 0; p.pingfen = false;
      this.addLog({ player: p.id, type: 'revive', detail: '贤者之甲复活 ' + p.hp + ' 血' });
      return;
    }
    // 两败俱伤标记：标记施加者已死亡，目标在剩余时间内死亡 → 50 血复活
    if (p.liangbaiMark) {
      const by = this.player(p.liangbaiMark.by);
      if (by && !by.alive && p.liangbaiMark.roundsLeft > 0) {
        p.hp = 50; p.maxHp = Math.max(p.maxHp, 50);
        p.liangbaiMark = null;
        this.addLog({ player: p.id, type: 'revive', detail: '两败俱伤标记复活 50 血' });
        return;
      }
      p.liangbaiMark = null;
    }
    p.alive = false;
    this.addLog({ player: p.id, type: 'eliminate', detail: p.name + ' 被淘汰' });
    // 弃置手牌、暗置；其挂出的盾失效
    p.hand = []; p.defSlot = null; p.specSlot = null;
    for (const other of this.players) {
      if (other.defSlot && other.defSlot.holderId === p.id) other.defSlot = null;
    }
    const alive = this.alivePlayers();
    if (alive.length === 1) {
      this.winner = alive[0];
      this.phase = 'over';
      this.deadline = 0;
      this.finished = true;
      this.addLog({ type: 'victory', detail: this.winner.name + ' 胜利' });
    }
  }

  _endRound() {
    this.phase = 'settle';
    this.deadline = 0;
    // gogogo 回合结束恢复
    for (const p of this.alivePlayers()) {
      if (p.gogogoRounds > 0) {
        if (!this._forbidHeal(p)) this._heal(p, p.gogogoHeal, 'gogogo');
        p.gogogoRounds -= 1;
      }
      if (p.bawangRounds > 0) p.bawangRounds -= 1;
      if (p.liangbaiMark) { p.liangbaiMark.roundsLeft -= 1; if (p.liangbaiMark.roundsLeft <= 0) p.liangbaiMark = null; }
      // 时序逆流：第 2 大回合结束返还 50%
      if (p.defSlot && p.defSlot.card.def.mode === 'timeflow') {
        p.defSlot.roundsLeft = (p.defSlot.roundsLeft == null ? 2 : p.defSlot.roundsLeft - 1);
        if (p.defSlot.roundsLeft <= 0) {
          const back = Math.floor((p.defSlot.record || 0) / 2);
          if (back > 0 && !this._forbidHeal(p)) this._heal(p, back, '时序逆流返还');
          p.defSlot = null;
        }
      }
      p.hidDefThisRound = false;
    }
    if (this.forbidHealRounds > 0) {
      this.forbidHealRounds -= 1;
      if (this.forbidHealRounds === 0) this.forbidHealBy = null;
    }

    const alive = this.alivePlayers();
    if (alive.length <= 1) {
      if (alive.length === 1) { this.winner = alive[0]; this.finished = true; }
      this.phase = 'over';
      this.addLog({ type: 'victory', detail: alive.length === 1 ? this.winner.name + ' 胜利' : '平局' });
      this._pushState();
      return;
    }
    this._startRound();
  }

  // ---------- 状态快照（防作弊：隐藏信息按授权下发） ----------
  snapshotFor(viewerId) {
    const me = this.player(viewerId);
    const players = this.players.map(p => {
      const isMe = p.id === viewerId;
      const def = p.defSlot;
      let defView = null;
      if (def) {
        if (isMe || def.holderId === viewerId) defView = { card: def.card.def, holderId: def.holderId };
        else defView = { hidden: true };
      }
      const spec = p.specSlot;
      let specView = null;
      if (spec) {
        if (isMe) specView = { card: spec.card.def, targetId: spec.targetId };
        else specView = { hidden: true };
      }
      return {
        id: p.id, name: p.name, character: p.character,
        hp: p.hp, maxHp: p.maxHp, alive: p.alive,
        defSlot: defView, specSlot: specView,
        acting: this.phase === 'action' && this._currentActor()?.id === p.id,
      };
    });

    const snap = {
      roomId: this.roomId, phase: this.phase, roundNo: this.roundNo, deadline: this.deadline,
      specialOpen: this.specialOpen(), forbidHeal: this.forbidHealRounds > 0,
      players, order: this.order, actionIdx: this.actionIdx,
      winner: this.winner ? { id: this.winner.id, name: this.winner.name } : null,
      hand: me ? me.hand.map(c => ({ uid: c.uid, def: c.def, sealed: !!me.sealed[c.uid] })) : [],
      pending: this.pending[viewerId] ? { kind: this.pending[viewerId].kind } : null,
      trait: me ? {
        specialDraws: me.specialDraws, exploreUses: me.exploreUses, transformUses: me.transformUses,
        redrawCharges: me.redrawCharges, gogogoRounds: me.gogogoRounds, bawangRounds: me.bawangRounds,
        beishui: me.beishui, pingfen: me.pingfen, xianzhe: me.xianzhe,
      } : null,
      logTail: this.logs.slice(-30),
    };
    return snap;
  }

  _pushState() {
    for (const p of this.players) {
      this.hooks.send(p.id, { type: 'state', state: this.snapshotFor(p.id) });
    }
  }
}

module.exports = { Room };
