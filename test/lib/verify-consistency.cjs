'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..', '..');
const REQUIRED_SOURCE_FILES = [
  'js/data-careers.js',
  'js/data-board.js',
  'js/data-cards-101.js',
  'js/data-cards-202.js',
  'js/engine.js',
  'js/engine-actions.js',
  'tools/audit-balance.js'
];

function stripBold(text) {
  return String(text || '').trim().replace(/^\*\*(.+)\*\*$/, '$1').trim();
}

function splitTableRow(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null;
  return trimmed.slice(1, -1).split('|').map(cell => cell.trim());
}

function isSeparatorRow(cells) {
  return Array.isArray(cells) && cells.length > 0 && cells.every(c => /^:?-{3,}:?$/.test(c));
}

function parseMarkdownTables(mdText) {
  const lines = String(mdText || '').split(/\r?\n/);
  const tables = [];
  let i = 0;
  while (i < lines.length) {
    const head = splitTableRow(lines[i]);
    const sep = i + 1 < lines.length ? splitTableRow(lines[i + 1]) : null;
    if (head && sep && head.length === sep.length && isSeparatorRow(sep)) {
      const rows = [];
      let j = i + 2;
      while (j < lines.length) {
        const row = splitTableRow(lines[j]);
        if (!row) break;
        assert.equal(row.length, head.length, `Markdown 表格列数与表头不一致（第 ${j + 1} 行）：${lines[j]}`);
        rows.push(row);
        j++;
      }
      tables.push({ headers: head, rows, startLine: i + 1 });
      i = j;
    } else {
      i++;
    }
  }
  return tables;
}

function medianUpper(arr) {
  if (!arr.length) return null;
  const s = arr.slice().sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
}

function formatAgeTurnSummary(ages, turns) {
  if (!ages.length) return '无 / 无';
  if (ages.length === 1) return `${ages[0]} 岁 / ${turns[0]} 回合`;
  const minA = Math.min(...ages), maxA = Math.max(...ages), medA = medianUpper(ages);
  const minT = Math.min(...turns), maxT = Math.max(...turns), medT = medianUpper(turns);
  const aPart = minA === maxA ? `中位 ${medA} 岁` : `中位 ${medA} 岁（${minA}–${maxA}）`;
  const tPart = minT === maxT ? `中位 ${medT} 回合` : `中位 ${medT} 回合（${minT}–${maxT}）`;
  return `${aPart}/ ${tPart}`;
}

function classifyOrder6(rows) {
  const counts = [0, 0, 0, 0, 0, 0]; // [deficitOnly, investOnly, deficitBeforeInvest, investBeforeDeficit, sameTurn, neither]
  for (const r of rows) {
    const a = r.firstDeficitTurn;
    const b = r.firstInvestTurn;
    const idx = a == null ? (b == null ? 5 : 1) : (b == null ? 0 : a < b ? 2 : a > b ? 3 : 4);
    counts[idx]++;
  }
  return counts;
}

function verifyConsistency(freshObj, committedObj, mdText, rootDir) {
  const baseDir = rootDir || ROOT;
  assert(freshObj && typeof freshObj === 'object', '缺少新跑审计输出');
  assert(committedObj && typeof committedObj === 'object', '缺少已提交 JSON');
  assert(typeof mdText === 'string' && mdText.length > 0, '缺少 Markdown 报告内容');

  // 1) 剔除 verification 后完整深比较主体数据
  const copyCommitted = JSON.parse(JSON.stringify(committedObj));
  const ver = copyCommitted.verification;
  assert(ver && ver.fileSha256 && typeof ver.fileSha256 === 'object', '缺少 verification.fileSha256');
  delete copyCommitted.verification;
  assert.deepEqual(freshObj, copyCommitted, '新跑审计输出与提交 JSON 主体不一致');

  // 2) 校验至少七份核心源码真实 SHA-256 摘要
  for (const rel of REQUIRED_SOURCE_FILES) {
    assert(typeof ver.fileSha256[rel] === 'string' && /^[0-9a-f]{64}$/.test(ver.fileSha256[rel]), `缺少或格式错误的 SHA-256 摘要：${rel}`);
    const actualSha = crypto.createHash('sha256').update(fs.readFileSync(path.join(baseDir, rel))).digest('hex');
    assert.equal(ver.fileSha256[rel], actualSha, `${rel} SHA-256 摘要不匹配`);
  }

  // 3) 校验样本与 288 局主表完整性
  const samples = freshObj.samples || [];
  assert.equal(samples.length, 72, '样本数量必须为 72');
  assert.equal(new Set(samples.map(s => `${s.seed}|${s.career}`)).size, 72, '样本必须唯一');
  const rows = freshObj.rows || [];
  assert.equal(rows.length, 288, '总情景数必须为 288');
  assert.equal(new Set(rows.map(r => `${r.rule}|${r.policy}|${r.career}|${r.seed}`)).size, 288, '288 局组合必须唯一');
  assert(rows.every(r => !r.capped && !r.deadlock && !r.unresolvedNegCash), '288 局不得出现截断、死锁或未解决负现金');
  assert.equal((freshObj.summary || []).length, 4, '策略汇总必须为 4 组');
  assert.equal((freshObj.lowIncome202 || []).length, 4, '低收入四职业必须为 4 组');

  // 4) 按表头解析 Markdown 全部表格
  const tables = parseMarkdownTables(mdText);

  // 4a) 策略汇总表（严格按列校验，禁止缺列、重复行或单元格不匹配）
  const stratTable = tables.find(t =>
    t.headers.length === 9 &&
    t.headers[0] === '规则 / 策略' &&
    t.headers[1] === '局数'
  );
  assert(stratTable, 'Markdown 缺少标准的 9 列策略汇总表');
  assert.deepEqual(stratTable.headers, ["规则 / 策略", "局数", "曾出圈", "出圈年龄中位数¹", "破产", "达到回合上限", "死锁 / 未解决负现金", "圆梦", "企业成就"], '表头缺失、重复或顺序不符');
  assert.equal(stratTable.rows.length, 4, '策略汇总表必须正好 4 行');
  const seenStrat = new Set();
  for (let idx = 0; idx < freshObj.summary.length; idx++) {
    const z = freshObj.summary[idx];
    const key = `${z.rule} / ${z.policy}`;
    const grp = rows.filter(r => r.rule === z.rule && r.policy === z.policy);
    const ages = grp.filter(r => r.escapeAge != null).map(r => r.escapeAge);
    const expectedCols = [
      key,
      String(grp.length),
      String(ages.length),
      String(medianUpper(ages)),
      String(grp.filter(r => r.bankrupt).length),
      String(grp.filter(r => r.capped).length),
      `${grp.filter(r => r.deadlock).length} / ${grp.filter(r => r.unresolvedNegCash).length}`,
      String(grp.filter(r => r.dream).length),
      String(grp.filter(r => r.empire).length)
    ];
    const row = stratTable.rows[idx];
    assert(!seenStrat.has(row[0]), `策略汇总表存在重复行：${row[0]}`);
    seenStrat.add(row[0]);
    assert.deepEqual(row, expectedCols, `策略汇总表第 ${idx + 1} 行（${key}）列值不一致`);
  }

  // 4b) 202 低收入四职业表（按表头逐列校验：职业、出圈/破产/存活、首次投资比例、投资时点、首次缺口比例、缺口时点、六分类，以及合计行）
  const lowTable = tables.find(t =>
    t.headers.length === 7 &&
    t.headers[0] === '职业' &&
    t.headers[1].includes('出圈') &&
    t.headers[6].includes('六分类')
  );
  assert(lowTable, 'Markdown 缺少标准的 7 列低收入四职业统计表');
  assert.deepEqual(lowTable.headers, ["职业", "出圈 / 破产 / 存活", "首次实际投资（未发生单列）", "首次投资年龄 / 回合（分组统计）", "首次资金缺口（未发生）", "首次缺口年龄 / 回合（分组中位）", "六分类互斥（只有缺口 / 只有投资 / 先缺口后投资 / 先投资后缺口 / 同回合 / 均无）"], '表头缺失、重复或顺序不符');
  assert.equal(lowTable.rows.length, 5, '低收入四职业表必须包含 4 个职业行和 1 个合计行');

  const seenCareers = new Set();
  let sumEsc = 0, sumBk = 0, sumSurv = 0, sumInv = 0, sumNoInv = 0, sumDef = 0, sumNoDef = 0;
  const total6 = [0, 0, 0, 0, 0, 0];

  for (let idx = 0; idx < freshObj.lowIncome202.length; idx++) {
    const rec = freshObj.lowIncome202[idx];
    const grp = rows.filter(r => r.rule === '202' && r.career === rec.career);
    assert.equal(grp.length, 12, `${rec.career} 202 局数必须为 12`);
    const escCount = grp.filter(r => r.escapeAge != null).length;
    const bkCount = grp.filter(r => r.bankrupt).length;
    const survCount = grp.length - bkCount;
    const invRows = grp.filter(r => r.firstInvestTurn != null);
    const defRows = grp.filter(r => r.firstDeficitTurn != null);
    const sub6 = classifyOrder6(grp);
    assert.deepEqual(
      sub6,
      ['deficitOnly', 'investOnly', 'deficitBeforeInvest', 'investBeforeDeficit', 'sameTurn', 'neither'].map(k => rec.orderCounts[k]),
      `${rec.career} JSON 六分类与逐行独立复算不一致`
    );

    sumEsc += escCount; sumBk += bkCount; sumSurv += survCount;
    sumInv += invRows.length; sumNoInv += (grp.length - invRows.length);
    sumDef += defRows.length; sumNoDef += (grp.length - defRows.length);
    for (let k = 0; k < 6; k++) total6[k] += sub6[k];

    const expectedRow = [
      rec.career,
      `${escCount} / ${bkCount} / ${survCount}`,
      `${invRows.length}/${grp.length}（${grp.length - invRows.length} 局未投资）`,
      formatAgeTurnSummary(invRows.map(r => r.firstInvestAge), invRows.map(r => r.firstInvestTurn)),
      `${defRows.length}/${grp.length}（${grp.length - defRows.length}）`,
      formatAgeTurnSummary(defRows.map(r => r.firstDeficitAge), defRows.map(r => r.firstDeficitTurn)),
      sub6.join(' / ')
    ];
    const actualRow = lowTable.rows[idx];
    assert(!seenCareers.has(actualRow[0]), `低收入职业表存在重复职业行：${actualRow[0]}`);
    seenCareers.add(actualRow[0]);
    assert.deepEqual(actualRow, expectedRow, `低收入职业表第 ${idx + 1} 行（${rec.career}）列值不一致`);
  }

  // 校验合计行全部 7 列
  const totalRow = lowTable.rows[4].map(stripBold);
  const expectedTotalRow = [
    '合计（48 局）',
    `${sumEsc} / ${sumBk} / ${sumSurv}`,
    `${sumInv}/48（${sumNoInv} 局未投资）`,
    '—',
    `${sumDef}/48（${sumNoDef}）`,
    '—',
    total6.join(' / ')
  ];
  assert.deepEqual(totalRow, expectedTotalRow, '低收入职业表合计行列值不一致');

  // 5) 逐局个案事件标签与时间严格绑定校验（禁止同一行对调首次投资与首次缺口时间）
  const mdLines = mdText.split(/\r?\n/);
  for (const rec of freshObj.lowIncome202) {
    const grp = rows.filter(r => r.rule === '202' && r.career === rec.career && r.firstInvestTurn != null);
    for (const r of grp) {
      const seedMatches = mdLines.filter(l => l.includes(String(r.seed)));
      assert.equal(seedMatches.length, 1, `个案种子 ${r.seed} 必须在 Markdown 中唯一出现一次`);
      const line = seedMatches[0];
      assert(line.includes(rec.career), `个案 ${r.seed} 缺少职业名 ${rec.career}`);
      assert(line.includes(`202 / ${r.policy}`), `个案 ${r.seed} 缺少策略标记 202 / ${r.policy}`);

      const invMatch = /首次投资于\s*\*\*(\d+)\s*岁\s*\/\s*第\s*(\d+)\s*回合\*\*/.exec(line);
      assert(invMatch, `个案 ${r.seed} 缺少事件绑定的「首次投资于 **X 岁 / 第 Y 回合**」`);
      assert.equal(Number(invMatch[1]), r.firstInvestAge, `个案 ${r.seed} 首次投资年龄不匹配`);
      assert.equal(Number(invMatch[2]), r.firstInvestTurn, `个案 ${r.seed} 首次投资回合不匹配`);

      if (r.firstDeficitTurn != null) {
        const defMatch = /首次资金缺口于\s*\*\*(\d+)\s*岁\s*\/\s*第\s*(\d+)\s*回合\*\*/.exec(line);
        assert(defMatch, `个案 ${r.seed} 缺少事件绑定的「首次资金缺口于 **X 岁 / 第 Y 回合**」`);
        assert.equal(Number(defMatch[1]), r.firstDeficitAge, `个案 ${r.seed} 首次缺口年龄不匹配`);
        assert.equal(Number(defMatch[2]), r.firstDeficitTurn, `个案 ${r.seed} 首次缺口回合不匹配`);

        if (r.firstInvestTurn < r.firstDeficitTurn) {
          assert(line.includes('先投资后缺口'), `个案 ${r.seed} 应标明「先投资后缺口」`);
          assert(invMatch.index < defMatch.index, `个案 ${r.seed} 事件顺序应为先投资后缺口`);
        } else if (r.firstDeficitTurn < r.firstInvestTurn) {
          assert(line.includes('先缺口后投资'), `个案 ${r.seed} 应标明「先缺口后投资」`);
          assert(defMatch.index < invMatch.index, `个案 ${r.seed} 事件顺序应为先缺口后投资`);
        }
      }
    }
  }

  return true;
}

module.exports = { verifyConsistency, parseMarkdownTables, classifyOrder6, REQUIRED_SOURCE_FILES };
