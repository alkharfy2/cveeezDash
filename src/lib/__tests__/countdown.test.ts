import assert from 'node:assert/strict';
import { formatCountdown } from '../academy/countdown';
assert.equal(formatCountdown(123 * 3600000, 0), '5 أيام و 3 ساعات');
assert.equal(formatCountdown(26 * 3600000, 0), '1 يوم و 2 ساعتان');
assert.equal(formatCountdown(48 * 3600000, 0), '2 يومان و 0 ساعة');
assert.equal(formatCountdown(0, 1), 'حان موعد الامتحان');
assert.equal(formatCountdown(1, 0), '0 يوم و 0 ساعة');
assert.ok(!/[٠-٩]/.test(formatCountdown(100 * 3600000, 0)));
console.log('countdown passed');
