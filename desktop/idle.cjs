const IDLE_MINUTES = [1, 2, 5, 10, 15, 30];
const DEFAULT_SETTINGS = { idleEnabled: false, idleMinutes: 5 };

function validateSettings(value) {
  if (!value || typeof value.idleEnabled !== 'boolean' || !IDLE_MINUTES.includes(value.idleMinutes)) {
    throw new Error('Invalid screensaver preferences');
  }
  return { idleEnabled: value.idleEnabled, idleMinutes: value.idleMinutes };
}

function idleAction(input) {
  if (!input || typeof input !== 'object') return 'none';
  const { enabled, active, locked, idleState, idleSeconds, threshold, cooldown } = input;
  if (locked || idleState === 'locked' || !enabled) return active ? 'dismiss' : 'none';
  if (active) return idleSeconds < 2 ? 'dismiss' : 'none';
  if (cooldown || idleState === 'unknown' || !Number.isFinite(idleSeconds) || !Number.isFinite(threshold) || threshold <= 0) return 'none';
  return idleSeconds >= threshold ? 'start' : 'none';
}

module.exports = { DEFAULT_SETTINGS, validateSettings, idleAction };
