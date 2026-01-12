import { regimeService } from '../services/RegimeService.js';

(async () => {
  try {
    regimeService.start('BTCUSDT');
    const res = await regimeService.analyzeRegime();
    console.log('Regime:', res);
    console.log('Stats:', regimeService.getStats());
    await regimeService.stop();
    process.exit(0);
  } catch (e) {
    console.error(e);
    process.exit(1);
  }
})();
