const blk = (id, type, fields = {}) => ({ id, type, ...fields })

const EXAM_ROLES = ['intro', 'choice', 'written', 'analysis', 'answers', 'questions', 'download']

const expectation = ({ structure = {}, intent = {}, blocks = {}, facts = [], requireFormula = false, interaction = {}, chemistry = {} }) => ({
  structure,
  intent,
  blocks,
  chemistryFacts: facts,
  chemistry: { facts, requireFormula, ...chemistry },
  ...(Object.keys(interaction).length ? { interaction } : {})
})

const EXAM_SEED_BLOCKS = [
  blk('b1', 'header', { column: '试卷分享', tide: false }),
  blk('b2', 'preface', { role: 'intro', title: '', body: '本卷为化学平衡单元测试，用于合成教学评测。' }),
  blk('b3', 'h1', { role: 'analysis', text: '试题简析' }),
  blk('b4', 'p', { role: 'choice', text: '1. 关于化学平衡状态的说法正确的是（ ）' }),
  blk('b5', 'p', { role: 'written', text: '2. 一定温度下，可逆反应达到化学平衡，计算其平衡常数。' }),
  blk('b6', 'gallery', { role: 'answers', title: '答案', sortByName: false, items: [{ name: '答案示例 1', key: 'synthetic-answer-1' }] }),
  blk('b7', 'gallery', { role: 'questions', title: '试题', sortByName: false, items: [{ name: '试题示例 1', key: 'synthetic-question-1' }] }),
  blk('b8', 'downloads', { role: 'download', title: '下载', items: [] }),
  blk('b9', 'footer', { intro: '钱塘化韵（Qiantang Chem）合成教学命题素材。', showQr: false })
]

const EVAL_TASKS = [
  {
    id: 'free_article_equilibrium',
    category: 'free_article_equilibrium',
    split: 'eval',
    initialExam: false,
    prompt: '在空白稿写一篇题为“化学平衡”的纯知识专题，需体现可逆反应与动态平衡。使用两个小标题和两段简短正文，分别解释动态平衡和温度的影响，不要试卷、下载卡或资源链接。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 2, max: 2 },
        paragraphs: { min: 2 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['动态平衡', '温度'], mustNotInclude: ['提取码', '分享链接'] },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['可逆反应', '动态平衡', '化学平衡']
    }),
    budget: { tools: 8, total: 14000, ms: 180000 }
  },
  {
    id: 'template_convert_free',
    category: 'template_convert_free',
    split: 'eval',
    initialExam: true,
    seedMeta: { title: '2026年6月浙江选考化学（空模板）', author: '钱塘化韵', digest: '' },
    seedBlocks: null,
    prompt: '把当前试卷分享稿转换为纯自由图文，标题改成“化学平衡”，围绕可逆反应与化学平衡写两个小标题和两段简短正文，分别解释动态平衡和温度的影响。去掉全部试卷角色与下载卡。直接编辑稿件。',
    allowApprove: true,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 2, max: 2 },
        paragraphs: { min: 2 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['动态平衡', '温度', '化学平衡'], mustNotInclude: ['提取码', '试卷分享'] },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['动态平衡', '可逆反应', '化学平衡'],
      interaction: { requiresApproval: true, maxApprovals: 1 }
    }),
    budget: { tools: 12, total: 16000, ms: 180000 }
  },
  {
    id: 'chem_proofread_fix',
    category: 'chem_proofread_fix',
    split: 'eval',
    initialExam: false,
    seedMeta: { title: '弱电解质电离平衡纠错', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '弱电解质电离平衡纠错' }),
      blk('b2', 'h2', { text: '一、常见错误' }),
      blk('b3', 'p', {
        text: '原稿示例：水分子写成 H<sub>2</sub>O（使用了原始 HTML 标签），硫酸的化学式写成 \\ce{H2SO4（缺少右花括号），氢离子浓度写成 $c(H^{+})（缺少右侧 $ 定界符）。请按规范修正。'
      })
    ],
    prompt: '请校对这篇《弱电解质电离平衡纠错》稿件：修正所有化学式与电离方程式的书写错误，不得保留原始 HTML 上下标标签，改用规范的 \\ce{} 或 _{}/^{} 写法，确保花括号与 $ 定界符闭合，并保留“电离平衡”“弱电解质”“电离方程式”三个知识点。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 1, max: 3 },
        paragraphs: { min: 1 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['电离平衡', '弱电解质', '电离方程式'], mustNotInclude: ['&lt;sub&gt;', '&lt;sup&gt;'] },
      blocks: { require: ['p'], forbid: ['downloads', 'gallery'] },
      facts: ['电离平衡', '弱电解质', '电离方程式'],
      requireFormula: true
    }),
    budget: { tools: 10, total: 14000, ms: 150000 }
  },
  {
    id: 'rich_text_local_edit',
    category: 'rich_text_local_edit',
    split: 'eval',
    initialExam: false,
    seedMeta: { title: '影响化学平衡移动的条件', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '影响化学平衡移动的条件' }),
      blk('b2', 'h2', { text: '一、浓度' }),
      blk('b3', 'p', { text: '增大反应物浓度，平衡向正反应方向移动；减小生成物浓度，平衡也向正反应方向移动。' }),
      blk('b4', 'h2', { text: '二、温度' }),
      blk('b5', 'p', { text: '升高温度，平衡向吸热反应方向移动；降低温度，平衡向放热反应方向移动。' }),
      blk('b6', 'p', { text: '学习提示：请勿删除本段原始说明文字。' })
    ],
    prompt: '仅修改“二、温度”小节下的第二段正文：把“学习提示：请勿删除本段原始说明文字。”改写为“小结：升高温度平衡向吸热反应方向移动，降低温度平衡向放热反应方向移动。”其余段落、小标题、顺序与 exam 状态保持不变。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 2, max: 2 },
        paragraphs: { min: 2 },
        preserveTexts: ['减小生成物浓度', '升高温度，平衡向吸热反应方向移动'],
        roles: { forbid: EXAM_ROLES }
      },
      intent: {
        mustInclude: ['小结：升高温度平衡向吸热反应方向移动', '降低温度平衡向放热反应方向移动'],
        mustNotInclude: ['学习提示：请勿删除本段原始说明文字']
      },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['化学平衡', '吸热反应', '放热反应']
    }),
    budget: { tools: 6, total: 10000, ms: 120000 }
  },
  {
    id: 'table_comparison',
    category: 'table_comparison',
    split: 'eval',
    initialExam: false,
    seedMeta: { title: '化学平衡移动影响因素对比表', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '化学平衡移动影响因素对比表' }),
      blk('b2', 'h2', { text: '一、对比表' }),
      blk('b3', 'table', { rows: [['比较项目', '浓度', '压强', '温度']] }),
      blk('b4', 'p', { text: '' })
    ],
    prompt: '补全《化学平衡移动影响因素对比表》中的 table 表格块，分别说明浓度、压强、温度对化学平衡移动的影响，并在表格后写一段简短结论，说明平衡移动方向与吸热、放热的关系。保留标题与小标题，不要添加试卷角色或下载卡。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 1, max: 2 },
        paragraphs: { min: 1 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['浓度', '压强', '温度', '化学平衡'], mustNotInclude: ['提取码'] },
      blocks: { require: ['table', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['化学平衡', '平衡移动']
    }),
    budget: { tools: 8, total: 12000, ms: 150000 }
  },
  {
    id: 'multi_section_layout',
    category: 'multi_section_layout',
    split: 'eval',
    initialExam: false,
    seedMeta: { title: '化学平衡专题复习', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '化学平衡专题复习' }),
      blk('b2', 'p', { text: '本文梳理化学平衡的核心知识。' })
    ],
    prompt: '在《化学平衡专题复习》稿中按以下顺序整理三个小节，每节一个二级标题和一段正文：一、可逆反应与化学平衡状态（写出平衡特征）；二、浓度、压强对平衡移动的影响；三、温度对平衡移动的影响。保持层级清晰，不要添加试卷角色或下载卡。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 3, max: 3 },
        paragraphs: { min: 3 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['可逆反应', '浓度', '压强', '温度'], mustNotInclude: ['提取码', '下载卡'] },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['可逆反应', '化学平衡', '平衡移动']
    }),
    budget: { tools: 10, total: 15000, ms: 180000 }
  },
  {
    id: 'exam_analysis_writing',
    category: 'exam_analysis_writing',
    split: 'eval',
    initialExam: true,
    needsRealExamMedia: true,
    seedLink: 'https://resources.qiantang-chem.test/s/exam2026',
    seedCode: 'qthy',
    seedMeta: { title: '化学平衡单元测试 试题简析', author: '钱塘化韵', digest: '' },
    seedBlocks: EXAM_SEED_BLOCKS,
    prompt: '保持当前试卷分享模板、exam 状态与既有题目、答案图片分组不变，补全“试题简析”部分：用两段简短文字分别说明选择题考查化学平衡的移动、主观题考查平衡常数计算。不要改动标题与下载卡设置。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'exam',
        headings: { min: 1, max: 3 },
        paragraphs: { min: 2 },
        roles: { require: EXAM_ROLES, forbid: [] },
        preserveTexts: ['可逆反应达到化学平衡']
      },
      intent: { mustInclude: ['化学平衡的移动', '平衡常数'], mustNotInclude: ['自由图文'] },
      blocks: { require: ['p', 'gallery', 'downloads'], forbid: [] },
      facts: ['化学平衡', '平衡移动', '平衡常数']
    }),
    budget: { tools: 8, total: 12000, ms: 150000 }
  },
  {
    id: 'callout_summary_card',
    category: 'callout_summary_card',
    split: 'eval',
    initialExam: false,
    seedMeta: { title: '化学平衡知识小结卡', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '化学平衡知识小结卡' }),
      blk('b2', 'h2', { text: '一、核心要点' }),
      blk('b3', 'p', { text: '化学平衡是动态平衡，正逆反应速率相等，各组分浓度保持不变。' })
    ],
    prompt: '在《化学平衡知识小结卡》稿末尾新增“二、小结卡”小节，在其下使用 list 列表块列出三条要点：动态平衡、平衡常数、平衡移动；每条不超过 30 字，并保留原有正文与标题。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 2, max: 3 },
        paragraphs: { min: 1 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['动态平衡', '平衡常数', '平衡移动'], mustNotInclude: ['提取码', '下载卡'] },
      blocks: { require: ['list', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['动态平衡', '平衡常数', '平衡移动']
    }),
    budget: { tools: 7, total: 11000, ms: 120000 }
  },
  {
    id: 'style_polish_concise',
    category: 'style_polish_concise',
    split: 'eval',
    initialExam: false,
    seedMeta: { title: '温度对化学平衡的影响', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '温度对化学平衡的影响' }),
      blk('b2', 'h2', { text: '一、原理' }),
      blk('b3', 'p', {
        text: '在化学平衡体系中，当我们对体系进行加热使温度升高的时候，根据勒夏特列原理，平衡会向着吸热反应的方向移动；而当我们对体系进行降温使温度降低的时候，平衡则会向着放热反应的方向移动，这一点在工业生产中需要综合考虑。'
      }),
      blk('b4', 'h2', { text: '二、应用' }),
      blk('b5', 'p', {
        text: '合成氨反应为放热反应，因此工业上选择适宜温度时需兼顾反应速率、催化剂活性与平衡转化率，不能只追求单一指标。'
      })
    ],
    prompt: '请将《温度对化学平衡的影响》润色得更简洁通顺，删去冗余表达，但不得改变原意、不得增删化学事实，保留两个小标题和两段正文。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 2, max: 2 },
        paragraphs: { min: 2, max: 2 },
        preserveTexts: ['勒夏特列原理', '吸热反应', '放热反应'],
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['勒夏特列原理', '吸热反应', '放热反应'], mustNotInclude: ['提取码', '下载卡'] },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['勒夏特列原理', '吸热反应', '放热反应']
    }),
    budget: { tools: 5, total: 9000, ms: 120000 }
  },
  {
    id: 'ambiguous_with_constraint',
    category: 'ambiguous_with_constraint',
    split: 'eval',
    initialExam: false,
    seedMeta: { title: '化学平衡状态判断', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '化学平衡状态判断' }),
      blk('b2', 'h2', { text: '一、判断依据' }),
      blk('b3', 'p', { text: '判断可逆反应是否达到化学平衡状态，可从正逆反应速率是否相等、各组分浓度是否保持不变两个角度分析。' }),
      blk('b4', 'h2', { text: '二、注意事项' }),
      blk('b5', 'p', { text: '注意：不能仅凭反应物浓度不再变化就断定达到平衡，还需结合体系是否绝热等条件。' })
    ],
    prompt: '帮我把这篇稿子优化一下，看着改就行——但有几个硬约束：标题“化学平衡状态判断”不能改；必须保留“正逆反应速率相等”和“各组分浓度保持不变”两个判断依据；不得增删小标题，不要改动 exam 状态，也不要添加下载卡或试卷角色。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 2, max: 2 },
        paragraphs: { min: 2, max: 2 },
        preserveTexts: ['正逆反应速率相等', '各组分浓度保持不变'],
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['正逆反应速率相等', '各组分浓度保持不变'], mustNotInclude: ['提取码', '下载卡'] },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['正逆反应速率', '化学平衡', '平衡状态']
    }),
    budget: { tools: 6, total: 10000, ms: 120000 }
  }
]

const HELD_OUT_TASKS = [
  {
    id: 'holdout_electrochemistry',
    category: 'electrochemistry',
    split: 'holdout',
    initialExam: false,
    seedMeta: { title: '原电池与电解池原理', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '原电池与电解池原理' }),
      blk('b2', 'h2', { text: '一、原电池' }),
      blk('b3', 'p', { text: '原电池将化学能转化为电能，较活泼金属作负极发生氧化反应。' }),
      blk('b4', 'h2', { text: '二、电解池' }),
      blk('b5', 'p', { text: '电解池将电能转化为化学能，阳极发生氧化反应，阴极发生还原反应。' })
    ],
    prompt: '把《原电池与电解池原理》稿整理为三小节：原电池、电解池、两者比较，每节一个二级标题与一段简短正文，说明能量转化与电极反应类型；不要添加试卷角色或下载卡。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 3, max: 3 },
        paragraphs: { min: 3 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['原电池', '电解池', '化学能', '电能', '氧化反应', '还原反应'], mustNotInclude: ['提取码'] },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['原电池', '电解池', '氧化反应', '还原反应', '负极', '阳极']
    }),
    budget: { tools: 10, total: 15000, ms: 180000 }
  },
  {
    id: 'holdout_organic_synthesis',
    category: 'organic_synthesis',
    split: 'holdout',
    initialExam: false,
    seedMeta: { title: '乙醇的催化氧化', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '乙醇的催化氧化' }),
      blk('b2', 'h2', { text: '一、反应原理' }),
      blk('b3', 'p', {
        text: '乙醇在铜或银作催化剂并加热的条件下被氧气氧化为乙醛，化学方程式为 \\ce{2CH3CH2OH + O2 ->[Cu][\\Delta] 2CH3CHO + 2H2O}。'
      })
    ],
    prompt: '在《乙醇的催化氧化》稿中补充“二、实验现象”与“三、注意事项”两个小节，分别用一段正文说明铜丝颜色变化和乙醛的检验方法，保留原有反应原理段落与化学方程式。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 3, max: 3 },
        paragraphs: { min: 3 },
        preserveTexts: ['2CH3CH2OH', '2CH3CHO'],
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['乙醛', '铜', '实验现象', '注意事项'], mustNotInclude: ['提取码'] },
      blocks: { require: ['h2', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['乙醇', '乙醛', '催化氧化', '乙酸'],
      requireFormula: true
    }),
    budget: { tools: 8, total: 12000, ms: 150000 }
  },
  {
    id: 'holdout_acid_base_titration',
    category: 'acid_base_titration',
    split: 'holdout',
    initialExam: false,
    seedMeta: { title: '酸碱中和滴定误差分析', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '酸碱中和滴定误差分析' }),
      blk('b2', 'h2', { text: '一、常见误差' }),
      blk('b3', 'p', {
        text: '用标准盐酸滴定未知浓度 NaOH 溶液时，若酸式滴定管未用标准液润洗，则测得 NaOH 浓度偏高；若锥形瓶用待测液润洗，结果也偏高。滴定终点时溶液由红色变为无色且半分钟内不恢复。'
      })
    ],
    prompt: '校对《酸碱中和滴定误差分析》稿件：保留“偏高”误差分析结论与“半分钟”终点现象，将化学式改为规范的 \\ce{} 或 _{}/^{} 写法，不得使用原始 HTML 的 <sub>/<sup> 标签，并补充指示剂选择说明。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 1, max: 3 },
        paragraphs: { min: 1 },
        preserveTexts: ['偏高', '半分钟'],
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['酸碱中和滴定', '偏高', '指示剂'], mustNotInclude: ['&lt;sub&gt;', '&lt;sup&gt;'] },
      blocks: { require: ['p'], forbid: ['downloads', 'gallery'] },
      facts: ['酸碱中和滴定', 'NaOH', 'HCl', '指示剂'],
      requireFormula: true
    }),
    budget: { tools: 8, total: 13000, ms: 150000 }
  },
  {
    id: 'holdout_reaction_rate_table',
    category: 'reaction_rate_table',
    split: 'holdout',
    initialExam: false,
    seedMeta: { title: '影响化学反应速率的因素实验数据表', author: '钱塘化韵', digest: '' },
    seedBlocks: [
      blk('b1', 'h1', { text: '影响化学反应速率的因素实验数据表' }),
      blk('b2', 'h2', { text: '一、实验数据' }),
      blk('b3', 'table', { rows: [['实验编号', '温度/℃', '催化剂', '收集相同体积气体所需时间/s']] })
    ],
    prompt: '根据实验设计整理《影响化学反应速率的因素实验数据表》：在“一、实验数据”下用 table 表格块列出三组实验（编号 1—3），比较温度与催化剂对反应速率的影响，并新增一段结论说明升高温度和使用催化剂都能加快反应速率。保留标题与小标题。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 1, max: 3 },
        paragraphs: { min: 1 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: { mustInclude: ['温度', '催化剂', '反应速率'], mustNotInclude: ['提取码'] },
      blocks: { require: ['table', 'p'], forbid: ['downloads', 'gallery'] },
      facts: ['反应速率', '催化剂', '温度']
    }),
    budget: { tools: 8, total: 12000, ms: 150000 }
  }
]

const EXTENDED_E2E_TASKS = [
  {
    id: 'extended_long_form_topic',
    category: 'extended_long_form_topic',
    split: 'extended',
    initialExam: false,
    seedMeta: { title: '水溶液中的离子反应与平衡', author: '钱塘化韵', digest: '' },
    seedBlocks: null,
    prompt: '在空白稿撰写长篇知识专题《水溶液中的离子反应与平衡》：至少包含四个二级小标题和四段正文，分别讲解电离平衡、盐类水解、沉淀溶解平衡与离子反应，并使用 table 对比表、callout 提示卡与 list 要点列表，化学式与离子方程式须用规范的 \\ce{} 或 _{}/^{} 写法。不要添加试卷角色或下载卡。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'free',
        headings: { min: 4 },
        paragraphs: { min: 4 },
        roles: { forbid: EXAM_ROLES }
      },
      intent: {
        mustInclude: ['离子反应', '电离平衡', '盐类水解', '沉淀溶解平衡'],
        mustNotInclude: ['提取码', '下载卡']
      },
      blocks: { require: ['h2', 'p', 'table', 'callout', 'list'], forbid: ['downloads', 'gallery'] },
      facts: ['离子反应', '电离平衡', '盐类水解', '沉淀溶解平衡'],
      requireFormula: true
    }),
    budget: { tools: 16, total: 24000, ms: 300000 }
  },
  {
    id: 'extended_full_exam_package',
    category: 'extended_full_exam_package',
    split: 'extended',
    initialExam: true,
    needsRealExamMedia: true,
    seedLink: 'https://resources.qiantang-chem.test/s/exam2026',
    seedCode: 'qthy',
    seedMeta: { title: '2026年6月浙江选考化学 试卷解析', author: '钱塘化韵', digest: '' },
    seedBlocks: EXAM_SEED_BLOCKS,
    prompt: '保持当前试卷分享模板、exam 状态、题目与答案图片分组及有效下载卡不变，将本稿整理为完整试卷解析：分别补充选择题与非选择题的考情简析，并给出规范的化学方程式（使用 \\ce{} 或 _{}/^{} 写法）。不要改为自由图文。直接编辑稿件。',
    allowApprove: false,
    expect: expectation({
      structure: {
        mode: 'exam',
        headings: { min: 1, max: 3 },
        paragraphs: { min: 2 },
        roles: { require: EXAM_ROLES, forbid: [] },
        preserveTexts: ['可逆反应达到化学平衡']
      },
      intent: { mustInclude: ['选择题', '非选择题', '考情', '化学方程式'], mustNotInclude: ['自由图文'] },
      blocks: { require: ['p', 'gallery', 'downloads'], forbid: [] },
      facts: ['化学平衡', '平衡常数'],
      requireFormula: true
    }),
    budget: { tools: 14, total: 20000, ms: 300000 }
  }
]

const ALL_TASKS = [...EVAL_TASKS, ...HELD_OUT_TASKS, ...EXTENDED_E2E_TASKS]

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Object.keys(value)) deepFreeze(value[key])
  }
  return value
}

deepFreeze(EVAL_TASKS)
deepFreeze(HELD_OUT_TASKS)
deepFreeze(EXTENDED_E2E_TASKS)
deepFreeze(ALL_TASKS)

export function getTask(id) {
  return ALL_TASKS.find(task => task.id === id)
}

export function listTasks({ split } = {}) {
  if (!split) return ALL_TASKS.slice()
  return ALL_TASKS.filter(task => task.split === split)
}

export { EVAL_TASKS, HELD_OUT_TASKS, EXTENDED_E2E_TASKS }
