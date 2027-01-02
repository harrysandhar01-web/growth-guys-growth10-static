// Bound only individual reads. A late resolution cannot resume a write,
// and any existing claim remains reserved for reconciliation.
export async function boundedOwnerRead(operation) {
  let timer;
  try {
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error('owner_read_timeout')), 12000);
    });
    return await Promise.race([operation, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
