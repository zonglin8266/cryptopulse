/**
 * 修复 ETH 策略行情因子
 * 
 * 根据 90 天回测结果（使用优化后的行情判断逻辑）：
 * - 做多策略在 BEARISH 行情表现最好（抄底）
 * - 做空策略在 BULLISH/VOLATILE 行情表现好
 * 
 * 步骤：
 * 1. 移除之前批量添加的 volatile 因子
 * 2. 根据实际回测结果添加正确的行情因子（胜率>=65%且样本>=10）
 */

import * as fs from 'fs';
import * as path from 'path';

// 根据90天回测结果，胜率>=65%且样本>=10的策略
const REGIME_UPDATES: Record<string, string> = {
  // 做多策略 - BEARISH 行情最佳 (抄底策略)
  'eth_bb_mom5_late_long': 'bearish_regime',        // BEAR 82%, 22笔
  'eth_bb_mom10_late_long': 'bearish_regime',       // BEAR 82%, 22笔  
  'eth_bb_ema_late_long': 'bearish_regime',         // BEAR 78%, 23笔
  'eth_ema_bb_late_long': 'bearish_regime',         // BEAR 78%, 23笔
  'eth_bb_mom5_neg_late_long': 'bearish_regime',    // BEAR 78%, 23笔
  'eth_bb_late_long': 'bearish_regime',             // BEAR 78%, 23笔
  'eth_bb_downtrend_late_long': 'bearish_regime',   // BEAR 78%, 23笔
  'eth_bb_below_mom5_late_long': 'bearish_regime',  // BEAR 76%, 17笔
  'eth_mom10_lowvol_long': 'bearish_regime',        // BEAR 74%, 19笔
  'eth_mom5_volspike_late_long': 'bearish_regime',  // BEAR 67%, 12笔
  
  // 做空策略 - VOLATILE 行情最佳
  'eth_doji_uptrend_short': 'volatile',             // VOL 68%, 79笔
  'eth_mom5_doji_short': 'volatile',                // VOL 66%, 47笔
  'eth_mom5_pos_doji_short': 'volatile',            // VOL 63%, 51笔
  
  // 做空策略 - BULLISH 行情最佳 (逃顶策略)
  'eth_bb_above_europe_short': 'bullish_regime',    // BULL 67%, 15笔
  
  // 做多策略 - SIDEWAYS 行情最佳
  'eth_ema_hammer_long': 'sideways',                // SIDE 64%, 14笔
  'eth_bb_above_uptrend_short': 'sideways',         // SIDE 67%, 15笔
};

async function main() {
  const filePath = path.join(process.cwd(), 'src/config/eth-strategies.ts');
  
  console.log('📂 读取 eth-strategies.ts...');
  let content = fs.readFileSync(filePath, 'utf-8');
  
  // 第一步：移除所有错误添加的 volatile 因子
  console.log('\n🧹 移除错误添加的 volatile 因子...');
  
  // 匹配 , 'volatile'] 或 'volatile', 模式
  let removeCount = 0;
  content = content.replace(/, 'volatile'\]/g, (match) => {
    removeCount++;
    return ']';
  });
  content = content.replace(/'volatile', /g, (match) => {
    removeCount++;
    return '';
  });
  
  console.log(`   移除了 ${removeCount} 处 volatile 因子`);
  
  // 第二步：添加正确的行情因子
  console.log('\n📝 添加正确的行情因子...');
  
  let addCount = 0;
  for (const [strategyId, regimeFactor] of Object.entries(REGIME_UPDATES)) {
    const idPattern = `id: '${strategyId}'`;
    const idIndex = content.indexOf(idPattern);
    
    if (idIndex === -1) {
      console.log(`   ⚠️ 未找到策略: ${strategyId}`);
      continue;
    }
    
    // 找到这个策略块的 factors 行
    const blockStart = idIndex;
    const nextIdIndex = content.indexOf("id: '", idIndex + 10);
    const blockEnd = nextIdIndex > 0 ? nextIdIndex : content.length;
    const block = content.substring(blockStart, blockEnd);
    
    // 检查是否已有该行情因子
    if (block.includes(`'${regimeFactor}'`)) {
      console.log(`   ✓ ${strategyId} 已有 ${regimeFactor}`);
      continue;
    }
    
    // 检查是否已有其他行情因子
    const hasRegime = block.includes("'sideways'") || 
                      block.includes("'volatile'") || 
                      block.includes("'bullish_regime'") || 
                      block.includes("'bearish_regime'");
    
    if (hasRegime) {
      console.log(`   ⚠️ ${strategyId} 已有其他行情因子，跳过`);
      continue;
    }
    
    // 添加行情因子
    const factorsMatch = block.match(/factors:\s*\[([^\]]*)\]/);
    if (factorsMatch) {
      const oldFactors = factorsMatch[0];
      const factorsContent = factorsMatch[1].trim();
      const newFactors = `factors: [${factorsContent}, '${regimeFactor}']`;
      const newBlock = block.replace(oldFactors, newFactors);
      content = content.substring(0, blockStart) + newBlock + content.substring(blockEnd);
      console.log(`   ✅ ${strategyId}: 添加 ${regimeFactor}`);
      addCount++;
    }
  }
  
  console.log(`\n📝 写入更新后的文件...`);
  fs.writeFileSync(filePath, content, 'utf-8');
  
  console.log(`\n✅ 完成!`);
  console.log(`   - 移除 ${removeCount} 处错误的 volatile`);
  console.log(`   - 添加 ${addCount} 个正确的行情因子`);
}

main().catch(console.error);
