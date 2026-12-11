/**
 * Read-modify-write on a shared record, one at a time. In one tab a queue orders the calls; across tabs, which share
 * the database, a Web Lock of the given name does. Where a browser has no Web Locks only the in-tab queue applies.
 */
export function serialQueue(lockName: string): <T>(op: () => Promise<T>) => Promise<T> {
  let queue: Promise<unknown> = Promise.resolve();
  return <T>(op: () => Promise<T>): Promise<T> => {
    const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
    const locked = locks ? () => locks.request(lockName, op) as Promise<T> : op;
    const next = queue.then(locked, locked);
    queue = next.catch(() => undefined);
    return next;
  };
}
