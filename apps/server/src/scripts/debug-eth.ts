import { klineSqliteService } from '../services/KlineSqliteService.js';
async function main() {
  await klineSqliteService.init();
  for (const sym of ['BTCUSDT', 'ETHUSDT']) {
    const r = klineSqliteService.getKlinesByTimeRange(sym, 0, Math.floor(Date.now() / 1000));
    console.log(sym, 'rows:', r.length, r[0]?.time, r[r.length - 1]?.time);
    const range = klineSqliteService.getDataRange(sym);
    console.log(sym, 'range:', JSON.stringify(range));
  }
}
main().catch(e => console.error(e));
