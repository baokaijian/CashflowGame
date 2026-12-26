# 验证脚本

核对日期：2026-12-27。本项目无需 npm 安装：43 个 Node 验证脚本可直接运行（另含 [verify-consistency.cjs](lib/verify-consistency.cjs) 共享校验模块）；`browser-behavior.js` 是浏览器探针，不能直接用 Node 执行。

热修复检查在 `node test/round6-regression.js` 与 `browser-behavior.js` 中，覆盖跨年合购旧档及修复日志权限、买回尾差、嵌套清偿、买入条款、无编号持仓预览、读档后重新报价、单人股票提示、表头顺序和机构最低出资。

年度对账功能新增独立回归，验证结算明细、差额解释、月供经过及自动续局；运行结果以当前版本实际执行输出为准。

## Node 回归

从仓库根目录运行全部 Node 脚本，任意失败即停止：

```bash
for f in test/*.js; do
  [ "$f" = "test/browser-behavior.js" ] && continue
  node "$f" || exit 1
done
```

也可按改动范围运行相关脚本。涉及共享账本、贷款、时间或存档时，需同时检查调用方与长局；参数变化还要重跑平衡核验。脚本的断言数量不是覆盖率，不将旧版本数量累加成当前证据。

| 脚本 | 主要覆盖 |
|---|---|
| [career-cashflow-scan.js](career-cashflow-scan.js) | 12 个职业 × 50 年实际发薪推进共 600 次年度结算与摊还验证（另附静态未摊还对照） |
| [lifecycle-regression.js](lifecycle-regression.js) | 多人长局中的现金、数值、待处理事件（强制 `unresolvedClear === 0`，绝不强清未结事项，超步即报错）、精力不变式及 12 职业 600 次真实发薪验证 |
| [consumption-tier.js](consumption-tier.js) | 消费档次、意外支出、金额锁定和实际扣款 |
| [solo-mode.js](solo-mode.js) | 单人退休、合作差异、成就评级和完整人生 |
| [time-unit.js](time-unit.js) | 一年十二个月、贷款期数和年度摊还 |
| [payday-trigger.js](payday-trigger.js) | 内外圈路径、发薪密度、跨格与各玩家独立计龄 |
| [payday-settlement.js](payday-settlement.js) | 一次结一年、跨退休与终龄、缺口和旧档幂等 |
| [cash-report.js](cash-report.js) | 模板报表科目合计、年中结清、共有房产、分类、净资产、自由圈及只读展示 |
| [cashflow-changes.js](cashflow-changes.js) | 实时科目变动、零／负净额基数、涨跌幅、贷款尾款预期、保存幂等与摘要校验 |
| [payday-audit.js](payday-audit.js) | 实结逐项对账、差额原因、年中结清、同名持仓、人生变化、缺口与自动续局 |
| [price-calibration.js](price-calibration.js) | 价格字段、卡面备注与标定保护 |
| [life-baseline-credit.js](life-baseline-credit.js) | 生活基准、自由圈账本与收入授信 |
| [market-valuation.js](market-valuation.js) | 周期估值、折旧、多头借贷、退休与长局 |
| [escape-difficulty.js](escape-difficulty.js) | 回报参数、严格出圈门槛及固定策略难度 |
| [property-sales.js](property-sales.js) | 共有份额出售、筛选列表后的持仓定位 |
| [collateral-appraisal.js](collateral-appraisal.js) | 逐项抵押成本、估值、融资、待购资产排除 |
| [asset-version.js](asset-version.js) | 静态资源内容版本、启动完整性与入口同步 |
| [asset-transactions.js](asset-transactions.js) | 共享报价、稳定身份、项目融资、挂牌买回和转让 |
| [family-lifecycle.js](family-lifecycle.js) | 子女成年、缴费年数、退休医疗及历史兼容 |
| [opportunity-flow.js](opportunity-flow.js) | 方向缓存、单笔投资、独立行情状态、重复执行保护、保存恢复与旧档接续 |
| [operating-differences.js](operating-differences.js) | 规模维护、经营折旧、机构合同、商铺首付分担与拒绝路径 |
| [living-budget.js](living-budget.js) | 生活费独立于月供、自然结清与提前还款 |
| [portfolio-financing.js](portfolio-financing.js) | 初始组合融资、出售还本、混合旧债与迁移 |
| [player-transfers.js](player-transfers.js) | 股票与企业买方成本、新身份、使用年数与重复交易 |
| [rule-presentation.js](rule-presentation.js) | 规则展示、严格门槛、破产和复盘文本 |
| [summary-diagnostics.js](summary-diagnostics.js) | 危机机制、当前与历史分离、储备、借还、退出及导出诊断一致性 |
| [savings-redemption.js](savings-redemption.js) | 不同本金逐笔兑付、报价校验、旧档和失败不改账 |
| [fast-track-income.js](fast-track-income.js) | 自由圈按当前持仓分红、企业与出圈奖励分开 |
| [save-recovery.js](save-recovery.js) | 备份格式、容量、导入校验、存储失败和回滚 |
| [random-state.js](random-state.js) | 骰子与洗牌连续性、动画中断恢复和旧档随机迁移 |
| [balance-audit.js](balance-audit.js) | 报价对象可达、首付收益、共有结算及审计可复现 |
| [wealth-history.js](wealth-history.js) | 财富采样、首点保留、裁剪、峰值和旧档 |
| [health-recovery.js](health-recovery.js) | 强制休养不循环续期、恢复行动与再次过劳 |
| [rental-cashflow.js](rental-cashflow.js) | 毛租金连续变化、固定利息、纯资本房产及自由圈复盘 |
| [legacy-repair.js](legacy-repair.js) | 旧档固定随机、家庭和融资核对、凭据恢复、现金、挂牌、历史归档及修正失败保护 |
| [loan-cashflow.js](loan-cashflow.js) | 六类借还、信用贷部分还本和无固定期限、净现金流、尾款、年中结清、年度缺口与预览 |
| [batch1-funds-market.js](batch1-funds-market.js) | 强平缺口补款与负现金旧档兼容、全资产退出与 `588000` 统一、灾害必选与共有损毁同步、并购限次、期权满 3 回合到期、终局只读与暂停拦阻 |
| [batch2-reports-buyout.js](batch2-reports-buyout.js) | 自由圈全页面账本统一、战绩区分实结/月净/预期、精确 1 元补贷、对手财务明细脱敏、202 多人自由圈买断规则与边界 |
| [round2-regression.js](round2-regression.js) | 二轮 8 项核心修复全量回归：同卡多人强平欠款与末位胜负、共有房产灾害约束求解与不可强清、行情报价有效期与跨回合防重放、终局只读/防重复扣款/70 岁完赛破产守卫/跨回合暂停禁售、贷款取消作废旧回调与精确 1 元步进、对手隐私 ID 级鉴权与同名防泄漏、买断回合绑定与 `CG15`/`CF9` 土地排除、隔离基线对比校验 |
| [round3-regression.js](round3-regression.js) | 三轮 T1–T9 专项全量回归：现金转账精确整数校验与零改动拒绝、暂停至下一次本人行动解除与 202 原子合购、`Engine.prepay` 终局只读与 `Act.ftEvent` 锁定校验、M12 预览不跳过强平与 M29 单次降租（含旧档区分）、独立 JS 环境与无 `gameId` 旧档跨局行情/买断隔离、70 岁终龄排名净资产与后续共有灾害分离核算、交接标记剥离与局中导出隐私、贷款管家月供与 12 个月实际还款区分、202 低薪四职业逐局取证与文档一致性校验 |
| [round4-regression.js](round4-regression.js) | 四轮 A–K 专项全量回归：共有房产三档出资（100k/386k/386999）与独购统一整套口径及 M29 校验、三人合购部分挂牌与旧档可信/不完整区分、机会转让失败原子回滚与重试成功、合购强绑定未决定机会与全字段锁定卡、连续同名自由圈事件 `pendingId`+`sessionToken` 绑定、M12 错价拒绝/M29 过期重放拒绝/M36 纯只读预览、持久 `gameId` 与运行时 `sessionToken` 分离、保留非当轮合法双方 `Act.trade`、终龄竞赛排名（`[1,1]` / `1,1,3`）与真实 69→70 发薪缺口清偿/破产、288 局六分类互斥统计独立复算、贷款管家 ¥1,004 尾款月=年与精准补贷 |
| [round5-regression.js](round5-regression.js) | 五轮 A/C/D/E/F/G/I/J 专项全量回归（独立可运行）：E1–E4 旧档缺号/重复号/嵌套待办迁移补齐及续局同名同额防重放；C1–C5 同标的股票（CG3/CG4 × M12/M09/M36）双顺序转让与篡价拒绝；A1–A3 第三轮错误共有实体迁移纠错、三人估值消除 ¥1,289,999 尾差及 2–6 人守恒；D1–D3 合购机会身份绑定（跨恢复/同卡新机会/跨局拒旧）；F1–F3 残缺 `impact` 恢复后逐字节纯只读预览；G1–G3 M27 融资/费用/份额变化旧报价失效与存档零 `sessionToken` 泄漏；I1–I2 真实 69→70 破产者不高于胜者且各出口无 `第 null 名`；J1–J2 新跑 288 局全量比对 JSON/7 摘要/逐行表格/个案及 4 类反向改错检测 |
| [round6-regression.js](round6-regression.js) | 六轮正式上线专项回归（独立可运行，输出 `ROUND6_NODE_COMPLETE`）：E2/E3 统一待办编号两阶段补齐防抢号、`_consumed` 已付待办恢复清理及跨版本 `e18ebee`/`17c0708` 三参重放阻断；G2 重复 `holdingId` 恢复去重与独立锁定报价防省略/替换 `propertyId`；A2 统一规范分摊保证 4 套房 × 5 档（20 组）及 2–6 人逆序/挂牌/含费出售整元守恒；A3 认输者残留租金不覆盖真实降租、极小份额 `¥1/¥386,999` 可核实行情链重建 ¥4,300→¥3,440 及证据不足提示；C4/D3 不可变原卡与独立条款快照防原地改价；F1/F2 含 `{applied:true}`/`{used:{0:1}}` 残缺行情双恢复纯只读预览；I2 主动认输全流程统一口径与旧里程碑兼容标注；J1 共享 `verify-consistency.cjs` 按表头逐列与事件标签绑定校验及 9 类反向改错检出；S 股票最低手数受让明细校验；V 202 低收入四职业同 24 种子独立保守策略复核 |

## 浏览器行为

[browser-behavior.js](browser-behavior.js) 覆盖 A—BU 组及热修复共 502 项实际按钮、弹层、财务重绘、贷款返回、存档恢复、自动续局和结算流程。AD 组检查年度对账明细展开、文本安全和刷新后凭据不变；AE 组检查健康危机、当前现金与贷款状态的实际复盘文案。AB 组同时检查信用贷部分还本的预览、成功提示、余额月息与存档恢复，不显示空期限。AF 组检查现金报表的三个入口、等待弹窗入场布局完成后校验关闭按钮在视口内且未被遮挡可点击（兼容 `prefers-reduced-motion: reduce`）、玩家切换、借款后刷新、对手明细保护及关闭后返回事件。AG 组复现商业商铺与现金截图，核对机构选择直接生效、方案切换、现金标色、精力解释以及无需贷款的实际买入。AH、AI 组验证买入和放弃均保留行情、汽车经销店并购、方向比较缓存、先行情、返回与刷新恢复。AJ 组验证 101／202 单人健康危机到逐轮休养、关闭后的主操作、恢复提示、防连点和刷新接续，以及多人仍正常交棒。AK 组验证月息与净额方向、科目涨跌幅、盈亏转换、年度预期、安全文本及旧局延长；AL 组验证强平补款与刷新恢复、M33 灾害必选与限损 1 处、M36 并购限次择一与防连点、期权满 3 回合失效；AM 组验证单人/多人菜单布局与 70 岁终局只读、多人暂停拦阻；AN 组验证 101 种子 1 自由圈统一账本、终局战绩三口径区分与精确 1 元补贷；AO 组验证隐藏对手财务明细在日志/总览/详情/复盘/导出全链路脱敏与恢复；AP 组验证 202 多人自由圈买断入口、二次确认、取消不改账与 1.5 倍成交转移；AQ 组验证多人强平同时欠款依次结算不提前判胜、共有房产 M34 灾害约束提示与禁止孤立共有人；AR 组验证贷款输入框 `step="1"` 精确 1 元原生校验及关闭弹窗作废旧确认回调、终局与重复扣款防护；AS 组验证同名/子串名称日志隐私隔离以及对手行情与欠款交接门禁；AT 组验证跨回合旧买断报价被拒及 `CG15`/`CF9` 土地不计入买断报价与转移；AU 组验证现金转账非法/超额输入拒绝、精确 1 元转账与取消/关闭旧回调失效；AV 组验证休养期间禁选合购出资人、失格整笔拒扣不降级独购与恢复后合法合购；AW 组验证普通信息框旧确定回调不清除新 ¥250 账单；AX 组验证关闭对手明细下玩家栏/交易/转账/合购隐藏余额、M34 约束不提前泄露独有房名、三人 M36 单人交接隔离与 M12 变卖重载后重新走交接门禁；AY 组验证贷款管家区分当前月还款（`¥9,500 / ¥1,990`）与未来一年实际还款（`¥23,880`）及年内还清差异；AZ 组验证终局战绩按终龄锁定净资产判胜并区分后续共有灾害后的当前账面净资产；BA 组验证三档共有房产整元步长（`step="1"`）出资与 M29 统一口径；BB 组验证玩家一览脱敏、三人 M36 乙售毕最后一家切入中性交接页（隐藏 ¥569,887）与 Esc/遮罩撤销临时交接授权；BC 组验证机会转让失败连点零痕迹与补足现金重试成功；BD 组验证合购清空待办后旧确认回调失效；BE 组验证再次挂牌返回后旧确认承接按钮失效与连续同名 `taxaudit` 账单隔离；BF 组验证双人终龄并列竞赛排名 `[1, 1]` 战绩与导出；BG 组验证贷款管家 ¥1,004 尾款月=年及页脚按钮顺序；BH—BN 组验证第五轮全部 7 项界面回归（`[R5-A]` 三人估值守恒 ¥1,290,000、`[R5-C]` CG3 × M12/M09/M36 双顺序 6 组转让、`[R5-D]` 恢复后旧合购按钮与旧卡拒绝且新卡可成、`[R5-E]` 缺号旧档税务事件恢复可点接受结果、`[R5-F]` 残缺 `impact` 旧行情纯只读预览与正常卖出、`[R5-G]` M27 融资变更旧按钮拒扣并刷新 ¥1,022,000 成交且存档零 `sessionToken` 泄漏、`[R5-I]` 69→70 破产后战绩/导出列胜者乙第 1 且甲标已出局）；BO—BU 组（`[R6-A]`、`[R6-C]`、`[R6-D]`、`[R6-E]`、`[R6-F]`、`[R6-G]`、`[R6-I]`，输出 `ROUND6_UI_COMPLETE` 并保留 `ROUND5_ALL_GROUPS_COMPLETE` 为末行）验证第六轮界面回归（CF2 三人 M28 出售整元守恒、CG4 配 M12 选 200 股与受让 100 股明细及费用实时刷新、原卡不可改价、`_consumed=true` 税务待办恢复不卡死、残缺 `{applied:true}`/`{used:{0:1}}` 纯只读预览、重复 `holdingId` 两套 CF1 恢复去重准确卖第二套到账 ¥1,022,000、主动认输弹窗/规则/复盘/Markdown/JSON 统一不计入有效名次）；J / Y 组核对 70 岁终局和轨迹。浏览器探针继续验证保存失败、自动迁移与动画续接，并确认所有手动备份和恢复入口均已移除。具体断言数以本次运行输出为准。

探针会创建、修改和覆盖测试对局。**只在临时副本及独立浏览器配置中运行，不要注入正在玩的页面**。以下 macOS 示例需要已安装 Chrome 与 Python 3；其他平台调整 Chrome 路径即可：

```bash
python3 - <<'PYCODE'
from pathlib import Path
import html, os, re, shutil, subprocess, tempfile
root = Path.cwd()
chrome = os.environ.get('CHROME_TEST_BIN', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome')
with tempfile.TemporaryDirectory(prefix='cashflow-browser-') as folder:
    tmp = Path(folder)
    for name in ('js', 'css', 'test'):
        shutil.copytree(root / name, tmp / name)
    page = (root / 'index.html').read_text()
    probe = '<script src="test/browser-behavior.js"></script>'
    (tmp / 'index.html').write_text(page.replace('</body>', probe + '</body>'))
    result = subprocess.run([
        chrome, '--headless=new', '--disable-gpu',
        '--allow-file-access-from-files', '--window-size=1440,900',
        '--user-data-dir=' + str(tmp / 'profile'),
        '--virtual-time-budget=60000', '--dump-dom',
        (tmp / 'index.html').as_uri()
    ], capture_output=True, text=True, timeout=120, check=True)
    match = re.search(r'<pre[^>]*id="DIAG"[^>]*>(.*?)</pre>', result.stdout, re.S)
    if not match:
        raise SystemExit('未取得 DIAG，不能判为通过；检查浏览器启动与页面错误')
    report = html.unescape(match.group(1))
    print(report)
    if any(flag in report for flag in ('❌', '⛔', '⚠️')):
        raise SystemExit(1)
PYCODE
```

若本机 Chrome 启动超时，可通过 `CHROME_TEST_BIN` 指定独立的 `chrome-headless-shell` 可执行文件。`DIAG` 缺失、未捕获异常或状态机卡住均不能当作通过；匹配时允许元素附带其他属性。浏览器探针与 Node 回归互补，不能只看页面截图判断交易正确。

## 资源和数值核验

```bash
node tools/version-assets.js --check
node tools/audit-balance.js --out /tmp/cashflow-balance.json
node tools/audit-balance.js --baseline cd3fc7a
node tools/audit-balance.js --baseline 03cd492
node tools/audit-balance.js --baseline 4d85ad7
node tools/audit-balance.js --baseline e18ebee
node tools/audit-balance.js --baseline 17c0708
node tools/audit-balance.js --baseline b689a41
```

修改运行资源后执行 `node tools/version-assets.js`，再检查摘要。标定工具可能改写数据，不应为了运行测试而在工作树中反复放大价格；涉及写入的标定回归使用临时副本。

288 个情景的当前方法、结果与边界见 [游戏平衡核验](../docs/游戏平衡核验.md)，工具说明见 [投资回报标定](../docs/出圈门槛与投资回报标定.md)。功能入口见 [文档索引](../docs/README.md)。
