/**
 * 数据表驱动：角色 / 攻击池 / 防御池 / 特殊池。
 * 概率一律由权重计算，禁止硬编码概率。
 * weight 为基础池权重；weightPhil 为哲学家「洞察」后的权重（高等级牌 ×2）。
 */

const CHARACTERS = {
  philosopher: {
    id: 'philosopher',
    name: '哲学家',
    hp: 90,
    tier: 'T0',
    image: 'assets/philosopher.webp',
    traits: [
      { name: '洞察', desc: '从攻击池/防御池抽卡时，高等级牌权重 ×2 后归一化；特殊池不享受。' },
      { name: '观星', desc: '每大回合首次从攻/防池抽卡时，抽 2 张选 1 张。' },
      { name: '重抽', desc: '每场 3 次，每大回合最多 1 次；同池重抽 1 张。观星入手后再决定是否重抽。' },
    ],
  },
  lone_warrior: {
    id: 'lone_warrior',
    name: '孤勇者',
    hp: 90,
    tier: 'T1',
    image: 'assets/lone_warrior.webp',
    traits: [
      { name: '不屈', desc: '所有攻击卡 +5 伤害；自己使用的防御卡 +5 抵消；给他人挂盾不享受。' },
    ],
  },
  astronaut: {
    id: 'astronaut',
    name: '宇航员',
    hp: 100,
    tier: 'T1',
    image: 'assets/astronaut.webp',
    traits: [
      { name: '探索未知', desc: '每大回合最多 1 次，每场共 4 次：查看一名玩家手牌，并标记其中 1 张，使其本大回合不能打出或暗置。' },
    ],
  },
  monkey_king: {
    id: 'monkey_king',
    name: '美侯王',
    hp: 90,
    tier: 'T1',
    image: 'assets/monkey_king.webp',
    traits: [
      { name: '七十二变', desc: '每大回合最多 1 次，每场共 4 次：选择自己 1 张手牌，目标随机展示 2 张手牌，你选 1 张复制替换原牌。' },
    ],
  },
  whale_king: {
    id: 'whale_king',
    name: '鲸鱼王',
    hp: 100,
    tier: 'T1',
    image: 'assets/whale_king.webp',
    traits: [
      { name: '吞天纳海', desc: '血量上限可突破。' },
      { name: '回潮', desc: '每大回合开始，当前血量 +1（受禁疗限制）。' },
      { name: '天躯', desc: '第 2、4、6…大回合开始，血量上限 +2。' },
    ],
  },
};

/**
 * 攻击卡池
 * tier: 1 一级 / 2 二级 / 3 三级 / god 神攻
 * insightMult: 洞察是否对其加权（高等级 ×2）
 */
const ATTACK_POOL = [
  { id: 'zabeng',   name: '炸绷',       tier: 1, base: 7,  weight: 450, weightPhil: 450, insightMult: 1, icon: '💥', kind: 'attack' },
  { id: 'weibeng',  name: '微绷',       tier: 1, base: 3,  weight: 450, weightPhil: 450, insightMult: 1, icon: '🗡️', kind: 'attack' },
  { id: 'pibeng',   name: '屁绷',       tier: 1, base: 5,  weight: 450, weightPhil: 450, insightMult: 1, icon: '💨', kind: 'attack' },
  { id: 'shenbeng', name: '神绷',       tier: 2, base: 13, weight: 225, weightPhil: 450, insightMult: 2, icon: '🔱', kind: 'attack' },
  { id: 'pobeng',   name: '破绷',       tier: 2, base: 8,  weight: 225, weightPhil: 450, insightMult: 2, icon: '⚔️', kind: 'attack' },
  { id: 'shaobeng', name: '烧绷',       tier: 2, base: 9,  weight: 225, weightPhil: 450, insightMult: 2, icon: '🔥', kind: 'attack' },
  { id: 'leibeng',  name: '雷绷',       tier: 2, base: 10, weight: 225, weightPhil: 450, insightMult: 2, icon: '⚡', kind: 'attack' },
  { id: 'beast',    name: '野兽破笼',   tier: 3, base: 13, weight: 150, weightPhil: 300, insightMult: 2, icon: '🐺', kind: 'attack' },
  { id: 'dragon',   name: '腾龙归海',   tier: 3, base: 14, weight: 150, weightPhil: 300, insightMult: 2, icon: '🐉', kind: 'attack' },
  { id: 'wolf',     name: '战狼无精',   tier: 3, base: 15, weight: 150, weightPhil: 300, insightMult: 2, icon: '🌙', kind: 'attack' },
  {
    id: 'jiutian',  name: '九天揽月', tier: 'god', base: 25, weight: 100, weightPhil: 200, insightMult: 2, icon: '🌕', kind: 'attack',
    effect: '25 伤害；2 大回合内除自身外所有玩家不能恢复血量（场地禁疗，来源死亡仍持续剩余回合）。',
  },
  {
    id: 'cangqiong', name: '苍穹之下', tier: 'god', base: 20, weight: 100, weightPhil: 200, insightMult: 2, icon: '🌌', kind: 'attack',
    effect: '除月光之女外其他防御直接无视；与月光之女互相抵消；伤害不计入时序逆流记录。',
  },
  {
    id: 'zhongyan', name: '终焉寂灭', tier: 'god', base: 20, weight: 100, weightPhil: 200, insightMult: 2, icon: '☄️', kind: 'attack',
    effect: '自身扣 5 血，对其他每人造成 20 伤害；名刀·司命可挡自己那份，月光之女可挡指向自己的那次。',
  },
];

/**
 * 防御卡池
 * mode: plain 固定抵消 / overflow 溢出转治疗 / pct 百分比免伤 / dodge 月光之女 / reflect 反刺神甲 / timeflow 时序逆流
 */
const DEFENSE_POOL = [
  { id: 'wn',     name: '无能的人',       kind: 'defense', mode: 'plain',    block: 3,  weight: 500, weightPhil: 500, insightMult: 1, icon: '🛡️' },
  { id: 'pt',     name: '普通人的抵御',   kind: 'defense', mode: 'plain',    block: 5,  weight: 500, weightPhil: 500, insightMult: 1, icon: '🪖' },
  { id: 'fn',     name: '愤怒的普通人',   kind: 'defense', mode: 'plain',    block: 7,  weight: 500, weightPhil: 500, insightMult: 1, icon: '💢' },
  { id: 'heal',   name: '恢复之盾',       kind: 'defense', mode: 'overflow', block: 10, weight: 450, weightPhil: 900, insightMult: 2, icon: '💚', effect: '抵消 10，溢出部分转为治疗（受禁疗限制）。' },
  { id: 'pct',    name: '免伤之盾',       kind: 'defense', mode: 'pct',      pct: 0.4,  weight: 450, weightPhil: 900, insightMult: 2, icon: '🔰', effect: '抵消攻击 40%，向下取整。' },
  { id: 'moon',   name: '月光之女',       kind: 'defense', mode: 'dodge',    weight: 200, weightPhil: 400, insightMult: 2, icon: '🌙', effect: '抵挡下一次指向你的攻击；遇苍穹之下互相抵消。不再限定本大回合。' },
  { id: 'thorn',  name: '反刺神甲',       kind: 'defense', mode: 'reflect',  block: 15, reflect: 0.3, weight: 200, weightPhil: 400, insightMult: 2, icon: '🦔', effect: '抵挡 15，按实际伤害 30% 返还攻击者。' },
  { id: 'time',   name: '时序逆流',       kind: 'defense', mode: 'timeflow', weight: 200, weightPhil: 400, insightMult: 2, icon: '⏳', effect: '占防御槽 2 大回合，记录期间实际受伤，第 2 大回合结束返还 50%（向下取整）；期间死亡不触发；被取消则无效。' },
];

/** 特殊卡池（固定权重总 79，不享受哲学家洞察/观星/重抽） */
const SPECIAL_POOL = [
  { id: 'handswap',  name: '神机妙手',   kind: 'special', weight: 9, icon: '🃏', effect: '指定自己 1 张手牌，与目标玩家随机 1 张手牌交换；不可交换暗置/封印牌；双方可见新牌，其他玩家不可见。' },
  { id: 'mingdao',   name: '名刀·司命',   kind: 'special', weight: 10, icon: '🗡️', mode: 'dodge', effect: '暗置特殊槽，抵挡一次伤害，除苍穹之下；触发后消耗；可挡终焉寂灭中自己的那份 20。' },
  { id: 'xianzhe',   name: '贤者之甲',     kind: 'special', weight: 8, icon: '⚜️', effect: '使用后记录；死亡时自动以基础血量 50% 复活（90→45，100→50）；消耗，仅一次；与两败标记复活冲突时贤者优先。' },
  { id: 'penman',    name: '盆满钵满',     kind: 'special', weight: 8, icon: '💰', effect: '从攻击池或防御池任选一池抽 1 张立即入手；超手牌上限立即弃到 6；可触发洞察权重，不触发观星与重抽。' },
  { id: 'gogogo',    name: 'gogogo',      kind: 'special', weight: 8, icon: '🚀', effect: '使用后 4 大回合，每大回合结束恢复 1.5 血；禁疗期间也计回合但恢复无效；用 0.5 血单位记录；死亡清除，复活后不恢复。' },
  { id: 'beishui',   name: '背水一战',     kind: 'special', weight: 6, icon: '🔥', effect: '自身血量低于 10 时，单体攻击卡最终伤害 ×2，持续到死亡；不叠加；不作用于终焉寂灭和平分春色分摊；死亡清除。' },
  { id: 'liangbai',  name: '两败俱伤',     kind: 'special', weight: 5, icon: '💀', effect: '自身血量降为 1，对 1 名敌人造成 30 伤害（可被防御）；标记目标 3 大回合且公开，含使用当回合；使用者死亡后、目标在剩余时间内死亡才以 50 血复活；使用者若被其他效果复活，标记清除；目标先死则标记清除。' },
  { id: 'bawang',    name: '霸王之躯',     kind: 'special', weight: 9, icon: '💪', effect: '使用后 3 大回合，自己攻击卡和自身使用防御卡额外 +10；与孤勇者叠加；死亡清除，复活后不恢复。' },
  { id: 'huoshui',   name: '祸水东引',     kind: 'special', weight: 9, mode: 'redirect', icon: '🌀', effect: '暗置特殊槽，暗置时指定除攻击者外另一存活玩家；被攻击锁定时将本次攻击转移给该目标，新目标正常结算防御，原目标防御不消耗，反刺返还给攻击者；目标死亡则随机转移；除攻击者外没有其他存活玩家可转移时，本次伤害 -8。' },
  { id: 'pingfen',   name: '平分春色',     kind: 'special', weight: 7, icon: '⚖️', effect: '使用后本大回合你下一次单体攻击改为：基础伤害+攻击者固定加成后的总伤害，对除你外所有存活玩家平摊；每人分别结算防御；不能整除的余数随机分配；背水一战不作用于分摊。' },
];

const HAND_LIMIT = 6;
const HIDDEN_WINDOW_MS = Number(process.env.HIDDEN_MS) || 15_000;
const DRAW_WINDOW_MS = Number(process.env.DRAW_MS) || 20_000;
const ACTION_WINDOW_MS = Number(process.env.ACTION_MS) || 20_000;
const SPECIAL_OPEN_EVERY = 5;          // 第 5、10、15…大回合开放特殊池
const MAX_SPECIAL_DRAWS = 2;          // 每人每局最多从特殊池抽 2 张
const TOTAL_SEATS = 3;

function poolById(pool) {
  if (pool === 'attack') return ATTACK_POOL;
  if (pool === 'defense') return DEFENSE_POOL;
  if (pool === 'special') return SPECIAL_POOL;
  throw new Error('unknown pool: ' + pool);
}

function cardById(id) {
  return ATTACK_POOL.find(c => c.id === id)
    || DEFENSE_POOL.find(c => c.id === id)
    || SPECIAL_POOL.find(c => c.id === id)
    || null;
}

/** 按权重抽取一张卡定义；philosopher 洞察使用 weightPhil */
function weightedDraw(rng, pool, isPhilosopher) {
  const table = poolById(pool);
  const usePhil = isPhilosopher && pool !== 'special';
  const total = table.reduce((s, c) => s + (usePhil ? c.weightPhil : c.weight), 0);
  let roll = rng() * total;
  for (const c of table) {
    roll -= (usePhil ? c.weightPhil : c.weight);
    if (roll <= 0) return c;
  }
  return table[table.length - 1];
}

module.exports = {
  CHARACTERS, ATTACK_POOL, DEFENSE_POOL, SPECIAL_POOL,
  HAND_LIMIT, HIDDEN_WINDOW_MS, DRAW_WINDOW_MS, ACTION_WINDOW_MS, SPECIAL_OPEN_EVERY, MAX_SPECIAL_DRAWS, TOTAL_SEATS,
  poolById, cardById, weightedDraw,
};
