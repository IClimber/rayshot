import System from 'system';

import {Heartbeat} from '../rayshot@paranoica/heartbeat.js';

let failed = 0;
let total = 0;

function check(name, actual, expected) {
    total++;
    if (actual === expected) {
        print(`ok   ${name}`);
    } else {
        failed++;
        print(`FAIL ${name}: got ${actual}, want ${expected}`);
    }
}

let now = 0;
const beat = new Heartbeat(() => now);
check('silent before the first ping', beat.silentFor(0), false);
check('first ping', beat.next(), 1);
now = 500;
check('waits for the answer', beat.next(), null);
check('not silent long enough', beat.silentFor(1000), false);
now = 1000;
check('silent for a second', beat.silentFor(1000), true);
beat.answer(7);
check('a wrong answer does not count', beat.silentFor(1000), true);
beat.answer(1);
check('answered', beat.silentFor(0), false);
check('second ping', beat.next(), 2);
beat.answer(1);
check('an old answer does not count', beat.silentFor(0), true);

print(`${total - failed}/${total} passed`);
System.exit(failed ? 1 : 0);
