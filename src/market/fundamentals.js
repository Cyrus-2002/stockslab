// 程序化虚构公司的模拟基本面。所有数字均为模拟设定，description: fictional。
// 口径：只描述过去四个季度的经营状态，不代表未来股价方向。

const round1 = (v) => Number(Number(v).toFixed(1));

const INDUSTRY_RULES = [
  {
    test: /星河|长风|远岫|北辰/,
    industry: '高端制造',
    businesses: ['精密结构件与工业自动化设备', '高端数控装备与伺服系统', '智能物流装备与工业机器人'],
    moat: ['公司深耕细分工艺十余年，核心客户认证周期长、切换成本高。', '自研关键零部件带来一定成本优势，毛利率长期高于同业平均水平。'],
    risk: ['下游资本开支具有周期性，订单波动会放大季度营收起伏。', '原材料价格与汇率变化可能侵蚀本已有限的制造利润。'],
  },
  {
    test: /云帆|霜叶/,
    industry: '新材料与新能源',
    businesses: ['锂电正极材料与回收业务', '光伏辅材与功能性薄膜', '储能电芯配套材料'],
    moat: ['公司掌握配方与量产工艺，已进入头部电池厂供应链。', '一体化产能布局降低了单位成本，形成一定规模壁垒。'],
    risk: ['行业扩产较快，价格竞争可能压缩单位盈利。', '技术路线切换存在不确定性，产线改造需要持续资本投入。'],
  },
  {
    test: /青禾|松间|白鹭/,
    industry: '医药生物',
    businesses: ['创新药研发与商业化', '体外诊断试剂与仪器', '特色原料药与制剂一体化'],
    moat: ['公司拥有多项在研管线与专利，研发团队稳定。', '院内渠道与学术推广体系构成一定的准入壁垒。'],
    risk: ['研发进度与审批节奏存在不确定性。', '集采与医保谈判可能压低产品价格与利润率。'],
  },
  {
    test: /海屿/,
    industry: '能源服务',
    businesses: ['油气工程服务与装备', '综合能源管理与运维', '天然气储运设施运营'],
    moat: ['公司具备稀缺的区域管网与长期服务合同。', '重资产运营带来较高的进入门槛与稳定现金流。'],
    risk: ['能源价格波动直接影响资本开支与项目回报。', '安全生产与环保合规要求趋严，可能推高运营成本。'],
  },
  {
    test: /明澈|赤霄|苍穹|潮汐/,
    industry: '电子与软件',
    businesses: ['光学元器件与模组', '工业软件与数据平台', '半导体封测配套材料'],
    moat: ['公司产品已导入头部终端客户，认证壁垒较高。', '研发投入占比持续领先，形成一定的技术积累。'],
    risk: ['下游消费电子需求波动较大，库存周期影响明显。', '客户集中度偏高，大客户订单变化会显著影响业绩。'],
  },
  {
    test: /锦澜|青柠/,
    industry: '消费与零售',
    businesses: ['品牌服饰与渠道零售', '休闲食品与连锁门店', '家居用品与电商运营'],
    moat: ['公司品牌在区域市场具备较高认知度与复购率。', '自建渠道与供应链带来一定的周转效率优势。'],
    risk: ['消费需求恢复节奏存在不确定性。', '线上流量成本上升，可能侵蚀渠道利润。'],
  },
  {
    test: /鲸落|玄鸟/,
    industry: '交通运输',
    businesses: ['综合物流与仓储网络', '航空货运与地面配送', '供应链代理与跨境运输'],
    moat: ['公司拥有覆盖主要经济区的仓配网络。', '长期客户合同与规模效应带来一定的成本优势。'],
    risk: ['燃油成本与运价波动直接影响利润率。', '宏观贸易景气度变化会传导至货量与单价。'],
  },
];

const DEFAULT_INDUSTRY = {
  industry: '综合制造',
  businesses: ['工业零部件与系统集成', '专用设备与配套服务', '智能制造解决方案'],
  moat: ['公司在细分领域积累了稳定的客户与工艺经验。', '交付能力与服务网络构成一定的竞争壁垒。'],
  risk: ['下游需求具有周期性，订单节奏存在波动。', '原材料与人工成本上升可能压缩利润空间。'],
};

const TONES = {
  T1: { trendCode: 'improving', growthBase: [-5, 0], growthStep: [7, 12], margin: [12, 18], roe: [11, 17], pe: [20, 34], pb: [2.2, 4.0], debt: [38, 56], cash: 'improving' },
  T2: { trendCode: 'improving', growthBase: [2, 8], growthStep: [4, 9], margin: [11, 17], roe: [10, 16], pe: [22, 36], pb: [2.4, 4.2], debt: [36, 54], cash: 'improving' },
  T3: { trendCode: 'stable', growthBase: [3, 9], growthStep: [-2, 2], margin: [9, 15], roe: [9, 14], pe: [16, 28], pb: [1.8, 3.2], debt: [40, 58], cash: 'stable' },
  T4: { trendCode: 'improving', growthBase: [-10, -4], growthStep: [9, 15], margin: [6, 12], roe: [6, 12], pe: [24, 40], pb: [2.0, 3.8], debt: [45, 62], cash: 'improving' },
  T5: { trendCode: 'weakening', growthBase: [8, 16], growthStep: [-13, -7], margin: [3, 9], roe: [4, 9], pe: [32, 58], pb: [2.8, 5.2], debt: [58, 74], cash: 'weakening' },
  T6: { trendCode: 'stable', growthBase: [0, 6], growthStep: [-3, 3], margin: [8, 14], roe: [7, 12], pe: [20, 36], pb: [1.6, 3.0], debt: [42, 64], cash: 'stable' },
};

const CASH_LABELS = {
  improving: { label: '改善', note: '经营现金流净额连续抬升，回款质量好于去年同期。' },
  stable: { label: '平稳', note: '经营现金流与净利润大体匹配，未见明显异常。' },
  weakening: { label: '走弱', note: '经营现金流净额同比下降，应收账款周转放慢。' },
};

function industryOf(alias = '') {
  return INDUSTRY_RULES.find((rule) => rule.test.test(alias)) || DEFAULT_INDUSTRY;
}

function trendLabelOf(code) {
  if (code === 'improving') return '改善';
  if (code === 'weakening') return '走弱';
  return '平稳';
}

export function buildFundamentals(rng, { scriptId, alias } = {}) {
  const tone = TONES[scriptId] || TONES.T3;
  const industry = industryOf(alias);
  const business = rng.pick(industry.businesses);

  const growthBase = rng.uniform(...tone.growthBase);
  const growthStep = rng.uniform(...tone.growthStep);
  const growthOldestToLatest = [];
  for (let i = 0; i < 4; i += 1) growthOldestToLatest.push(growthBase + growthStep * i);

  const marginBase = rng.uniform(...tone.margin);
  const marginDrift = tone.trendCode === 'improving' ? 1.2 : tone.trendCode === 'weakening' ? -1.4 : 0;
  const marginOldestToLatest = [];
  for (let i = 0; i < 4; i += 1) marginOldestToLatest.push(marginBase + marginDrift * (i - 1.5));

  const periods = ['2025Q4', '2025Q3', '2025Q2', '2025Q1'];
  const quarters = periods.map((period, i) => ({
    period,
    revenueYoYPct: round1(growthOldestToLatest[3 - i]),
    netMarginPct: round1(marginOldestToLatest[3 - i]),
  }));

  const latestGrowth = quarters[0].revenueYoYPct;
  const oldestGrowth = quarters[3].revenueYoYPct;
  const cash = CASH_LABELS[tone.cash] || CASH_LABELS.stable;
  const trendLabel = trendLabelOf(tone.trendCode);

  return {
    disclosure: 'fictional',
    label: '模拟基本面',
    industry: industry.industry,
    mainBusiness: business,
    trendCode: tone.trendCode,
    trendLabel,
    quarters,
    latestRevenueYoYPct: latestGrowth,
    oldestRevenueYoYPct: oldestGrowth,
    netMarginPct: quarters[0].netMarginPct,
    roePct: round1(rng.uniform(...tone.roe)),
    pe: round1(rng.uniform(...tone.pe)),
    pb: round1(rng.uniform(...tone.pb)),
    debtRatioPct: round1(rng.uniform(...tone.debt)),
    operatingCashFlowTrend: { code: tone.cash, label: cash.label, note: cash.note },
    moat: industry.moat.join(''),
    risk: industry.risk.join(''),
    summary: `近四季营收同比由 ${oldestGrowth.toFixed(1)}% 变为 ${latestGrowth.toFixed(1)}%，最新净利率 ${quarters[0].netMarginPct.toFixed(1)}%，经营现金流${cash.label}。`,
    note: '本股为程序化虚构公司，财务数据为模拟设定，不对应任何真实上市公司，也不构成任何投资建议。',
    caveat: '基本面描述的是过去四个季度的经营状态，不代表未来股价方向，也不等于短期价格方向；请结合技术面与失效条件独立判断。',
    asOf: `${periods[0]}（模拟）`,
    periodLabel: `${periods[3]} ~ ${periods[0]}`,
  };
}
