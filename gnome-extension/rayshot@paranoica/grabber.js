import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const DEADLINE_MS = 300;
const MAX_FAILURES = 3;

export function parseReply(line) {
    const [, word, id, rest] = /^(grabbed|failed) (\d+) (.*)$/.exec(line) ?? [];
    if (!word)
        return null;
    if (word === 'failed')
        return {id: Number(id), error: rest};
    const [, width, height] = /^(\d+) (\d+)$/.exec(rest) ?? [];
    return width ? {id: Number(id), width: Number(width), height: Number(height)} : null;
}

export class Grabber {
    constructor(script, log) {
        this._script = script;
        this._log = log;
        this._helper = null;
        this._job = null;
        this._lastId = 0;
        this._failures = 0;
        this.deadlineMs = DEADLINE_MS;
    }

    get ready() {
        return this._helper?.ready ?? false;
    }

    start() {
        if (this._helper || this._failures >= MAX_FAILURES)
            return;
        let proc;
        try {
            proc = Gio.Subprocess.new(['gjs', '-m', this._script],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE);
        } catch (e) {
            this._failures = MAX_FAILURES;
            logError(e, 'rayshot: cannot start the frame helper');
            return;
        }
        const helper = {
            proc,
            ready: false,
            cancellable: new Gio.Cancellable(),
            lines: new Gio.DataInputStream({base_stream: proc.get_stdout_pipe()}),
        };
        this._helper = helper;
        this._read(helper);
        proc.wait_async(null, () => {
            if (this._helper !== helper)
                return;
            this._helper = null;
            this._fail('the frame helper exited');
            this.start();
        });
    }

    stop() {
        this.cancel();
        const helper = this._helper;
        this._helper = null;
        this._failures = 0;
        helper?.cancellable.cancel();
        helper?.proc.force_exit();
    }

    grab({width, height}, path, done) {
        const job = {id: ++this._lastId, done, timeoutId: 0};
        job.timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this.deadlineMs, () => {
            job.timeoutId = 0;
            this._fail(`no frame in ${this.deadlineMs}ms`);
            return GLib.SOURCE_REMOVE;
        });
        this._job = job;
        this._send(`grab ${job.id} 0 0 ${width} ${height} ${path}`);
    }

    cancel() {
        const job = this._job;
        if (!job)
            return;
        this._job = null;
        if (job.timeoutId)
            GLib.source_remove(job.timeoutId);
        this._send(`cancel ${job.id}`);
    }

    _fail(reason) {
        const job = this._job;
        this.cancel();
        this._failures++;
        console.log(`rayshot: fast capture failed (${reason}), using the slower one`);
        if (this._failures >= MAX_FAILURES) {
            console.log(`rayshot: fast capture failed ${MAX_FAILURES} times in a row, turned off`);
            const helper = this._helper;
            this._helper = null;
            helper?.cancellable.cancel();
            helper?.proc.force_exit();
        }
        job?.done(null);
    }

    _send(line) {
        try {
            this._helper?.proc.get_stdin_pipe().write_all(new TextEncoder().encode(`${line}\n`), null);
        } catch (e) {
            logError(e, 'rayshot: cannot reach the frame helper');
        }
    }

    _read(helper) {
        helper.lines.read_line_async(GLib.PRIORITY_DEFAULT, helper.cancellable, (stream, res) => {
            let line;
            try {
                [line] = stream.read_line_finish_utf8(res);
            } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                    logError(e, 'rayshot: cannot read the frame helper');
                return;
            }
            if (line === null || this._helper !== helper)
                return;
            this._onLine(helper, line);
            this._read(helper);
        });
    }

    _onLine(helper, line) {
        if (line === 'ready') {
            helper.ready = true;
            this._log('frame helper ready');
            return;
        }
        const reply = parseReply(line);
        const job = this._job;
        if (!reply || reply.id !== job?.id)
            return;
        if (reply.error !== undefined) {
            this._fail(reply.error);
            return;
        }
        this._job = null;
        GLib.source_remove(job.timeoutId);
        this._failures = 0;
        job.done({width: reply.width, height: reply.height});
    }
}
