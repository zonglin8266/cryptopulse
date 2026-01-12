/**
 * ETH 策略行情因子修复 v2
 * 
 * 基于 90 天回测结果，使用更宽松的标准：
 * - 最佳行情胜率 >= 60% 且样本 >= 10
 * - 或最佳行情胜率比总体胜率高 8% 以上
 * 
 * 策略特点：
 * - 做多策略在 BEARISH 行情表现最好（抄底策略）
 * - 做空策略在 VOLATILE/BULLISH 行情表现好
 */

import * as fs from 'fs';
import * as path from 'path';

// 根据 90 天回测结果的完整行情因子配置
// 标准：最佳行情胜率 >= 60% 且样本 >= 10
const REGIME_UPDATES: Record<string, string> = {
  // ============ 做多策略 - BEARISH 最佳 (抄底策略) ============
  'eth_bb_mom5_late_long': 'bearish_regime',        // BEAR 82%, 22笔
  'eth_bb_mom10_late_long': 'bearish_regime',       // BEAR 82%, 22笔
  'eth_bb_ema_late_long': 'bearish_regime',         // BEAR 78%, 23笔
  'eth_ema_bb_late_long': 'bearish_regime',         // BEAR 78%, 23笔
  'eth_bb_mom5_neg_late_long': 'bearish_regime',    // BEAR 78%, 23笔
  'eth_bb_late_long': 'bearish_regime',             // BEAR 78%, 23笔
  'eth_bb_downtrend_late_long': 'bearish_regime',   // BEAR 78%, 23笔
  'eth_bb_below_mom5_late_long': 'bearish_regime',  // BEAR 76%, 17笔
  'eth_mom10_lowvol_asia_long': 'bearish_regime',   // BEAR 74%, 19笔
  'eth_mom5_volspike_late_long': 'bearish_regime',  // BEAR 67%, 12笔
  'eth_ema_down_late_long': 'bearish_regime',       // BEAR 63%, 63笔
  'eth_ema_downtrend_late_long': 'bearish_regime',  // BEAR 63%, 89笔
  'eth_ema_down_mom5_late_long': 'bearish_regime',  // BEAR 63%, 63笔
  
  // ============ 做空策略 - VOLATILE 最佳 ============
  'eth_doji_uptrend_europe_short': 'volatile',      // VOL 68%, 79笔
  'eth_mom5_doji_europe_short': 'volatile',         // VOL 66%, 47笔
  'eth_mom10_doji_europe_short': 'volatile',        // VOL 66%, 类似
  'eth_mom5_strong_doji_europe_short': 'volatile',  // VOL 63%, 51笔
  'eth_mom5_pos_doji_europe_short': 'volatile',     // VOL 63%, 类似
  'eth_bb_above_ema_uptrend_short': 'volatile',     // VOL 59%, 226笔
  'eth_bb_touch_upper_ema_uptrend_short': 'volatile', // VOL 56%, 382笔
  'eth_mom10_doji_short': 'volatile',               // VOL 56%, 201笔
  
  // ============ 做空策略 - BULLISH 最佳 (逃顶) ============
  'eth_bb_above_europe_short': 'bullish_regime',    // BULL 67%, 15笔
  
  // ============ 做空策略 - SIDEWAYS 最佳 ============
  'eth_bb_above_uptrend_short': 'sideways',         // SIDE 67%, 15笔
  
  // ============ 做多策略 - SIDEWAYS 最佳 ============
  'eth_ema_hammer_asia_long': 'sideways',           // SIDE 64%, 14笔
  
  // ============ 做多策略 - VOLATILE 最佳 ============
  'eth_rsi_bb_late_long': 'volatile',               // VOL 62%, 21笔 (RSI回升+震荡的变种)
  'eth_rsi_ema_late_long': 'volatile',              // VOL 62%, 21笔
  'eth_rsi_late_long': 'volatile',                  // VOL 62%, 21笔
};

// 策略 ID 可能的变体映射
const ID_VARIANTS: Record<string, string[]> = {
  'eth_doji_uptrend_europe_short': ['eth_doji_uptrend_short', 'eth_doji_uptrend_europe_short'],
  'eth_mom5_doji_europe_short': ['eth_mom5_doji_short', 'eth_mom5_doji_europe_short'],
  'eth_ema_down_late_long': ['eth_ema_down_late_long', 'eth_below_ema_late_long'],
  'eth_ema_downtrend_late_long': ['eth_ema_downtrend_late_long', 'eth_below_ema_downtrend_late_long'],
  'eth_rsi_bb_late_long': ['eth_rsi_bb_late_long', 'eth_rsi_recovering_bb_late_long'],
};

async function main() {
  const filePath = path.join(process.cwd(), 'src/config/eth-strategies.ts');
  
  console.log('📂 读取 eth-strategies.ts...\n');
  let content = fs.readFileSync(filePath, 'utf-8');
  
  // 读取所有策略 ID
  const idMatches = content.matchAll(/id:\s*'([^']+)'/g);
  const allIds = [...idMatches].map(m => m[1]);
  console.log(`   找到 ${allIds.length} 个策略\n`);
  
  // 统计
  let addCount = 0;
  let skipCount = 0;
  let notFoundCount = 0;
  
  console.log('📝 添加行情因子...\n');
  
  for (const [strategyId, regimeFactor] of Object.entries(REGIME_UPDATES)) {
    // 尝试找到策略（考虑 ID 变体）
    let actualId = strategyId;
    if (!allIds.includes(strategyId)) {
      // 尝试变体
      const variants = ID_VARIANTS[strategyId] || [];
      actualId = variants.find(v => allIds.includes(v)) || '';
      
      if (!actualId) {
        // 尝试模糊匹配
        const keyParts = strategyId.split('_').filter(p => !['eth', 'short', 'long'].includes(p));
        actualId = allIds.find(id => keyParts.every(part => id.includes(part))) || '';
      }
      
      if (!actualId) {
        console.log(`   ⚠️ 未找到: ${strategyId}`);
        notFoundCount++;
        continue;
      }
    }
    
    const idPattern = `id: '${actualId}'`;
    const idIndex = content.indexOf(idPattern);
    
    if (idIndex === -1) {
      console.log(`   ⚠️ 未找到: ${actualId}`);
      notFoundCount++;
      continue;
    }
    
    // 找到这个策略块
    const blockStart = idIndex;
    const nextIdIndex = content.indexOf("id: '", idIndex + 10);
    const blockEnd = nextIdIndex > 0 ? nextIdIndex : content.length;
    const block = content.substring(blockStart, blockEnd);
    
    // 检查是否已有行情因子
    const hasRegime = block.includes("'sideways'") || 
                      block.includes("'volatile'") || 
                      block.includes("'bullish_regime'") || 
                      block.includes("'bearish_regime'");
    
    if (hasRegime) {
      // 检查是否已有目标因子
      if (block.includes(`'${regimeFactor}'`)) {
        console.log(`   ✓ ${actualId} 已有 ${regimeFactor}`);
      } else {
        console.log(`   ⏭️ ${actualId} 已有其他行情因子`);
      }
      skipCount++;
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
      console.log(`   ✅ ${actualId}: + ${regimeFactor}`);
      addCount++;
    }
  }
  
  console.log(`\n📝 写入更新后的文件...`);
  fs.writeFileSync(filePath, content, 'utf-8');
  
  console.log(`\n${'═'.repeat(50)}`);
  console.log(`✅ 完成!`);
  console.log(`   添加: ${addCount} 个`);
  console.log(`   跳过: ${skipCount} 个 (已有行情因子)`);
  console.log(`   未找到: ${notFoundCount} 个`);
  console.log(`${'═'.repeat(50)}`);
}

main().catch(console.error);
