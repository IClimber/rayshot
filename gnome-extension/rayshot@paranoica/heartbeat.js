export const PING_INTERVAL_MS = 1000;
export const HUNG_MS = 10000;
export const STALLED_MS = 2000;

export class Heartbeat {
    constructor(now) {
        this._now = now;
        this._sent = 0;
        this._answered = 0;
        this._sentAt = 0;
    }

    next() {
        if (this._sent !== this._answered)
            return null;
        this._sentAt = this._now();
        return ++this._sent;
    }

    answer(id) {
        if (id === this._sent)
            this._answered = id;
    }

    silentFor(ms) {
        return this._sent !== this._answered && this._now() - this._sentAt >= ms;
    }
}
