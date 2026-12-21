/* 自动生成，请勿手改。源：build-temp/gen-lane-baseline.js
 * 6 路算法样本外逐期回放统计，截至期 期 2207（1200 期）。
 * App 以此为起点做增量回放；数据变化超过预置末期时会自动补齐。
 */
window.LANE_BASELINE = {
  "throughTime": 1797806497679,
  "throughIssue": "期 2207",
  "records": 1200,
  "minHistory": 100,
  "redSide": 542,
  "validSide": 1085,
  "lanes": [
    {
      "name": "N-gram",
      "hit": 495,
      "n": 990
    },
    {
      "name": "马尔可夫",
      "hit": 514,
      "n": 997
    },
    {
      "name": "序列挖掘",
      "hit": 502,
      "n": 985
    },
    {
      "name": "贝叶斯",
      "hit": 506,
      "n": 997
    },
    {
      "name": "LSTM",
      "hit": 497,
      "n": 997
    },
    {
      "name": "滑动窗口",
      "hit": 505,
      "n": 992
    }
  ],
  "combo": {
    "hit": 506,
    "n": 997
  },
  "generatedAt": "2026-12-21T00:47:30.353Z"
};
