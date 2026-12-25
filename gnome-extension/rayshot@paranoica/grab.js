import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gst from 'gi://Gst';
import System from 'system';

const NAME = 'org.gnome.Mutter.ScreenCast';
const PATH = '/org/gnome/Mutter/ScreenCast';
const SESSION = `${NAME}.Session`;
const STREAM = `${NAME}.Stream`;
const CURSOR_HIDDEN = 0;

Gst.init(null);

const bus = Gio.bus_get_sync(Gio.BusType.SESSION, null);
const loop = new GLib.MainLoop(null, false);
let current = null;

function reply(line) {
    print(line);
}

function call(path, iface, method, params, type, cancellable) {
    return new Promise((resolve, reject) => {
        bus.call(NAME, path, iface, method, params, type && new GLib.VariantType(type),
            Gio.DBusCallFlags.NONE, -1, cancellable, (_c, res) => {
                try {
                    resolve(bus.call_finish(res)?.recursiveUnpack());
                } catch (e) {
                    reject(e);
                }
            });
    });
}

function finish(grab) {
    grab.cancellable.cancel();
    if (grab.signalId)
        bus.signal_unsubscribe(grab.signalId);
    if (grab.pipeline) {
        grab.pipeline.get_bus().remove_signal_watch();
        grab.pipeline.set_state(Gst.State.NULL);
    }
    if (grab.session)
        bus.call(NAME, grab.session, SESSION, 'Stop', null, null, Gio.DBusCallFlags.NONE, -1, null, null);
    if (current === grab)
        current = null;
}

function fail(grab, message) {
    if (grab.done)
        return;
    grab.done = true;
    finish(grab);
    GLib.unlink(grab.path);
    reply(`failed ${grab.id} ${message.replace(/\s+/g, ' ')}`);
}

function written(grab) {
    if (grab.done)
        return;
    const caps = grab.pipeline.get_by_name('out').get_static_pad('sink').get_current_caps().get_structure(0);
    const [, width] = caps.get_int('width');
    const [, height] = caps.get_int('height');
    grab.done = true;
    finish(grab);
    reply(`grabbed ${grab.id} ${width} ${height}`);
}

function record(grab, node) {
    grab.pipeline = Gst.parse_launch(
        `pipewiresrc path=${node} num-buffers=1 ! video/x-raw,format=BGRx ! filesink name=out sync=false`);
    grab.pipeline.get_by_name('out').location = grab.path;
    const messages = grab.pipeline.get_bus();
    messages.add_signal_watch();
    messages.connect('message::eos', () => written(grab));
    messages.connect('message::error', (_b, message) => fail(grab, message.parse_error()[0].message));
    grab.pipeline.set_state(Gst.State.PLAYING);
}

async function start(grab, [x, y, width, height]) {
    [grab.session] = await call(PATH, NAME, 'CreateSession',
        new GLib.Variant('(a{sv})', [{}]), '(o)', grab.cancellable);
    const [stream] = await call(grab.session, SESSION, 'RecordArea',
        new GLib.Variant('(iiiia{sv})', [x, y, width, height, {
            'cursor-mode': new GLib.Variant('u', CURSOR_HIDDEN),
            'is-recording': new GLib.Variant('b', true),
        }]), '(o)', grab.cancellable);
    grab.signalId = bus.signal_subscribe(NAME, STREAM, 'PipeWireStreamAdded', stream, null,
        Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, params) => {
            if (!grab.done && !grab.pipeline)
                record(grab, params.deepUnpack()[0]);
        });
    await call(grab.session, SESSION, 'Start', null, null, grab.cancellable);
}

function onLine(line) {
    const cancel = /^cancel (\d+)$/.exec(line);
    if (cancel) {
        if (current?.id === cancel[1])
            fail(current, 'cancelled');
        return;
    }
    const grab = /^grab (\d+) (-?\d+) (-?\d+) (\d+) (\d+) (\/.+)$/.exec(line);
    if (!grab)
        return;
    if (current)
        fail(current, 'replaced');
    const [, id, x, y, width, height, path] = grab;
    const next = {id, path, cancellable: new Gio.Cancellable(), session: null, signalId: 0, pipeline: null, done: false};
    current = next;
    start(next, [x, y, width, height].map(Number)).catch(e => fail(next, e.message));
}

const UnixInput = await import('gi://GioUnix')
    .then(unix => unix.default.InputStream)
    .catch(() => Gio.UnixInputStream);
const input = new Gio.DataInputStream({base_stream: new UnixInput({fd: 0, close_fd: false})});

function read() {
    input.read_line_async(GLib.PRIORITY_DEFAULT, null, (stream, res) => {
        let line = null;
        try {
            [line] = stream.read_line_finish_utf8(res);
        } catch (e) {
            logError(e, 'rayshot: cannot read the extension');
        }
        if (line === null) {
            loop.quit();
            return;
        }
        onLine(line);
        read();
    });
}

const missing = ['pipewiresrc', 'filesink'].filter(name => !Gst.ElementFactory.find(name));
if (missing.length > 0) {
    printerr(`rayshot: GStreamer has no ${missing.join(', ')}`);
    System.exit(1);
}
reply('ready');
read();
await loop.runAsync();
