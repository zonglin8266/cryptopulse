import { webhookService } from '../services/WebhookService.js';

// 那两个需要补发的信号数据
const signals = [
  {
    id: "ETHUSDT-10m-1768762096828",
    timestamp: 1768762096828,
    entryPrice: 3364.49,
    exitPrice: 3363.27,
    result: "WIN" as const,
    strategyId: "mining_1768760943722_tuo9sd",
    reasons: ["[mining_1768760943722_tuo9sd] BB上轨(0) + ADX强趋势(30)"],
  },
  {
    id: "ETHUSDT-10m-1768761278951",
    timestamp: 1768761278951,
    entryPrice: 3362.16,
    exitPrice: 3359.04,
    result: "WIN" as const,
    strategyId: "mining_1768760943782_qkak4s",
    reasons: ["[mining_1768760943782_qkak4s] RSI超买(75) + 高波动(1.6)"],
  }
];

async function resendResults() {
  console.log('补发结果通知...');
  
  for (const signal of signals) {
    const strategyName = signal.reasons?.[0] || 'unknown';
    
    const resultPayload = webhookService.buildResultPayload({
      result: signal.result,
      entryTimestamp: signal.timestamp,
      entryPrice: signal.entryPrice,
      exitPrice: signal.exitPrice,
      strategy: strategyName,
      aiSummary: '补发结果',
      todayStats: { wins: 0, losses: 0, allWins: 0, allLosses: 0 },
    });
    
    console.log(`推送: ${signal.id}`);
    console.log('Payload:', JSON.stringify(resultPayload, null, 2));
    
    const result = await webhookService.pushSignal(resultPayload, 'result');
    console.log(`结果: success=${result.success}, failed=${result.failed}`);
    console.log('---');
  }
}

resendResults().catch(console.error);
