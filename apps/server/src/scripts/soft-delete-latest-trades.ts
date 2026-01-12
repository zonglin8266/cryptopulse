import * as lancedb from '@lancedb/lancedb';
import * as path from 'path';

interface VectorRecord {
  id: string;
  timestamp: number;
  result: string;
}

async function main() {
  const dbPath = path.join(process.cwd(), 'data', 'trades');
  const tableName = 'trade_decisions';

  console.log('🔍 Connecting to LanceDB at', dbPath);
  const db = await lancedb.connect(dbPath);
  const table = await db.openTable(tableName);

  // 这里根据已经确认的 ID 进行物理删除（BTCUSDT 对应截图中的 4 条）
  const ids = [
    'BTCUSDT-10m-1768144203339',
    'BTCUSDT-10m-1768143242192',
    'BTCUSDT-10m-1768142402637',
    'BTCUSDT-10m-1768141804635',
  ];

  console.log('即将从 LanceDB 中物理删除的交易 ID:', ids);

  for (const id of ids) {
    const where = `id = '${id}'`;
    console.log('Deleting where:', where);
    // 使用 LanceDB 的 delete(where: string) API 进行硬删除
    await (table as any).delete(where);
  }

  console.log('✅ 已从 LanceDB 中物理删除指定的 4 条 BTCUSDT 记录');
}

main().catch((err) => {
  console.error('❌ 删除失败:', err);
  process.exit(1);
});