import { useRef, useState } from 'react';
import * as db from './db/local.js';

/**
 * useState that survives the lock screen, reloads and closing the app.
 * Drafts belong to the person who typed them. One older than what has since
 * been saved for the patient (by someone else) is dropped, never restored.
 * Returns [value, update(patch), { restored, clear }].
 */
export function useDraft(kind, id, memberId, initial, newerThan = 0) {
  const key = `${kind}:${id}:${memberId}`;
  const found = useRef(undefined);
  if (found.current === undefined) {
    const d = db.getDraft(key);
    found.current = d && d.at > newerThan ? d : null;
  }
  const [value, setValue] = useState(() => found.current?.value || (typeof initial === 'function' ? initial() : initial));
  const latest = useRef(value);
  const update = (patch) => {
    latest.current = { ...latest.current, ...patch };
    setValue(latest.current);
    db.saveDraft(key, latest.current);
  };
  return [value, update, { restored: !!found.current, clear: () => db.dropDraft(key) }];
}

export function Restored({ show }) {
  return show ? <div className="banner info small" style={{ marginBottom: 12 }}>Your unsent work was kept. Check it, then carry on.</div> : null;
}
