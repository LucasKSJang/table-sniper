// The machines of all restaurants behind one face for the chat and the dashboard.
export function createFleet(all) {
  // A restaurant removed on the dashboard keeps its entry until its loop has ended (main.mjs), but its machine answers nothing
  // any more: the same restaurant may be on the list again, and what the old machine knows is not that one's.
  const entries = () => all.filter(e => !e.store?.removed?.aborted);
  return {
    ids: () => entries().map(e => e.id),
    // A restaurant taken out of rules.json while running can no longer report; show it as removed
    // instead of failing the status of every restaurant.
    status: () => entries().map(e => {
      try {
        return e.machine.status();
      } catch {
        return { id: e.id, name: e.id, target: e.id, phase: 'removed', testMode: false, lastTickAt: null, nextTickAt: null,
          hold: null, booked: null, backoff: null, lastError: null, pause: null };
      }
    }),
    // A tap carries only the hold id: the machine that holds it accepts; the others say 'unknown'.
    decide(holdId, decision) {
      let answer = 'unknown';
      for (const e of entries()) {
        const r = e.machine.decide(holdId, decision);
        if (r === 'accepted') return r;
        if (r === 'expired') answer = r;
      }
      return answer;
    },
    // [I booked it]/[I didn't] carry only the hold id too.
    async handoff(holdId, booked) {
      for (const e of entries()) {
        const r = await e.machine.handoffDone(holdId, booked);
        if (r !== 'unknown') return r; // 'accepted', or 'locked' for [I didn't] after [I booked it]
      }
      return 'unknown';
    },
    // [I booked it] under the link of a table, and [Watch again] under the answer to it, name the restaurant.
    async bookedByHand(id, slot) {
      return entries().find(x => x.id === id)?.machine.bookedByHand(slot) ?? 'unknown';
    },
    async watchAgain(id, at) {
      return entries().find(x => x.id === id)?.machine.watchAgain(at) ?? 'unknown';
    },
    clearBooked(id) {
      const e = entries().find(x => x.id === id);
      if (!e) return false;
      e.machine.clearBooked();
      return true;
    },
  };
}
