# src/regime_model.py
"""
Sniper Regime Model (v3.0)
基于微观结构特征 (Hurst, OFI) 的规则导向行情识别模型
替代传统的 HMM 模型，专为二元期权设计
"""

import os
import pandas as pd
import numpy as np
import joblib
from typing import Optional, Dict, List, Tuple
from loguru import logger
from pathlib import Path

# 模型存储路径
MODEL_DIR = Path(__file__).parent.parent / "models"

# v4.0 简化版: 只有 3 种行情
REGIME_NAMES = {
    0: "SIDEWAYS",   # 震荡 (观望)
    1: "BULLISH",    # 上涨 (做多)
    2: "BEARISH",    # 下跌 (做空)
}

# 中文名称映射
REGIME_CN_NAMES = {
    "SIDEWAYS": "震荡",
    "BULLISH": "上涨",
    "BEARISH": "下跌",
}

# 行情颜色映射 (3色)
REGIME_COLORS = {
    "SIDEWAYS": "#94A3B8",  # 灰色
    "BULLISH": "#22C55E",   # 绿色
    "BEARISH": "#EF4444",   # 红色
}

class RegimeModel:
    """
    Sniper Regime Model (Rule-Based)
    不再使用 HMM，而是基于统计阈值的规则判断
    """
    
    def __init__(self, n_states: int = 5):
        self.n_states = n_states
        
        # 统计阈值 (通过 train 学习)
        self.thresholds = {
            "vol_low": 0.0,
            "vol_high": 0.0,
            "ofi_std": 0.0,
            "hurst_mean": 0.5,
        }
        
        self.feature_columns: List[str] = []
        
    def train(
        self,
        df: pd.DataFrame,
        feature_columns: List[str],
        timeframe: str = "5m",
    ) -> bool:
        """
        '训练'模型 = 统计历史数据的分布，计算关键阈值
        """
        try:
            self.feature_columns = feature_columns
            suffix = f"_{timeframe}"
            
            # 提取关键特征
            vol_col = f"parkinson_vol{suffix}"
            ofi_col = f"ofi{suffix}"
            hurst_col = f"hurst{suffix}"
            
            if vol_col not in df.columns or ofi_col not in df.columns:
                logger.error("缺少必要的 Sniper 特征 (hurst, ofi, vol)")
                return False
                
            # 计算阈值
            # 波动率: 30分位作为静默线，75分位作为高波线
            self.thresholds["vol_low"] = df[vol_col].quantile(0.30)
            self.thresholds["vol_high"] = df[vol_col].quantile(0.75)
            
            # OFI: 计算标准差用于判断资金流强度
            self.thresholds["ofi_std"] = df[ofi_col].std()
            
            # Hurst: 均值 (通常在0.5左右，但不同标的可能不同)
            self.thresholds["hurst_mean"] = df[hurst_col].mean()
            
            logger.info(f"Sniper 模型校准完成: {self.thresholds}")
            return True
            
        except Exception as e:
            logger.error(f"模型校准失败: {e}")
            return False
            
    def predict(self, features_dict: dict, timeframe: str = "5m") -> Tuple[str, float, int]:
        """
        v4.0 简化版: 只返回 3 种行情 (BULLISH/BEARISH/SIDEWAYS)
        
        Args:
            features_dict: 单条数据的特征字典
            
        Returns:
            (RegimeName, Confidence, StateID)
        """
        suffix = f"_{timeframe}"
        
        # 提取特征值
        mom_3 = features_dict.get(f"mom_3{suffix}", 0)
        mom_6 = features_dict.get(f"mom_6{suffix}", 0)
        ofi = features_dict.get(f"ofi{suffix}", 0)  # CMF 资金流
        rsi = features_dict.get(f"rsi_14{suffix}", 50)
        adx = features_dict.get(f"adx{suffix}", 20)
        
        # 计分逻辑
        bullish_score = 0
        bearish_score = 0
        
        # 1. 短期动量 (mom_3) - 权重 2
        if mom_3 > 0.15:
            bullish_score += 2
        elif mom_3 < -0.15:
            bearish_score += 2
            
        # 2. 中期动量 (mom_6) - 权重 1
        if mom_6 > 0.25:
            bullish_score += 1
        elif mom_6 < -0.25:
            bearish_score += 1
            
        # 3. 资金流 CMF - 权重 1
        if ofi > 0.03:
            bullish_score += 1
        elif ofi < -0.03:
            bearish_score += 1
            
        # 4. RSI 辅助 - 权重 1
        if rsi > 55:
            bullish_score += 1
        elif rsi < 45:
            bearish_score += 1
        
        # 计算置信度 (0.5-0.9)
        max_score = max(bullish_score, bearish_score)
        confidence = min(0.5 + max_score * 0.1, 0.9)
        
        # 判决: 需要至少 2 分才确认方向
        if bullish_score >= 2 and bullish_score > bearish_score:
            return "BULLISH", confidence, 1
        elif bearish_score >= 2 and bearish_score > bullish_score:
            return "BEARISH", confidence, 2
        else:
            return "SIDEWAYS", 0.6, 0

    def predict_from_df(
        self,
        df: pd.DataFrame,
        timeframe: str = "5m",
    ) -> Tuple[str, float, int, dict]:
        """
        从 DataFrame 预测当前行情
        """
        from .compute_features import compute_features, compute_quick_features
        
        # 计算特征 (只需最后一行，但 nolds 需要历史数据，所以传入整个df)
        featured_df = compute_features(df, timeframe, dropna=False)
        
        if featured_df.empty:
            return "Unknown", 0.0, -1, {}
            
        # 获取最后一行特征
        last_row = featured_df.iloc[-1].to_dict()
        
        # 预测
        regime, confidence, state = self.predict(last_row, timeframe)
        
        # 获取显示特征
        quick_features = compute_quick_features(df, timeframe)
        
        return regime, confidence, state, quick_features
    
    def predict_batch(
        self,
        df: pd.DataFrame,
        timeframe: str = "5m",
    ) -> List[Dict]:
        """
        批量预测历史行情状态
        """
        from .compute_features import compute_features
        
        featured_df = compute_features(df, timeframe, dropna=False)
        if featured_df.empty:
            return []
            
        results = []
        
        # 获取时间戳
        if 'timestamp' in featured_df.columns:
            ts_col = featured_df['timestamp']
        else:
            ts_col = df['timestamp'].iloc[:len(featured_df)]
            
        timestamps = ts_col.values
        if hasattr(ts_col.iloc[0], 'timestamp'):
             timestamps = ts_col.apply(lambda x: int(x.timestamp())).values
             
        # 逐行预测
        # 性能优化: 将 DataFrame 转换为 dict 列表
        records = featured_df.to_dict('records')
        
        for i, row in enumerate(records):
            regime, confidence, state = self.predict(row, timeframe)
            
            # v4.0: regime 就是 direction
            results.append({
                "time": int(timestamps[i]) if i < len(timestamps) else 0,
                "regime": regime,
                "regime_cn": REGIME_CN_NAMES.get(regime, regime),
                "color": REGIME_COLORS.get(regime, "#94A3B8"),
                "confidence": round(confidence, 4),
                "state": state,
                "direction": regime,  # regime 就是 direction
            })
            
        return results

    def save(self, path: Optional[str] = None) -> bool:
        """保存模型 (主要是阈值)"""
        try:
            if path is None:
                path = MODEL_DIR
            
            path = Path(path)
            path.mkdir(parents=True, exist_ok=True)
            
            metadata = {
                "thresholds": self.thresholds,
                "feature_columns": self.feature_columns,
                "regime_names": REGIME_NAMES,
            }
            joblib.dump(metadata, path / "sniper_model_v3.joblib")
            
            logger.info(f"Sniper 模型保存到 {path}")
            return True
        except Exception as e:
            logger.error(f"保存失败: {e}")
            return False
    
    def load(self, path: Optional[str] = None) -> bool:
        """加载模型"""
        try:
            if path is None:
                path = MODEL_DIR
            
            path = Path(path)
            model_path = path / "sniper_model_v3.joblib"
            
            if not model_path.exists():
                logger.warning(f"模型文件不存在: {model_path}")
                # 尝试加载旧模型? 不，直接返回 False，让系统重新校准
                return False
                
            metadata = joblib.load(model_path)
            self.thresholds = metadata.get("thresholds", self.thresholds)
            self.feature_columns = metadata.get("feature_columns", [])
            
            logger.info(f"Sniper 模型已加载: {self.thresholds}")
            return True
        except Exception as e:
            logger.error(f"加载失败: {e}")
            return False


def get_regime_info(regime: str) -> dict:
    """获取行情的详细信息"""
    return {
        "name": regime,
        "name_cn": REGIME_CN_NAMES.get(regime, regime),
        "color": REGIME_COLORS.get(regime, "#64748B"),
    }

def determine_direction(features: dict, timeframe: str = "5m") -> str:
    """
    根据特征确定方向
    v3.0: 结合 CMF 和 动量
    
    支持两种 key 格式:
    - 简写: mom_3, ofi, macd_hist (compute_quick_features 返回)
    - 完整: mom_3_5m, ofi_5m (compute_features 返回)
    """
    suffix = f"_{timeframe}"
    
    # 尝试两种 key 格式
    def get_val(key: str, default: float = 0) -> float:
        val = features.get(key, None)
        if val is not None:
            return float(val) if not pd.isna(val) else default
        val = features.get(f"{key}{suffix}", None)
        if val is not None:
            return float(val) if not pd.isna(val) else default
        return default
    
    mom_3 = get_val("mom_3", 0)
    ofi = get_val("ofi", 0)
    mom_6 = get_val("mom_6", 0)
    
    bullish_score = 0
    bearish_score = 0
    
    # 1. 短期动量 (最快响应)
    if mom_3 > 0.2: bullish_score += 2
    elif mom_3 < -0.2: bearish_score += 2
    
    # 2. 中期动量 (趋势确认)
    if mom_6 > 0.3: bullish_score += 1
    elif mom_6 < -0.3: bearish_score += 1
    
    # 3. 资金流 CMF (确认)
    if ofi > 0.05: bullish_score += 1
    elif ofi < -0.05: bearish_score += 1
    
    if bullish_score > bearish_score and bullish_score >= 2:
        return "BULLISH"
    elif bearish_score > bullish_score and bearish_score >= 2:
        return "BEARISH"
    
    return "NEUTRAL"

def apply_fast_regime_override(regime: str, direction: str, features: dict) -> tuple:
    """
    快速覆盖逻辑 v3.0
    Sniper 已经是基于规则的，这里主要处理极端异常值
    """
    mom_3 = features.get("mom_3", 0)
    tr_instant = features.get("tr_instant", 1)
    
    new_regime = regime
    new_direction = direction
    reason = None
    
    # 瞬时巨量突破
    if abs(mom_3) > 1.0 and tr_instant > 2.0:
        new_regime = "Breakout"
        new_direction = "BULLISH" if mom_3 > 0 else "BEARISH"
        reason = f"瞬时突破: mom={mom_3:.1f}%, vol={tr_instant:.1f}x"
        
    return new_regime, new_direction, reason

# 全局模型实例
_model_instance: Optional[RegimeModel] = None

def get_model() -> RegimeModel:
    """获取全局模型实例"""
    global _model_instance
    if _model_instance is None:
        _model_instance = RegimeModel()
        _model_instance.load()
    return _model_instance

if __name__ == "__main__":
    # 测试代码
    pass
