/** Above an open patient: a way back to the list, and a stop sign if someone else took them. */
export default function OpenNotice({ o, showClose = true }) {
  return (
    <>
      {showClose && <button className="btn sm" style={{ marginBottom: 10 }} onClick={o.close}>← Close patient</button>}
      {(o.holder || o.movedTo) && (
        <div className="banner red" role="alert" style={{ marginBottom: 12 }}>
          <span style={{ flex: 1 }}>
            {o.movedTo
              ? <><b>This patient has moved to {o.movedTo}.</b> Nothing more can be sent from here.</>
              : <><b>{o.holder.name} has taken over this patient.</b> You can’t finish until you agree who is seeing them.</>}
          </span>
          {o.holder && !o.movedTo && <button className="btn sm" onClick={() => o.open(o.visit.id)}>Take back</button>}
        </div>
      )}
    </>
  );
}
