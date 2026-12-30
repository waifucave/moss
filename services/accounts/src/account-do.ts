// One account's devices (PROTOCOL.md): each device's link key, box key, name and kind, when it was added and revoked,
// and the last `t` it signed with, per statement, so a captured request can't be replayed. The Worker has checked
// the sign-in, the shapes and a registration's signature; a mint's, a leave's and a deletion's signature is checked
// here, against the key this object holds.
//
// * A revoked device stays listed for `revokedRowKeepMs` (30 days), so every other device learns of the revoke at its
//   next sync; then its row is cut down to its id and the time (`revoked_ids`), which is all it takes to refuse the
//   device's key if it ever tries to register again.
// * A device's sign-in ends here with it: which session registered which device is noted (`sessions`, a hash of the session's id), and the ones of a removed
//   device are refused from then on in every call (`ended_sessions`, 403 `session_ended` naming the device). Its Supabase session may live on: the project's
//   refresh tokens don't end on their own, and only a holder of one can end it.
// * The other services that run hear of a revoke from here (`deletion.ts`): at once, then retried by the alarm until each confirms,
//   for a month at most (`revoke_calls`), so a removed device is off at each of them whoever removed it, and whether or not that computer reached
//   them itself.
// * A device that never registered here (a phone, or a computer paired without the account) is removed the same way: its id is written down
//   (`removed_unlisted`), the services are told, and `list` names it, so the account's other computers hear of it at their next sync. Those ids have a bound
//   of their own, so however many there are, no id of a device that was on the list is forgotten for one.
// * A device leaves at sign-out (`leave`): its row goes, so it can register again at its next sign-in.
// * The account's deletion (`deleteAccount`): every row here goes at once and a mark (`meta.deleting`) refuses every call
//   of the account; the other services and the sign-in are told by `deletion.ts`, retried by the alarm until each
//   confirms; then the object forgets the account entirely.

import { DurableObject } from "cloudflare:workers";

import { fromB64, fromB64u } from "../../shared/encoding";
import type { Env } from "./env";
import { retryDelayMs, revokeStepsOf, runDeletionStep, runRevokeStep, stepsOf } from "./deletion";
import { verifyEd25519 } from "./verify";
import { type AccountDevice, type DeletionStep, type DeletionView, deleteStatement, type DeviceKind, leaveStatement, LIMITS, mintStatement, type Os, type RevokeStep } from "./wire";

interface Deleting {
  /** The account (the object's name), for the alarm's retries. */
  account: string;
  since: number;
  done: DeletionStep[];
  tries: number;
  /** When the alarm next tries the pending steps. */
  next: number;
}

export type Reply<T = undefined> = { status: number; error?: string; /** The removed device a session that ended was of. */ device?: string; body?: T };

interface DeviceRow extends Record<string, SqlStorageValue> {
  id: string;
  public_key: string;
  box_key: string;
  name: string;
  kind: string;
  os: string | null;
  added_at: number;
  revoked_at: number | null;
  last_t: number;
}

export interface DeviceInput {
  id: string;
  publicKey: string;
  boxKey: string;
  name: string;
  kind: DeviceKind;
  os?: Os;
}

function view(row: DeviceRow): AccountDevice {
  return {
    id: row.id,
    publicKey: row.public_key,
    boxKey: row.box_key,
    name: row.name,
    kind: row.kind as DeviceKind,
    ...(row.os !== null ? { os: row.os as Os } : {}),
    addedAt: row.added_at,
    ...(row.revoked_at !== null ? { revokedAt: row.revoked_at } : {}),
  };
}

export class AccountDO extends DurableObject<Env> {
  private readonly sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.migrate();
  }

  private migrate(): void {
    this.sql.exec(`CREATE TABLE IF NOT EXISTS devices (
      id TEXT PRIMARY KEY, public_key TEXT NOT NULL, box_key TEXT NOT NULL, name TEXT NOT NULL, kind TEXT NOT NULL,
      os TEXT, added_at INTEGER NOT NULL, revoked_at INTEGER, last_t INTEGER NOT NULL
    ) WITHOUT ROWID`);
    this.sql.exec(`CREATE TABLE IF NOT EXISTS mints (
      device TEXT NOT NULL, aud TEXT NOT NULL, last_t INTEGER NOT NULL, PRIMARY KEY (device, aud)
    ) WITHOUT ROWID`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS revoked_ids (id TEXT PRIMARY KEY, revoked_at INTEGER NOT NULL) WITHOUT ROWID");
    this.sql.exec("CREATE TABLE IF NOT EXISTS removed_unlisted (id TEXT PRIMARY KEY, removed_at INTEGER NOT NULL) WITHOUT ROWID");
    this.sql.exec(`CREATE TABLE IF NOT EXISTS revoke_calls (
      device TEXT NOT NULL, service TEXT NOT NULL, account TEXT NOT NULL, tries INTEGER NOT NULL, next INTEGER NOT NULL, PRIMARY KEY (device, service)
    ) WITHOUT ROWID`);
    this.sql.exec("CREATE TABLE IF NOT EXISTS sessions (session TEXT NOT NULL, device TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (session, device)) WITHOUT ROWID");
    this.sql.exec("CREATE TABLE IF NOT EXISTS ended_sessions (session TEXT PRIMARY KEY, device TEXT NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID");
    this.sql.exec("CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL) WITHOUT ROWID");
  }

  // ---- the account's deletion ----

  private deleting(): Deleting | undefined {
    const v = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'deleting'").toArray()[0]?.v;
    return v === undefined ? undefined : (JSON.parse(v) as Deleting);
  }

  private setDeleting(d: Deleting): void {
    this.sql.exec("INSERT INTO meta (k, v) VALUES ('deleting', ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v", JSON.stringify(d));
  }

  private deletionView(d: Deleting): DeletionView {
    return { deletedAt: d.since, pending: stepsOf(this.env).filter((s) => !d.done.includes(s)) };
  }

  private static readonly GONE: Reply<never> = { status: 410, error: "account_deleted" };

  /** When the deletion finished: the only thing this object keeps afterwards (one timestamp, under the account's id,
   *  which the sign-in project never gives again), so a request that passed its sign-in check just before the sign-in
   *  went can't write a row into the emptied object. */
  private ended(): number | undefined {
    const v = this.sql.exec<{ v: string }>("SELECT v FROM meta WHERE k = 'ended'").toArray()[0]?.v;
    return v === undefined ? undefined : Number(v);
  }

  private gone(): boolean {
    return this.deleting() !== undefined || this.ended() !== undefined;
  }

  // ---- whose session it is ----

  /** The refusal of a session that ended with its device. */
  private sessionEnded(session: string | undefined): Reply<never> | undefined {
    if (session === undefined) return undefined;
    const device = this.sql.exec<{ device: string }>("SELECT device FROM ended_sessions WHERE session = ?", session).toArray()[0]?.device;
    return device === undefined ? undefined : { status: 403, error: "session_ended", device };
  }

  /** Notes that `session` is `device`'s (the caller checked the device's signature). */
  private noteSession(session: string | undefined, device: string, now: number): void {
    if (session === undefined) return;
    const known = this.sql.exec<{ device: string }>("SELECT device FROM sessions WHERE session = ?", session).toArray();
    if (known.some((r) => r.device === device) || known.length >= LIMITS.maxSessionDevices) return;
    this.sql.exec("INSERT INTO sessions (session, device, at) VALUES (?, ?, ?)", session, device, now);
    const over = this.sql.exec<{ n: number }>("SELECT COUNT(DISTINCT session) AS n FROM sessions").one().n - LIMITS.maxSessions;
    if (over > 0) this.sql.exec("DELETE FROM sessions WHERE session IN (SELECT session FROM sessions WHERE session <> ? GROUP BY session ORDER BY MAX(at), session LIMIT ?)", session, over);
  }

  /** Ends the sessions known to be of `device`, which was removed. */
  private endSessions(device: string, now: number): void {
    this.sql.exec("INSERT OR IGNORE INTO ended_sessions (session, device, at) SELECT session, device, ? FROM sessions WHERE device = ?", now, device);
    this.sql.exec("DELETE FROM sessions WHERE session IN (SELECT session FROM ended_sessions)");
    const over = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM ended_sessions").one().n - LIMITS.maxEndedSessions;
    if (over > 0) this.sql.exec("DELETE FROM ended_sessions WHERE session IN (SELECT session FROM ended_sessions ORDER BY at, session LIMIT ?)", over);
  }

  /**
   * Deletes the account, asked by a listed device that isn't revoked with its signature over the delete statement and a
   * `t` newer than its last deletion's. Every row here goes at once and the account is refused from then on; the other
   * services and the sign-in follow (`runDeletion`). Asked again while it runs (any session of the account, the rows
   * being gone), it answers how far it got and tries the pending steps again.
   */
  async deleteAccount(account: string, device: string, t: number, sig: string, now: number, session?: string): Promise<Reply<{ deletion: DeletionView }>> {
    const endedAt = this.ended();
    if (endedAt !== undefined) return { status: 200, body: { deletion: { deletedAt: endedAt, pending: [] } } };
    const running = this.deleting();
    if (running) {
      await this.runDeletion(account);
      const d = this.deleting();
      return { status: 200, body: { deletion: d ? this.deletionView(d) : { deletedAt: running.since, pending: [] } } };
    }
    const refused = this.sessionEnded(session);
    if (refused) return refused;
    const existing = this.row(device);
    if (!existing || existing.revoked_at !== null) return { status: 403, error: "not_member" };
    if (!(await verifyEd25519(fromB64(existing.public_key), fromB64u(sig), deleteStatement(account, device, t)))) return { status: 403, error: "bad_signature" };
    // From here without a pause: nothing can slip in between the checks and the wipe.
    if (this.deleting()) return { status: 200, body: { deletion: this.deletionView(this.deleting()!) } };
    if (this.row(device)?.revoked_at !== null) return { status: 403, error: "not_member" };
    // No replay to keep: every row goes now, so a captured statement sent again finds no device to speak for (and
    // while the deletion runs, the answer above is only how far it got).
    this.sql.exec("DELETE FROM devices");
    this.sql.exec("DELETE FROM mints");
    this.sql.exec("DELETE FROM revoked_ids");
    this.sql.exec("DELETE FROM removed_unlisted");
    this.sql.exec("DELETE FROM revoke_calls");
    this.sql.exec("DELETE FROM sessions");
    this.sql.exec("DELETE FROM ended_sessions");
    const d: Deleting = { account, since: now, done: [], tries: 0, next: now };
    this.setDeleting(d);
    await this.runDeletion(account);
    const after = this.deleting();
    return { status: 200, body: { deletion: after ? this.deletionView(after) : { deletedAt: now, pending: [] } } };
  }

  /** Tries every pending step, the sign-in last and only once the others are done; when all are, forgets the account. */
  private async runDeletion(account: string): Promise<void> {
    let d = this.deleting();
    if (!d) return;
    // The device can go away during any outbound call, even the first. Leave a way back before making one.
    d.next = Date.now() + retryDelayMs(d.tries);
    this.setDeleting(d);
    await this.schedule();
    const steps = stepsOf(this.env);
    for (const step of steps) {
      d = this.deleting();
      if (!d) return;
      if (d.done.includes(step)) continue;
      const done = d.done;
      if (step === "sign-in" && steps.some((s) => s !== "sign-in" && !done.includes(s))) break;
      if (await runDeletionStep(this.env, account, step)) {
        // A second request may have made progress, or finished, during the call.
        d = this.deleting();
        if (!d) return;
        if (!d.done.includes(step)) d.done.push(step);
        this.setDeleting(d);
      }
    }
    d = this.deleting();
    if (!d) return;
    const done = d.done;
    if (steps.every((s) => done.includes(s))) {
      // The other tables were emptied at the start. Replace the one remaining record without a gap.
      this.sql.exec("UPDATE meta SET k = 'ended', v = ? WHERE k = 'deleting'", String(d.since));
      await this.ctx.storage.deleteAlarm();
      return;
    }
    d.next = Date.now() + retryDelayMs(d.tries);
    d.tries += 1;
    this.setDeleting(d);
    await this.schedule();
  }

  // ---- revoked rows ----

  /** Cuts each device revoked longer than `revokedRowKeepMs` ago down to its id and time. */
  private trimRevoked(now: number): void {
    const cutoff = now - LIMITS.revokedRowKeepMs;
    this.sql.exec("INSERT OR REPLACE INTO revoked_ids (id, revoked_at) SELECT id, revoked_at FROM devices WHERE revoked_at IS NOT NULL AND revoked_at <= ?", cutoff);
    this.sql.exec("DELETE FROM devices WHERE revoked_at IS NOT NULL AND revoked_at <= ?", cutoff);
    const over = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM revoked_ids").one().n - LIMITS.maxRevokedIds;
    if (over > 0) this.sql.exec("DELETE FROM revoked_ids WHERE id IN (SELECT id FROM revoked_ids ORDER BY revoked_at LIMIT ?)", over);
  }

  /** Whether `id` was removed and only its id is kept: a listed device's whose row went, or one that never was on the list. */
  private removedId(id: string): boolean {
    return this.sql.exec("SELECT 1 AS x FROM revoked_ids WHERE id = ? UNION ALL SELECT 1 FROM removed_unlisted WHERE id = ?", id, id).toArray().length > 0;
  }

  /** Writes down the removal of a device that never was on the list. Past `maxRemovedUnlisted` the one removed longest ago is forgotten, with what was still to
   *  be told of it, so the newest always fits. */
  private removeUnlisted(id: string, now: number): void {
    this.sql.exec("INSERT INTO removed_unlisted (id, removed_at) VALUES (?, ?)", id, now);
    const over = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM removed_unlisted").one().n - LIMITS.maxRemovedUnlisted;
    if (over <= 0) return;
    for (const old of this.sql.exec<{ id: string }>("SELECT id FROM removed_unlisted WHERE id <> ? ORDER BY removed_at, id LIMIT ?", id, over).toArray()) {
      this.sql.exec("DELETE FROM removed_unlisted WHERE id = ?", old.id);
      this.sql.exec("DELETE FROM revoke_calls WHERE device = ?", old.id);
    }
  }

  /** Tells the services that run of each removed device they haven't confirmed yet and whose turn it is. */
  private async tellRevoked(): Promise<void> {
    const running: readonly string[] = revokeStepsOf(this.env), now = Date.now();
    const due = this.sql.exec<{ device: string; service: string; account: string; tries: number }>(
      "SELECT device, service, account, tries FROM revoke_calls WHERE next <= ? ORDER BY next LIMIT ?", now, LIMITS.revokeCallsAtOnce).toArray();
    const done = (c: { device: string; service: string }) => this.sql.exec("DELETE FROM revoke_calls WHERE device = ? AND service = ?", c.device, c.service);
    const calls = due.filter((c) => {
      // A service that no longer runs has nothing to be told.
      if (!running.includes(c.service)) { done(c); return false; }
      if (c.tries >= LIMITS.revokeTries) {
        console.error(`accounts: ${c.service} never confirmed a removed device`);
        done(c);
        return false;
      }
      // The next try stands before the call goes out: the object can go away during it.
      this.sql.exec("UPDATE revoke_calls SET tries = tries + 1, next = ? WHERE device = ? AND service = ?", now + (c.tries === 0 ? LIMITS.revokeFirstRetryMs : retryDelayMs(c.tries - 1)), c.device, c.service);
      return true;
    });
    await this.schedule();
    await Promise.all(calls.map(async (c) => {
      if (await runRevokeStep(this.env, c.account, c.device, c.service as RevokeStep)) done(c);
    }));
    await this.schedule();
  }

  /** The alarm: the deletion's next try, the next call about a removed device, or the next revoked row's trim, whichever is first. */
  private async schedule(): Promise<void> {
    const d = this.deleting();
    const oldest = this.sql.exec<{ at: number | null }>("SELECT MIN(revoked_at) AS at FROM devices WHERE revoked_at IS NOT NULL").one().at;
    const call = this.sql.exec<{ next: number | null }>("SELECT MIN(next) AS next FROM revoke_calls").one().next;
    const times = [d?.next, call ?? undefined, oldest === null ? undefined : oldest + LIMITS.revokedRowKeepMs].filter((x): x is number => x !== undefined);
    if (times.length === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }
    await this.ctx.storage.setAlarm(Math.min(...times));
  }

  override async alarm(): Promise<void> {
    const d = this.deleting();
    if (d && Date.now() >= d.next) {
      await this.runDeletion(d.account);
      return;
    }
    this.trimRevoked(Date.now());
    await this.tellRevoked();
  }

  /** A device leaving at sign-out: its own signature over the leave statement, with a `t` newer than its registration's.
   *  Its row goes, so it can register again; a revoked device can't leave (its revoke stays). Again: nothing to do. */
  async leave(account: string, device: string, t: number, sig: string, session?: string): Promise<Reply> {
    if (this.gone()) return AccountDO.GONE;
    const refused = this.sessionEnded(session);
    if (refused) return refused;
    const existing = this.row(device);
    if (!existing) return { status: 204 };
    if (existing.revoked_at !== null) return { status: 403, error: "revoked" };
    if (!(await verifyEd25519(fromB64(existing.public_key), fromB64u(sig), leaveStatement(account, device, t)))) return { status: 403, error: "bad_signature" };
    const now = this.row(device);
    if (!now) return { status: 204 };
    if (now.revoked_at !== null) return { status: 403, error: "revoked" };
    if (t <= now.last_t) return { status: 409, error: "replay" };
    this.sql.exec("DELETE FROM devices WHERE id = ?", device);
    this.sql.exec("DELETE FROM mints WHERE device = ?", device);
    return { status: 204 };
  }

  private row(id: string): DeviceRow | undefined {
    return this.sql.exec<DeviceRow>("SELECT * FROM devices WHERE id = ?", id).toArray()[0];
  }

  /** Adds the device, or updates its name, kind, system and box key (a signed statement newer than its last). */
  async register(device: DeviceInput, t: number, now: number, session?: string): Promise<Reply<{ device: AccountDevice }>> {
    if (this.gone()) return AccountDO.GONE;
    const refused = this.sessionEnded(session);
    if (refused) return refused;
    this.trimRevoked(now);
    // (The device signed this call: the session is its own, whatever comes of the registration.)
    this.noteSession(session, device.id, now);
    const existing = this.row(device.id);
    if (this.removedId(device.id) || (existing !== undefined && existing.revoked_at !== null)) {
      this.endSessions(device.id, now);
      return { status: 403, error: "revoked" };
    }
    if (existing) {
      if (existing.public_key !== device.publicKey) return { status: 409, error: "conflict" };
      if (t <= existing.last_t) return { status: 409, error: "replay" };
      this.sql.exec(
        "UPDATE devices SET box_key = ?, name = ?, kind = ?, os = ?, last_t = ? WHERE id = ?",
        device.boxKey, device.name, device.kind, device.os ?? null, t, device.id,
      );
      return { status: 200, body: { device: view(this.row(device.id)!) } };
    }
    const active = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices WHERE revoked_at IS NULL").one().n;
    if (active >= LIMITS.maxDevices) return { status: 409, error: "full" };
    const rows = this.sql.exec<{ n: number }>("SELECT COUNT(*) AS n FROM devices").one().n;
    if (rows >= LIMITS.maxRows) {
      // Makes room by cutting the longest-revoked device down to its id, as its 30 days would: there is always one,
      // since the active ones are fewer, and its key stays refused.
      const oldest = this.sql.exec<{ id: string; revoked_at: number }>("SELECT id, revoked_at FROM devices WHERE revoked_at IS NOT NULL ORDER BY revoked_at LIMIT 1").one();
      this.sql.exec("INSERT OR REPLACE INTO revoked_ids (id, revoked_at) VALUES (?, ?)", oldest.id, oldest.revoked_at);
      this.sql.exec("DELETE FROM devices WHERE id = ?", oldest.id);
    }
    this.sql.exec(
      "INSERT INTO devices (id, public_key, box_key, name, kind, os, added_at, revoked_at, last_t) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?)",
      device.id, device.publicKey, device.boxKey, device.name, device.kind, device.os ?? null, now, t,
    );
    return { status: 201, body: { device: view(this.row(device.id)!) } };
  }

  /** The account's devices, and `removed`: the ids of the removed ones that have no row (any more), newest first. */
  async list(now: number = Date.now(), session?: string): Promise<Reply<{ devices: AccountDevice[]; removed: string[] }>> {
    if (this.gone()) return AccountDO.GONE;
    const refused = this.sessionEnded(session);
    if (refused) return refused;
    this.trimRevoked(now);
    const removed = this.sql.exec<{ id: string }>(
      "SELECT id FROM (SELECT id, revoked_at AS at FROM revoked_ids UNION SELECT id, removed_at AS at FROM removed_unlisted) ORDER BY at DESC, id").toArray().map((r) => r.id);
    return { status: 200, body: { devices: this.sql.exec<DeviceRow>("SELECT * FROM devices ORDER BY added_at, id").toArray().map(view), removed } };
  }

  /** Removes a device: one of the account's list, or by its id one that never was on it. Removing it again changes nothing, and one whose row was trimmed
   *  is still revoked. The sessions known to be of it end here with it (`endSessions`). The other services are told before the answer where they are quick (`revokeAnswerMs`); the revoke itself waits on none of them. */
  async revoke(account: string, id: string, now: number, session?: string): Promise<Reply> {
    if (this.gone()) return AccountDO.GONE;
    const refused = this.sessionEnded(session);
    if (refused) return refused;
    this.endSessions(id, now);
    const existing = this.row(id);
    if (!existing && this.removedId(id)) return { status: 204 };
    if (!existing || existing.revoked_at === null) {
      if (existing) this.sql.exec("UPDATE devices SET revoked_at = ? WHERE id = ?", now, id);
      else this.removeUnlisted(id, now);
      for (const service of revokeStepsOf(this.env)) this.sql.exec("INSERT OR REPLACE INTO revoke_calls (device, service, account, tries, next) VALUES (?, ?, ?, 0, 0)", id, service, account);
    }
    this.sql.exec("DELETE FROM mints WHERE device = ?", id);
    await Promise.race([this.tellRevoked(), scheduler.wait(LIMITS.revokeAnswerMs)]);
    return { status: 204 };
  }

  /** Whether `device` may have a token for `aud` now: listed, not revoked, its signature good and its `t` new. */
  async allowMint(account: string, device: string, aud: string, t: number, sig: string, session?: string): Promise<Reply<{ kind: string }>> {
    if (this.gone()) return AccountDO.GONE;
    const refused = this.sessionEnded(session);
    if (refused) return refused;
    const existing = this.row(device);
    if (!existing || existing.revoked_at !== null) return { status: 403, error: "not_member" };
    const key = fromB64(existing.public_key);
    if (!(await verifyEd25519(key, fromB64u(sig), mintStatement(account, aud, device, t)))) return { status: 403, error: "bad_signature" };
    // Everything from here runs without a pause, so a revoke or another mint can't slip in between the check and the
    // write; the revoke is looked at again, since it may have come during the signature check.
    if (this.gone()) return AccountDO.GONE;
    if (this.row(device)?.revoked_at !== null) return { status: 403, error: "not_member" };
    const last = this.sql.exec<{ last_t: number }>("SELECT last_t FROM mints WHERE device = ? AND aud = ?", device, aud).toArray()[0];
    if (last && t <= last.last_t) return { status: 409, error: "replay" };
    this.noteSession(session, device, Date.now());
    this.sql.exec("INSERT INTO mints (device, aud, last_t) VALUES (?, ?, ?) ON CONFLICT (device, aud) DO UPDATE SET last_t = excluded.last_t", device, aud, t);
    return { status: 200, body: { kind: existing.kind } };
  }
}
