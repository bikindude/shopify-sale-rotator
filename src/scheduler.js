const { DateTime } = require('luxon');
const { getSettings, saveSettings, log } = require('./db');
const { runAutoCycle } = require('./pricing');

let timer = null;
let isRunning = false;

function parseTime(runTime) {
  const [hour = '0', minute = '0'] = String(runTime || '09:00').split(':');
  return { hour: Number(hour), minute: Number(minute) };
}

function getScheduledTarget(now, settings) {
  const { hour, minute } = parseTime(settings.runTime);

  if (settings.frequency === 'daily') {
    return now.set({ hour, minute, second: 0, millisecond: 0 });
  }

  const weekday = Number(settings.runWeekday || 1);
  let target = now.set({ hour, minute, second: 0, millisecond: 0 });
  const diff = weekday - target.weekday;
  target = target.plus({ days: diff });
  return target;
}

function isDue(settings) {
  if (!settings.enabled) return false;

  const zone = settings.timezone || process.env.APP_TIMEZONE || 'America/Denver';
  const now = DateTime.now().setZone(zone);
  const target = getScheduledTarget(now, settings);

  if (now < target) return false;

  if (!settings.lastScheduledRunAt) return true;

  const lastRun = DateTime.fromISO(settings.lastScheduledRunAt).setZone(zone);
  return lastRun < target;
}

async function tick() {
  if (isRunning) return;
  const settings = getSettings();
  if (!isDue(settings)) return;

  isRunning = true;
  try {
    log('info', 'Scheduled run started.');
    await runAutoCycle('scheduled');
    saveSettings({ lastScheduledRunAt: new Date().toISOString() });
    log('info', 'Scheduled run finished.');
  } catch (error) {
    log('error', `Scheduled run failed: ${error.message}`);
  } finally {
    isRunning = false;
  }
}

function startScheduler() {
  if (timer) clearInterval(timer);
  timer = setInterval(() => {
    tick().catch((error) => log('error', `Scheduler tick failed: ${error.message}`));
  }, 60 * 1000);

  tick().catch((error) => log('error', `Initial scheduler tick failed: ${error.message}`));
}

module.exports = {
  startScheduler,
  isDue
};
