import { useState } from 'react';
import * as db from './db/local.js';
import * as sync from './db/sync.js';
import * as M from './lib/model.js';
import { STATIONS } from './lib/clinical.js';
import { useConfirm, useToast } from './components/ui.jsx';

const label = (id) => STATIONS.find((s) => s.id === id)?.label || id;

/**
 * The one patient open at this station on this device. A patient opens only
 * when someone taps them and stays open until they are finished or closed:
 * queue changes never swap the screen. Opening also claims the patient, so
 * other devices see who has them.
 */
export function useOpenVisit(station, device, me) {
  const toast = useToast();
  const confirm = useConfirm();
  // Remembered on the device, so the same patient is open again after a lock or reload.
  const openKey = `open:${station}:${me.id}`;
  const [openId, setOpen] = useState(() => {
    const id = db.getDraft(openKey)?.value;
    return id && db.get(id)?.station === station ? id : null;
  });
  const setOpenId = (id) => {
    setOpen(id);
    id ? db.saveDraft(openKey, id) : db.dropDraft(openKey);
  };
  const [checking, setChecking] = useState(false);
  const visit = (openId && db.get(openId)) || null;
  const holder = visit && M.heldByOther(visit, device, me);
  const movedTo = visit && visit.station !== station ? label(visit.station) : null;

  const release = async (id) => {
    const v = id && db.get(id);
    if (v?.claim?.deviceId === device.deviceId) await db.put('visit', id, { claim: null });
  };
  const takeOver = (c) => confirm(`${c.name} already has this patient open. Take over only if you have agreed it with them.`, 'Take over');

  const claim = async (id, force) => {
    const mine = { station, deviceId: device.deviceId, memberId: me.id, name: me.name, at: db.now() };
    try {
      const r = await sync.claimVisit({ visitId: id, station, memberId: me.id, name: me.name, force });
      if (r.ok) await db.put('visit', id, { claim: r.claim });
      return r;
    } catch {
      // No signal (or this patient hasn't reached the server yet): carry on and
      // record it here. If two people did this, the later one wins and the other is told.
      await db.put('visit', id, { claim: mine });
      return { ok: true, offline: true };
    }
  };

  const open = async (id) => {
    if (checking || (id === openId && !holder)) return;
    const known = M.heldByOther(db.get(id), device, me);
    if (known && !(await takeOver(known))) return;
    setChecking(true);
    try {
      let r = await claim(id, !!known);
      if (!r.ok && r.holder) {
        if (!(await takeOver(r.holder))) return sync.syncNow();
        r = await claim(id, true);
      }
      if (!r.ok) {
        toast(`This patient has moved to ${label(r.station)}`);
        return sync.syncNow();
      }
      if (openId && openId !== id) await release(openId);
      setOpenId(id);
      if (r.offline) toast('No connection. Check that nobody else has this patient.');
    } finally {
      setChecking(false);
    }
  };

  const close = async () => {
    const id = openId;
    setOpenId(null);
    await release(id);
  };

  /** Checked again at the moment of finishing; the screen may be a step behind. */
  const canFinish = () => {
    const v = db.get(openId);
    return !!v && v.station === station && !M.heldByOther(v, device, me);
  };

  return { visit, holder, movedTo, checking, open, close, done: () => setOpenId(null), canFinish, locked: !!holder || !!movedTo };
}
