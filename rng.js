/**
 * 服务器权威随机：所有随机均由房间种子派生，便于日志复盘。
 * mulberry32 —— 确定性 PRNG。
 */
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

class Rng {
  constructor(seed) {
    this.seed = seed >>> 0;
    this.next = mulberry32(this.seed);
    this.calls = 0;
  }
  /** [0,1) */
  roll() { this.calls += 1; return this.next(); }
  /** [min, max] 整数 */
  int(min, max) { return min + Math.floor(this.roll() * (max - min + 1)); }
  /** 从数组随机取一项 */
  pick(arr) { return arr[this.int(0, arr.length - 1)]; }
  /** Fisher–Yates 洗牌（返回新数组） */
  shuffle(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) {
      const j = this.int(0, i);
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  }
}

module.exports = { Rng };
