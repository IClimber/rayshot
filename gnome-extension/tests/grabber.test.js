import GLib from 'gi://GLib';
import System from 'system';

import {Grabber, parseReply} from '../rayshot@paranoica/grabber.js';

let failed = 0;
let total = 0;

function check(name, actual, expected) {
    total++;
    if (JSON.stringify(actual) === JSON.stringify(expected)) {
        print(`ok   ${name}`);
    } else {
        failed++;
        print(`FAIL ${name}: got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`);
    }
}

check('grabbed', parseReply('grabbed 3 3840 2160'), {id: 3, width: 3840, height: 2160});
check('failed', parseReply('failed 4 no such node'), {id: 4, error: 'no such node'});
check('grabbed without a size', parseReply('grabbed 3 3840'), null);
check('anything else', parseReply('hello'), null);

const dir = GLib.dir_make_tmp('rayshot-grabber-XXXXXX');
const script = GLib.build_filenamev([dir, 'helper.js']);
const loop = new GLib.MainLoop(null, false);
const pause = ms => new Promise(resolve => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
    resolve();
    return GLib.SOURCE_REMOVE;
}));

async function helper(body) {
    GLib.file_set_contents(script, `
        import Gio from 'gi://Gio';
        const input = Gio.DataInputStream.new(Gio.File.new_for_path('/dev/stdin').read(null));
        print('ready');
        for (let [line] = input.read_line_utf8(null); line !== null; [line] = input.read_line_utf8(null)) {
            ${body}
        }`);
    const grabber = new Grabber(script, () => {});
    grabber.start();
    for (let i = 0; i < 100 && !grabber.ready; i++)
        await pause(20);
    return grabber;
}

const grab = grabber => new Promise(resolve => grabber.grab({width: 2, height: 1}, '/x', resolve));

async function run() {
    const answers = `const [word, id, , , w, h] = line.split(' '); if (word === 'grab')`;

    let grabber = await helper(`${answers} print('grabbed ' + id + ' ' + w + ' ' + h);`);
    check('a helper that answers', await grab(grabber), {width: 2, height: 1});
    grabber.stop();
    check('stopped', grabber.ready, false);

    grabber = await helper(`${answers} print('failed ' + id + ' nope');`);
    check('a helper that fails', await grab(grabber), null);
    check('is kept after one failure', grabber.ready, true);
    await grab(grabber);
    await grab(grabber);
    check('is turned off after three', grabber.ready, false);
    grabber.start();
    check('and stays off', grabber.ready, false);
    grabber.stop();

    grabber = await helper('');
    const started = GLib.get_monotonic_time();
    check('a silent helper', await grab(grabber), null);
    check('is given up on quickly', GLib.get_monotonic_time() - started < 1000000, true);
    let called = false;
    grabber.grab({width: 2, height: 1}, '/x', () => (called = true));
    grabber.cancel();
    await pause(400);
    check('a cancelled grab stays silent', called, false);
    grabber.stop();
}

run().catch(e => {
    failed++;
    logError(e);
}).finally(() => loop.quit());
loop.run();
GLib.unlink(script);
GLib.rmdir(dir);

print(`${total - failed}/${total} passed`);
System.exit(failed ? 1 : 0);
