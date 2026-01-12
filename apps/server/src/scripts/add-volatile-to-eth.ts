/**
 * 批量为没有行情因子的 ETH 策略添加 volatile 因子
 * 原因：90天回测数据显示 ETH 几乎全是 VOLATILE 行情，
 * 所以这些策略只在 VOLATILE 下被验证过
 */

import * as fs from 'fs';
import * as path from 'path';

async function main() {
  const filePath = path.join(process.cwd(), 'src/config/eth-strategies.ts');
  
  console.log('📂 读取 eth-strategies.ts...');
  let content = fs.readFileSync(filePath, 'utf-8');
  
  // 匹配所有 factors: [...] 行
  const factorsRegex = /factors:\s*\[([^\]]*)\]/g;
  
  let updateCount = 0;
  
  content = content.replace(factorsRegex, (match, factorsContent) => {
    // 检查是否已有行情因子
    const hasRegimeFactor = /['"]?(sideways|volatile|bullish_regime|bearish_regime)['"]?/.test(factorsContent);
    
    if (hasRegimeFactor) {
      // 已有行情因子，不修改
      return match;
    }
    
    // 添加 volatile 因子
    const trimmed = factorsContent.trim();
    if (trimmed.endsWith(',')) {
      // 已有逗号结尾
      updateCount++;
      return `factors: [${trimmed} 'volatile']`;
    } else if (trimmed.length > 0) {
      // 需要添加逗号
      updateCount++;
      return `factors: [${trimmed}, 'volatile']`;
    }
    
    return match;
  });
  
  console.log(`\n📝 写入更新后的文件...`);
  fs.writeFileSync(filePath, content, 'utf-8');
  
  console.log(`\n✅ 完成! 共为 ${updateCount} 个策略添加了 volatile 因子`);
}

main().catch(console.error);
