// An independent process using the real app, configured only by the test.
import mongoose from 'mongoose';
import { ensureFinancialWritesReady } from '../../src/utils/financial-write.js';
import app from '../../src/app.js';
import { runSchedules } from '../../src/services/recurrence.js';
await mongoose.connect(process.env.MONGO_URI);
await ensureFinancialWritesReady();
const server = app.listen(0, '127.0.0.1', () => process.send({ port: server.address().port }));
process.on('message', async message => {
  if (message.schedule) {
    try { await runSchedules(new Date(message.schedule)); process.send({ scheduleDone: true }); }
    catch (error) { process.send({ scheduleError: error.message }); }
  }
  if (message.close) server.close(async () => { await mongoose.disconnect(); process.exit(0); });
});
