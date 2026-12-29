import mongoose from 'mongoose';
import { Invoice } from '../models/invoice.model.js';
import { Payment } from '../models/payment.model.js';
import { LedgerEntry } from '../models/ledger.model.js';
import { Counter } from '../models/counter.model.js';
import { withLock } from './lock.js';

export const financialError = (status, message) => Object.assign(new Error(message), { status });

export function financialWriteMode() {
  const mode = process.env.FINANCIAL_WRITE_MODE || 'standalone';
  if (!['standalone', 'transactional'].includes(mode) ||
      (process.env.NODE_ENV === 'production' && mode !== 'transactional')) {
    throw financialError(503, 'Production financial writes require FINANCIAL_WRITE_MODE=transactional; standalone is for local development only.');
  }
  return mode;
}

const checkedClients = new WeakMap();

// Validate at startup and at first use (including direct app imports). No
// fallback to standalone writes is allowed once transactional mode is selected.
export async function ensureFinancialWritesReady() {
  if (financialWriteMode() === 'standalone') return;
  const connection = mongoose.connection;
  if (connection.readyState !== 1) throw financialError(503, 'Financial database is unavailable');
  const client = connection.getClient();
  if (!checkedClients.has(client)) {
    const check = (async () => {
      const hello = await connection.db.admin().command({ hello: 1 });
      // Sharded clusters have different uniqueness requirements; this mode
      // deliberately supports replica sets only, not standalone or mongos.
      if (!hello.setName || hello.logicalSessionTimeoutMinutes == null) {
        throw financialError(503, 'Transactional financial writes require a MongoDB replica set');
      }
      await Promise.all([Invoice.init(), Payment.init(), LedgerEntry.init(), Counter.init()]);
      // Existing unique indexes are essential across processes. Do not drop,
      // replace or silently ignore a missing index on an existing database.
      const requireUnique = async (model, keys) => {
        const indexes = await model.collection.indexes();
        if (!indexes.some(index => index.unique && !index.partialFilterExpression &&
            JSON.stringify(index.key) === JSON.stringify(keys))) {
          throw financialError(503, `Required unique ${model.modelName} index is missing; inspect database indexes before enabling transactional writes`);
        }
      };
      await requireUnique(Payment, { idempotencyKey: 1 });
      await requireUnique(Invoice, { freelancer: 1, number: 1 });
      await requireUnique(Invoice, { occurrence: 1 });
      await requireUnique(Counter, { freelancer: 1 });
    })();
    checkedClients.set(client, check);
    check.catch(() => checkedClients.delete(client));
  }
  await checkedClients.get(client);
}

// The driver retries transient transaction failures and ambiguous commits.
// A callback can execute more than once: never send HTTP responses, email,
// contact a gateway, or otherwise perform non-database side effects in it.
export async function withFinancialTransaction(work) {
  if (financialWriteMode() === 'standalone') return work(null);
  await ensureFinancialWritesReady();
  return mongoose.connection.transaction(work, {
    readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' },
    readPreference: 'primary', maxCommitTimeMS: 15000,
  });
}

export const withFinancialWrite = (invoiceId, work) =>
  withLock('invoice-' + String(invoiceId).toLowerCase(), () => withFinancialTransaction(work));

// Force a real write to the authorized invoice before reading its financial
// state. A contending transaction then conflicts/retries even when an invoice
// remains PARTIALLY_PAID (saving the same status alone is not a reliable fence).
// Use the existing Mongoose version field; no ledger/index migration needed.
export const invoiceForWrite = (filter, session) => session
  ? Invoice.findOneAndUpdate(filter, { $inc: { __v: 1 } }, { session, returnDocument: 'after', timestamps: false })
  : Invoice.findOne(filter);
