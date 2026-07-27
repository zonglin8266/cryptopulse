/**
 * 根据回测结果更新 ETH 策略时段配置
 */

import * as fs from 'fs';
import * as path from 'path';

// 回测结果：策略ID -> 建议的时段
const SESSION_UPDATES: Record<string, string[]> = {
  // 高优先级更新 (当前时段胜率差，建议时段胜率好)
  'eth_mom5_volspike_late_long': ['asia', 'late'],
  'eth_bb_below_mom5_late_long': ['europe', 'late'],
  'eth_bb_mom5_late_long': ['asia', 'europe', 'late', 'us'],
  'eth_bb_ema_late_long': ['asia', 'europe', 'late', 'us'],
  'eth_ema_bb_late_long': ['asia', 'europe', 'late', 'us'],
  'eth_rsi_bb_late_long': ['europe', 'late'],
  'eth_rsi_bb_late_long2': ['europe', 'late'],
  'eth_rsi_bb_doji_short': ['asia'],
  'eth_rsi_mom5_late_long': ['europe'],
  'eth_bb_volspike_doji_short': ['asia'],
  'eth_bb_above_uptrend_short': ['asia', 'late', 'us'],
  'eth_bb_above_uptrend_europe_short': ['asia', 'late', 'us'],
  'eth_ema_doji_europe_short': ['asia', 'us'],
  'eth_bb_touch_ema_uptrend_short': ['europe', 'late', 'us'],
  'eth_bb_mom5_neg_late_long': ['asia', 'europe', 'late', 'us'],
  'eth_bb_mom10_late_long': ['europe', 'late', 'us'],
  'eth_mom5_strong_doji_europe_short': ['asia', 'us'],
  'eth_bb_uptrend_europe_short': ['asia', 'late', 'us'],
  'eth_bb_touch_uptrend_europe_short': ['asia', 'late', 'us'],
  'eth_rsi_downtrend_late_long': ['europe'],
  'eth_ema_doji_uptrend_short': ['asia', 'us'],
  'eth_bb_above_europe_short': ['asia', 'europe'],
  'eth_bb_ema_uptrend_short': ['europe', 'late', 'us'],
  'eth_ema_uptrend_europe_short': ['europe', 'late'],
  'eth_ema_uptrend_short': ['europe', 'late'],
  'eth_mom5_doji_late_long': ['asia'],
  'eth_ema_sideways_late_long': ['asia', 'europe'],
  'eth_mom5_doji_europe_short': ['asia', 'europe', 'us'],
  'eth_ema_mom5_late_long': ['europe', 'late'],
  'eth_rsi_ema_late_long': ['europe', 'late'],
  'eth_rsi_late_long': ['europe', 'late'],
  'eth_bb_downtrend_late_long': ['europe', 'late', 'us'],
  'eth_mom5_uptrend_europe_short': ['late'],
  'eth_ema_downtrend_late_long': ['asia', 'late'],
  'eth_bb_sideways_late_long': ['asia'],
  'eth_bb_below_ema_late_long': ['europe'],
};

async function main() {
  const filePath = path.join(process.cwd(), 'src/config/eth-strategies.ts');
  
  console.log('📂 读取 eth-strategies.ts...');
  let content = fs.readFileSync(filePath, 'utf-8');
  
  let updateCount = 0;
  
  for (const [strategyId, newSessions] of Object.entries(SESSION_UPDATES)) {
    // 构建新的 sessions 字符串
    const sessionsStr = `sessions: [${newSessions.map(s => `'${s}'`).join(', ')}]`;
    
    // 查找策略块并更新 sessions
    // 匹配模式: id: 'strategy_id', ... sessions: [...], ...
    const idPattern = `id: '${strategyId}'`;
    const idIndex = content.indexOf(idPattern);
    
    if (idIndex === -1) {
      console.log(`⚠️  未找到策略: ${strategyId}`);
      continue;
    }
    
    // 找到这个策略块的 sessions 行
    // 向后搜索找到 sessions: [...]
    const blockStart = idIndex;
    const nextIdIndex = content.indexOf("id: '", idIndex + 10);
    const blockEnd = nextIdIndex > 0 ? nextIdIndex : content.length;
    const block = content.substring(blockStart, blockEnd);
    
    // 匹配 sessions: [...] 模式
    const sessionsMatch = block.match(/sessions:\s*\[[^\]]*\]/);
    if (sessionsMatch) {
      const oldSessions = sessionsMatch[0];
      const newBlock = block.replace(oldSessions, sessionsStr);
      content = content.substring(0, blockStart) + newBlock + content.substring(blockEnd);
      console.log(`✅ ${strategyId}: ${oldSessions} -> ${sessionsStr}`);
      updateCount++;
    } else {
      console.log(`⚠️  未找到 sessions 字段: ${strategyId}`);
    }
  }
  
  console.log(`\n📝 写入更新后的文件...`);
  fs.writeFileSync(filePath, content, 'utf-8');
  
  console.log(`\n✅ 完成! 共更新 ${updateCount} 个策略的时段配置`);
}

main().catch(console.error);
