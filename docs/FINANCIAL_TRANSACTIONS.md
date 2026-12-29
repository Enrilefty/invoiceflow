# Financial write reliability

InvoiceFlow keeps the ledger append-only, stores integer minor units, and derives outstanding balances from ledger entries. Local standalone MongoDB remains supported for **one development process**; its process-local locks cannot make multi-document changes atomic or coordinate independent processes. Do not rely on standalone mode for deployed financial records.

## Enable transactional writes

This is an explicit deployment configuration, not an automatic data migration. Configure a supported MongoDB replica set using its replica-set connection string and set:

```dotenv
FINANCIAL_WRITE_MODE=transactional
MONGO_URI=mongodb://127.0.0.1:27017/invoiceflow?replicaSet=yourReplicaSet
```

The example uses a local replica set; replace it with your authorized replica-set connection information and never commit credentials. A production server must explicitly enable transactional mode. Unsupported modes, standalone MongoDB, missing required unique indexes, and unavailable transaction infrastructure fail closed; the server does not retry a failed transaction as non-transactional writes. The current mode supports replica sets, not sharded clusters. A single-member replica set is suitable for disposable tests, **not** high availability.

Verify deployment prerequisites and take a consistent, tested backup before changing an existing deployment. Use the recovery/reconciliation tooling to inspect old invoices, payments, and ledger entries; do not enable mixed standalone and transactional writers against the same data. Deploy all writers together only after resolving discrepancies. Existing unique indexes on payment idempotency keys, invoice numbers and occurrences, and per-owner counters must be present; this change adds no unique ledger indexes or data migration. Do not delete/rebuild indexes or alter historical ledger records to bypass startup or reconciliation errors.

## What changes

- The same authorized invoice document is updated inside each financial transaction before reading its balance. This creates a database write conflict and causes a retry if another transaction changes it, even when the invoice remains partially paid. Inter-process exclusion does not depend on the in-memory lock.
- Draft creation, send, void, payment recording/reversal and schedule generation use a common transaction boundary when configured. Related document writes, counters and ledger entries commit or roll back together. Duplicate payment keys retain their existing global uniqueness and authorized replay behavior. Cross-invoice key conflicts cannot create a second payment credit.
- Gateway webhooks and confirmations settle the recorded order in the same transaction as the payment and ledger update. HTTP responses and email delivery occur after successful commit; gateway network calls are outside the retriable database callback.
- A read-only reconciliation guard checks the existing invoice, payment records and ledger entries before financial changes and checks the result before commit. Inconsistent prior records return a conflict and must be investigated; no automatic repair or historical rewrite is attempted.

## Limits

This does not add provider-level exactly-once order creation or automatic refunds. Concurrent checkout sessions can still create multiple gateway orders outside the database; an externally captured payment that exceeds the current balance or conflicts with prior records requires manual gateway/ledger reconciliation. A local reversal does not initiate a payment-provider refund. Email is best effort, not a transactional outbox. Reports and reads spanning several documents do not necessarily form a single point-in-time snapshot under concurrent activity. Backup and audit controls remain separate.

## Test on disposable loopback databases

Run the existing local development tests as documented in CONTRIBUTING. To exercise the replica-set path, prepare a **fresh isolated** single-member replica set (and optionally a standalone test MongoDB) on loopback. The transaction test creates and drops only the explicitly named test database; never use development or real financial data:

```sh
cd backend
TEST_TRANSACTION_MONGO_URI='mongodb://127.0.0.1:37102/invoiceflow_finance_transaction_test?replicaSet=invoiceflow_fin_test' \
TEST_TRANSACTION_STANDALONE_URI='mongodb://127.0.0.1:37101/invoiceflow_finance_transaction_test' \
node --test tests/financial-transactions.test.js
```

The standalone URI is optional and checks that the production entry point refuses a non-transactional topology. The suite runs two independent loopback-only app processes using synthetic accounts and signed synthetic webhook events; it never calls a real payment gateway or SMTP service.

For an additional ambiguous-commit test, enable MongoDB test commands **only on the disposable test replica** and set `TEST_TRANSACTION_FAILPOINTS=1`. This injects one write-concern error on a synthetic client and checks that the driver retries commit without recording a duplicate payment. Never enable test commands or failpoints on a deployed database.
