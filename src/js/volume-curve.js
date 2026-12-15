const RHFilesVolume = (() => {
  const BASE = 50;
  const LOG_BASE = Math.log(BASE);

  function clamp(value, min, max) {
    const n = Number(value);
    if (!Number.isFinite(n)) return min;
    return Math.min(max, Math.max(min, n));
  }

  function levelToGain(level) {
    const p = clamp(level, 0, 1);
    if (p <= 0) return 0;
    if (p >= 1) return 1;
    return (Math.pow(BASE, p) - 1) / (BASE - 1);
  }

  function gainToLevel(gain) {
    const a = clamp(gain, 0, 1);
    if (a <= 0) return 0;
    if (a >= 1) return 1;
    return Math.log(1 + (BASE - 1) * a) / LOG_BASE;
  }

  function percentToGain(percent) {
    return levelToGain(clamp(percent, 0, 100) / 100);
  }

  function gainToPercent(gain) {
    return Math.round(gainToLevel(gain) * 100);
  }

  return { BASE, levelToGain, gainToLevel, percentToGain, gainToPercent };
})();

if (typeof module !== 'undefined' && module.exports) module.exports = RHFilesVolume;
