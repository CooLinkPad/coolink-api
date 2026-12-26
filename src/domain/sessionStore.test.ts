import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { AppError } from '../errors/AppError';
import { SessionStore } from './sessionStore';

describe('SessionStore', () => {
  it('creates a session, registers host, handles guest approval and enforces maxGuests=1', () => {
    const store = new SessionStore();
    const session = store.createSession({
      hostName: 'HostPC',
      gameTitle: 'Cult of the Lamb',
      invitationTtlSeconds: 300,
    });

    assert.equal(session.inviteCode.length, 8);
    assert.equal(session.status, 'waiting_guest');

    // Guest cannot join while host socket is offline
    assert.throws(
      () => store.requestGuestJoin(session.inviteCode, 'guest-1', 'Amigo'),
      (err: unknown) => err instanceof AppError && err.code === 'HOST_OFFLINE',
    );

    store.registerHostSocket(session.sessionId, session.hostToken, 'host-1');

    const joinRes = store.requestGuestJoin(session.inviteCode, 'guest-1', 'Amigo');
    assert.equal(joinRes.session.status, 'pending_approval');
    assert.equal(joinRes.guest.name, 'Amigo');

    // Second guest rejected while approval is in progress
    assert.throws(
      () => store.requestGuestJoin(session.inviteCode, 'guest-2', 'Outro'),
      (err: unknown) =>
        err instanceof AppError && err.code === 'APPROVAL_IN_PROGRESS',
    );

    // Invalid host token rejected
    assert.throws(
      () =>
        store.decideGuest({
          sessionId: session.sessionId,
          hostToken: 'wrong-token-value-123456',
          guestClientId: 'guest-1',
          decision: 'approve',
        }),
      (err: unknown) =>
        err instanceof AppError && err.code === 'INVALID_HOST_TOKEN',
    );

    const approved = store.decideGuest({
      sessionId: session.sessionId,
      hostToken: session.hostToken,
      guestClientId: 'guest-1',
      decision: 'approve',
    });

    assert.equal(approved.session.status, 'active');
    assert.ok(approved.guest.guestToken);

    // Enforces maxGuests = 1
    assert.throws(
      () => store.requestGuestJoin(session.inviteCode, 'guest-2', 'Outro'),
      (err: unknown) => err instanceof AppError && err.code === 'SESSION_FULL',
    );

    // Authorized peer lookup works both ways
    const toGuest = store.getAuthorizedPeer(session.sessionId, 'host-1');
    assert.equal(toGuest.targetClientId, 'guest-1');
    const toHost = store.getAuthorizedPeer(session.sessionId, 'guest-1');
    assert.equal(toHost.targetClientId, 'host-1');

    // Closing notifies host and guest
    const closed = store.closeSession(session.sessionId, session.hostToken);
    assert.equal(closed.session.status, 'closed');
    assert.deepEqual(closed.affectedClientIds.sort(), ['guest-1', 'host-1']);
  });

  it('allows another guest after host rejects a pending guest', () => {
    const store = new SessionStore();
    const session = store.createSession({
      hostName: 'HostPC',
      gameTitle: 'Cult of the Lamb',
      invitationTtlSeconds: 300,
    });
    store.registerHostSocket(session.sessionId, session.hostToken, 'host-1');
    store.requestGuestJoin(session.inviteCode, 'guest-1', 'Desconhecido');

    const rejected = store.decideGuest({
      sessionId: session.sessionId,
      hostToken: session.hostToken,
      guestClientId: 'guest-1',
      decision: 'reject',
      reason: 'Nao reconhecido',
    });

    assert.equal(rejected.session.status, 'waiting_guest');
    assert.equal(rejected.session.pendingGuest, null);

    const nextJoin = store.requestGuestJoin(session.inviteCode, 'guest-2', 'Amigo');
    assert.equal(nextJoin.session.status, 'pending_approval');
    assert.equal(nextJoin.guest.clientId, 'guest-2');
  });

  it('resumes an approved guest socket using guestToken without dropping session', () => {
    const store = new SessionStore();
    const session = store.createSession({
      hostName: 'HostPC',
      gameTitle: 'Cult of the Lamb',
      invitationTtlSeconds: 300,
    });
    store.registerHostSocket(session.sessionId, session.hostToken, 'host-1');
    store.requestGuestJoin(session.inviteCode, 'guest-old', 'Amigo');

    const approved = store.decideGuest({
      sessionId: session.sessionId,
      hostToken: session.hostToken,
      guestClientId: 'guest-old',
      decision: 'approve',
    });

    const token = approved.guest.guestToken!;
    assert.equal(store.findApprovedGuestSession('guest-old')?.sessionId, session.sessionId);

    // Invalid token rejected
    assert.throws(
      () => store.resumeGuestSocket(session.sessionId, 'wrong-guest-token-1234', 'guest-new'),
      (err: unknown) => err instanceof AppError && err.code === 'INVALID_GUEST_TOKEN',
    );

    // Valid token updates clientId in place
    const resumed = store.resumeGuestSocket(session.sessionId, token, 'guest-new');
    assert.equal(resumed.approvedGuest?.clientId, 'guest-new');
    assert.equal(store.findApprovedGuestSession('guest-old'), null);
    assert.equal(store.findApprovedGuestSession('guest-new')?.sessionId, session.sessionId);

    // Delayed disconnect of old socket id does not affect resumed guest
    const impacts = store.handleClientDisconnect('guest-old');
    assert.equal(impacts.length, 0);
    assert.equal(resumed.approvedGuest?.clientId, 'guest-new');
  });
});
