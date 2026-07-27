# src/regime_cache.py
"""
行情缓存存储服务
使用 SQLite 存储预计算的行情数据，避免重复计算
"""

import sqlite3
from pathlib import Path
from typing import Optional, List, Dict
from datetime import datetime
from loguru import logger

# 数据库路径
DB_DIR = Path(__file__).parent.parent / "data"
DB_PATH = DB_DIR / "regime_cache.db"


class RegimeCacheService:
    """行情缓存服务"""
    
    def __init__(self):
        self.db_path = DB_PATH
        self._init_db()
    
    def _init_db(self):
        """初始化数据库表"""
        DB_DIR.mkdir(parents=True, exist_ok=True)
        
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        
        # 创建行情缓存表
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS regime_cache (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                symbol TEXT NOT NULL,
                timeframe TEXT NOT NULL,
                timestamp INTEGER NOT NULL,
                regime TEXT NOT NULL,
                regime_cn TEXT NOT NULL,
                color TEXT NOT NULL,
                confidence REAL NOT NULL,
                state INTEGER NOT NULL,
                direction TEXT DEFAULT 'NEUTRAL',
                created_at TEXT DEFAULT CURRENT_TIMESTAMP,
                UNIQUE(symbol, timeframe, timestamp)
            )
        """)
        
        # 创建索引
        cursor.execute("""
            CREATE INDEX IF NOT EXISTS idx_regime_lookup 
            ON regime_cache(symbol, timeframe, timestamp)
        """)
        
        # 添加 direction 列 (如果表已存在但缺少该列)
        try:
            cursor.execute("ALTER TABLE regime_cache ADD COLUMN direction TEXT DEFAULT 'NEUTRAL'")
            logger.info("已添加 direction 列")
        except sqlite3.OperationalError:
            pass  # 列已存在
        
        conn.commit()
        conn.close()
        logger.info(f"行情缓存数据库初始化完成: {self.db_path}")
    
    def get_latest_timestamp(self, symbol: str, timeframe: str) -> Optional[int]:
        """获取某个 symbol+timeframe 的最新时间戳"""
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        
        cursor.execute("""
            SELECT MAX(timestamp) FROM regime_cache 
            WHERE symbol = ? AND timeframe = ?
        """, (symbol, timeframe))
        
        result = cursor.fetchone()
        conn.close()
        
        return result[0] if result and result[0] else None
    
    def get_regimes(
        self, 
        symbol: str, 
        timeframe: str, 
        limit: int = 500,
        start_time: Optional[int] = None,
        end_time: Optional[int] = None,
    ) -> List[Dict]:
        """
        获取行情缓存数据
        
        Args:
            symbol: 交易对
            timeframe: 时间周期
            limit: 返回数量
            start_time: 开始时间戳 (Unix 秒)
            end_time: 结束时间戳 (Unix 秒)
        """
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        cursor = conn.cursor()
        
        query = """
            SELECT timestamp as time, regime, regime_cn, color, confidence, state, direction 
            FROM regime_cache 
            WHERE symbol = ? AND timeframe = ?
        """
        params = [symbol, timeframe]
        
        if start_time:
            query += " AND timestamp >= ?"
            params.append(start_time)
        
        if end_time:
            query += " AND timestamp <= ?"
            params.append(end_time)
        
        query += " ORDER BY timestamp DESC LIMIT ?"
        params.append(limit)
        
        cursor.execute(query, params)
        rows = cursor.fetchall()
        conn.close()
        
        # 转换为字典列表，并按时间升序返回
        results = [dict(row) for row in rows]
        results.reverse()
        return results
    
    def save_regimes(self, symbol: str, timeframe: str, regimes: List[Dict]) -> int:
        """
        批量保存行情数据
        
        Args:
            symbol: 交易对
            timeframe: 时间周期
            regimes: 行情数据列表
            
        Returns:
            插入的记录数
        """
        if not regimes:
            return 0
        
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        
        inserted = 0
        for r in regimes:
            try:
                cursor.execute("""
                    INSERT OR IGNORE INTO regime_cache 
                    (symbol, timeframe, timestamp, regime, regime_cn, color, confidence, state, direction)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                """, (
                    symbol,
                    timeframe,
                    r.get("time", 0),
                    r.get("regime", "Unknown"),
                    r.get("regime_cn", "未知"),
                    r.get("color", "#64748B"),
                    r.get("confidence", 0),
                    r.get("state", -1),
                    r.get("direction", "NEUTRAL"),
                ))
                if cursor.rowcount > 0:
                    inserted += 1
            except Exception as e:
                logger.warning(f"保存行情数据失败: {e}")
        
        conn.commit()
        conn.close()
        
        if inserted > 0:
            logger.info(f"保存 {symbol} {timeframe} 行情数据 {inserted} 条")
        
        return inserted
    
    def get_cache_stats(self) -> Dict:
        """获取缓存统计信息"""
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        
        cursor.execute("""
            SELECT symbol, timeframe, COUNT(*) as count, 
                   MIN(timestamp) as earliest, MAX(timestamp) as latest
            FROM regime_cache
            GROUP BY symbol, timeframe
        """)
        
        rows = cursor.fetchall()
        conn.close()
        
        stats = {}
        for row in rows:
            key = f"{row[0]}_{row[1]}"
            stats[key] = {
                "symbol": row[0],
                "timeframe": row[1],
                "count": row[2],
                "earliest": row[3],
                "latest": row[4],
            }
        
        return stats
    
    def clear_cache(self, symbol: Optional[str] = None, timeframe: Optional[str] = None):
        """清除缓存"""
        conn = sqlite3.connect(self.db_path)
        cursor = conn.cursor()
        
        if symbol and timeframe:
            cursor.execute(
                "DELETE FROM regime_cache WHERE symbol = ? AND timeframe = ?",
                (symbol, timeframe)
            )
        elif symbol:
            cursor.execute("DELETE FROM regime_cache WHERE symbol = ?", (symbol,))
        else:
            cursor.execute("DELETE FROM regime_cache")
        
        deleted = cursor.rowcount
        conn.commit()
        conn.close()
        
        logger.info(f"清除行情缓存 {deleted} 条")
        return deleted


# 全局单例
regime_cache = RegimeCacheService()
