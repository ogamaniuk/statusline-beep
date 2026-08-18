'use strict';

const PERMISSION_GAP_MS = 80;

function patternCount(event) {
  return event === 'Notification' ? 2 : 1;
}

function windowsTone(event, freq) {
  if (patternCount(event) === 1) return `[console]::beep(${freq},150)`;
  const low = Math.round(freq / 2);
  return `[console]::beep(${low},120);Start-Sleep -Milliseconds ${PERMISSION_GAP_MS};[console]::beep(${low},120)`;
}

module.exports = { patternCount, windowsTone, PERMISSION_GAP_MS };
