import mongoose from 'mongoose';
import { setTimeout as delay } from 'node:timers/promises';
import { Quote } from '../models/quote.model.js';
import { Invoice } from '../models/invoice.model.js';
import { Client } from '../models/client.model.js';
import { Business } from '../models/workspace.model.js';
import { calculateTotals, createDraftInvoice, invoiceOptions } from './invoice.service.js';
import { validateInvoiceValues, validationError } from '../utils/validation.js';
import { withFinancialTransaction } from '../utils/financial-write.js';

const validId = value => typeof value === 'string' && /^[a-f\d]{24}$/i.test(value);
const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };

// Date-only inputs avoid implicit local time or invalid calendar-date rollovers.
function dateOnly(value, field) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw validationError('Valid ' + field + ' required (YYYY-MM-DD)');
  }
  const date = new Date(value);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== value) {
    throw validationError('Valid ' + field + ' required (YYYY-MM-DD)');
  }
  return date;
}

export async function createQuote(owner, data) {
  const { clientId, items, taxRate = 0, discountRate = 0, notes = '' } = data;
  const validUntil = dateOnly(data.validUntil, 'valid-until date');
  validateInvoiceValues({ items, taxRate, dueDate: validUntil });
  if (!validId(clientId)) throw validationError('Invalid client ID');
  if (typeof notes !== 'string' || notes.length > 10000) throw validationError('Invalid or oversized notes');
  const client = await Client.findOne({ _id: clientId, freelancer: owner._id, archived: { $ne: true } });
  if (!client) fail(404, 'Active client not found');
  const business = await Business.findOne({ owner: owner._id });
  const options = invoiceOptions(data);
  // Recurrence is an invoice-only action; quotes never create schedules.
  delete options.frequency;
  const _id = new mongoose.Types.ObjectId();
  return Quote.create({
    _id, freelancer: owner._id, client: client._id, number: 'QUO-' + _id.toString().toUpperCase(),
    seller: { name: business?.name || owner.name, email: owner.email, phone: business?.phone, address: business?.address },
    recipient: { name: client.name, email: client.email, company: client.company, address: client.address, phone: client.phone },
    items, taxRate, discountRate, ...calculateTotals(items, taxRate, discountRate),
    ...options, notes, validUntil,
  });
}

export async function ownedQuote(owner, id) {
  if (!validId(id)) fail(404, 'Quote not found');
  const quote = await Quote.findOne({ _id: id, freelancer: owner });
  if (!quote) fail(404, 'Quote not found');
  return quote;
}

// The deletion path also calls this before removing a converted draft. This
// makes the conversion receipt durable even if creation was interrupted.
export async function markQuoteConverted(invoice, { session } = {}) {
  if (!invoice.sourceQuote) return;
  const result = await Quote.updateOne({
    _id: invoice.sourceQuote, freelancer: invoice.freelancer, convertedAt: null,
  }, { $set: { convertedAt: new Date() } }, { session });
  // If a referenced quote is missing, fail closed instead of deleting the only
  // remaining conversion record. An already-marked quote is fine.
  if (!result.matchedCount) {
    const quote = await Quote.exists({ _id: invoice.sourceQuote, freelancer: invoice.freelancer }).session(session || null);
    if (!quote) fail(409, 'Source quote is unavailable; cannot remove conversion record');
  }
}

export async function convertQuote(owner, id, data) {
  const quote = await ownedQuote(owner, id);
  const scope = { _id: quote._id, freelancer: owner, sourceQuote: quote._id };
  const existing = await Invoice.findOne(scope);
  if (existing) {
    await markQuoteConverted(existing);
    return { invoice: existing, created: false };
  }
  if (quote.convertedAt) fail(409, 'The converted draft was removed. Create a new quote instead.');
  const dueDate = dateOnly(data.dueDate, 'invoice due date');
  const client = await Client.exists({ _id: quote.client, freelancer: owner, archived: { $ne: true } });
  if (!client) fail(409, 'The quote client is no longer active');
  const totals = calculateTotals(quote.items, quote.taxRate, quote.discountRate);
  if (Object.keys(totals).some(key => quote[key] !== totals[key])) {
    fail(409, 'Quote calculations differ from current invoice calculations. Create a new quote instead.');
  }
  // Claim the single allowed creation durably. A request that loses the claim
  // can only read the winner; it cannot recreate an invoice after deletion.
  const claimed = await Quote.findOneAndUpdate({
    _id: quote._id, freelancer: owner, conversionStartedAt: null, convertedAt: null,
  }, { $set: { conversionStartedAt: new Date() } });
  if (!claimed) {
    for (let attempt = 0; attempt < 20; attempt++) {
      const winner = await Invoice.findOne(scope);
      if (winner) {
        await markQuoteConverted(winner);
        return { invoice: winner, created: false };
      }
      const latest = await ownedQuote(owner, id);
      if (latest.convertedAt) fail(409, 'The converted draft was removed. Create a new quote instead.');
      await delay(100);
    }
    // The process may have stopped after claiming the conversion. Never retry
    // an ambiguous write by risking a second draft or a resurrected one.
    fail(409, 'Conversion is pending or interrupted. Retry to check for an existing draft, or create a new quote.');
  }
  const { items, currency, gst, taxRate, discountRate, terms, notes, template, logo, signature, seller } = quote.toObject();
  let invoice;
  try {
    invoice = await withFinancialTransaction(async session => {
      const draft = await createDraftInvoice(owner, {
        clientId: quote.client.toString(), items, currency, gst, taxRate, discountRate,
        terms, notes, template, logo, signature, dueDate, frequency: 'none',
      }, { sourceQuote: quote._id, seller, session });
      await markQuoteConverted(draft, { session });
      return draft;
    });
  } catch (error) {
    // The MongoDB _id index arbitrates retries across processes, not a process
    // lock. An unrelated duplicate-key error must not be reported as success.
    if (error.code !== 11000) throw error;
    const winner = await Invoice.findOne(scope);
    if (!winner) {
      const latest = await ownedQuote(owner, id);
      if (latest.convertedAt) fail(409, 'The converted draft was removed. Create a new quote instead.');
      throw error;
    }
    await markQuoteConverted(winner);
    return { invoice: winner, created: false };
  }
  return { invoice, created: true };
}
