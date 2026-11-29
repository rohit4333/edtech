/* Trainer pay-insight UI contract. Static, dependency-free checks for the
   continuity-reward ledger and the winning-index payout chart. The panel is
   trainer-only, every reward is listed, and no payout rate is redefined here.
   Source assertions are whitespace/line-ending tolerant because the working
   tree uses CRLF and formatting may change. */

const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..', '..');
let checks = 0;

function ok(value, label) {
  assert.strictEqual(Boolean(value), true, label);
  checks += 1;
}
function present(source, pattern, label) {
  ok(pattern.test(source), label);
}
function absent(source, pattern, label) {
  ok(!pattern.test(source), label);
}
function read(relative) {
  return fs.readFileSync(path.join(root, relative), 'utf8').replace(/\r\n?/g, '\n');
}
function flat(source) {
  return source.replace(/\s+/g, ' ').trim();
}
function rule(css, selector) {
  /* Formatters may put a space before the opening brace; match either style. */
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = flat(css).match(new RegExp(escaped + '\\s*\\{([^}]*)\\}'));
  return match ? match[1] : '';
}

function main() {
  const htmlRaw = read('trainer/index.html');
  const appRaw = read('trainer/app.js');
  const cssRaw = read('trainer/sections.css');
  const html = flat(htmlRaw);
  const app = flat(appRaw);
  const css = flat(cssRaw);

  /* ---------- trainer HTML: panel, legend and unique ids ---------- */
  const payoutSection = (html.match(
    /<section[^>]*class="[^"]*payout-trend[^"]*"[^>]*>[\s\S]*?<\/section>/i
  ) || [''])[0];
  ok(payoutSection.length > 0, 'the payout trend section is present');
  present(payoutSection, /id="payoutContinuityNote"/, 'continuity reward note has its own id');
  present(payoutSection, /id="payoutContinuityList"/, 'continuity reward list has its own id');
  present(
    payoutSection,
    /id="payoutContinuityNote"[^>]*\shidden\b/,
    'the reward panel starts hidden and is opened only with records'
  );
  present(payoutSection, /<ul id="payoutContinuityList"/, 'reward entries mount in a list');
  present(
    payoutSection,
    /Winning streak · every 8 sessions with the same child unlocks ₹500 before the next block\./,
    'the motivating streak line states the real interval and amount'
  );
  present(payoutSection, /id="payoutPenaltyNote"/, 'founder penalty panel is still present');
  present(payoutSection, /id="payoutPenaltyList"/, 'founder penalty list is still present');
  present(
    payoutSection,
    /id="payoutTrendHeadline"/,
    'the headline label can follow the trading index'
  );

  const legend = (payoutSection.match(/<div class="trend-legend"[^>]*>[\s\S]*?<\/div>/i) || [
    '',
  ])[0];
  ok(legend.length > 0, 'the payout chart keeps a legend');
  present(legend, /legend-up[^<]*<\/i>\s*Up move/i, 'legend explains green up moves');
  present(legend, /legend-down[^<]*<\/i>\s*Down move/i, 'legend explains red down moves');
  present(legend, /legend-index[^<]*<\/i>\s*Payout index/i, 'legend explains the index line');
  present(
    legend,
    /legend-daily[^<]*<\/i>\s*Today&rsquo;s earning/i,
    'the existing daily legend entry is kept'
  );
  present(
    legend,
    /legend-cumulative[^<]*<\/i>\s*Accumulated/i,
    'the existing accumulated legend entry is kept'
  );

  const ids = [];
  const idPattern = /\bid\s*=\s*(["'])([^"']+)\1/gi;
  let idMatch = idPattern.exec(htmlRaw);
  while (idMatch) {
    ids.push(idMatch[2]);
    idMatch = idPattern.exec(htmlRaw);
  }
  ok(ids.length > 0 && new Set(ids).size === ids.length, 'trainer markup has no duplicate ids');

  /* ---------- trainer client: reward renderer ---------- */
  const rewardFn = (app.match(
    /function\s+renderContinuityRewards\s*\([^)]*\)[\s\S]*?(?=function\s+renderPayoutTrend\b)/i
  ) || [''])[0];
  ok(rewardFn.length > 0, 'app.js defines renderContinuityRewards');
  present(
    rewardFn,
    /payout\s*\.\s*continuityRewards\s*\.\s*entries/,
    'the renderer reads payout.continuityRewards.entries'
  );
  present(rewardFn, /rows\.forEach/, 'one list item is rendered per reward');
  present(rewardFn, /createElement\(\s*['"]li['"]\s*\)/, 'each reward becomes a list item');
  present(
    rewardFn,
    /textContent|escapeXml/,
    'dynamic reward text uses the safe textContent/escapeXml boundary'
  );
  present(rewardFn, /hidden\s*=\s*!/, 'the reward panel is hidden when there are no rewards');
  present(rewardFn, /row\.date/, 'each reward shows its date');
  present(rewardFn, /inr\(\s*row\.amount\s*\)/, 'each reward shows its rupee amount');
  present(rewardFn, /\bblock\b/, 'each reward shows its block');
  present(rewardFn, /\bordinal\b/, 'each reward shows its ordinal');
  present(
    rewardFn,
    /studentName\s*\|\|\s*studentId|studentId/,
    'each reward shows the child name or id'
  );
  present(rewardFn, /sessionId/, 'each reward shows its session id');

  /* ---------- trainer client: chart and fallback ---------- */
  const trendFn = (app.match(
    /function\s+renderPayoutTrend\s*\([^)]*\)[\s\S]*?(?=function\s+renderMetrics\b)/i
  ) || [''])[0];
  ok(trendFn.length > 0, 'app.js still defines renderPayoutTrend');
  present(
    trendFn,
    /renderContinuityRewards\s*\(\s*payout\s*\)/,
    'renderPayoutTrend calls renderContinuityRewards'
  );
  present(
    trendFn,
    /renderFounderPenalties\s*\(\s*payout\s*\)/,
    'renderPayoutTrend still calls renderFounderPenalties'
  );
  present(trendFn, /point\s*\.\s*up/, 'the chart reads point.up');
  present(trendFn, /point\s*\.\s*down/, 'the chart reads point.down');
  present(trendFn, /point\s*\.\s*index/, 'the chart reads point.index');
  present(trendFn, /point\s*\.\s*reward/, 'the chart reads point.reward');
  present(trendFn, /point\s*\.\s*fine/, 'the chart reads point.fine');
  present(trendFn, /point\s*\.\s*net/, 'the chart reads point.net');
  present(trendFn, /point\s*\.\s*date/, 'the tooltip reads the point date');
  present(trendFn, /point\s*\.\s*cumulative/, 'the chart keeps the legacy cumulative field');
  present(
    trendFn,
    /indexValue\s*!==\s*null\s*\?\s*indexValue\s*:\s*cumulative/,
    'the index line falls back to cumulative when index is absent'
  );
  present(trendFn, /class="tc-bar-up"/, 'up moves render with the green bar class');
  present(trendFn, /class="tc-bar-down"/, 'down moves render with the red bar class');
  present(trendFn, /tc-index-line/, 'the running index line has its own class');
  present(trendFn, /tc-index-dot/, 'the index line has its own dot class');
  present(trendFn, /Your winning index/, 'the latest label uses honest celebratory copy');
  present(
    trendFn,
    /payoutTrendHeadline[\s\S]{0,200}winning index this period/,
    'the headline follows the index when present'
  );
  present(trendFn, /tc-grid/, 'the chart keeps its grid');
  present(trendFn, /tc-base/, 'the chart keeps its baseline');
  present(trendFn, /tc-axis/, 'the chart keeps its axis labels');
  present(trendFn, /tc-bar-daily/, 'legacy daily bar remains for older statements');
  present(trendFn, /tc-bar-cumulative/, 'legacy cumulative bar remains for older statements');
  present(trendFn, /escapeXml\s*\(/, 'chart text stays escaped');
  ['up', 'down', 'net', 'reward', 'fine'].forEach(function (field) {
    present(trendFn, new RegExp('·\\s*' + field + '\\s*[\'"]'), 'the tooltip names ' + field);
  });
  present(app, /founderPenalties[\s\S]{0,500}reason/, 'founder penalty reasons are still rendered');
  present(app, /No reason supplied/, 'the founder reason fallback is untouched');
  present(app, /function\s+isTrainerDesk/, 'the trainer-only desk gate is untouched');
  present(
    app,
    /params\.get\(\s*['"]role['"]\s*\)\s*!==\s*['"]student['"]/,
    'student roles are still refused the pay desk'
  );

  /* ---------- stylesheet: tokens only ---------- */
  const upRule = rule(cssRaw, '.tc-bar-up');
  const downRule = rule(cssRaw, '.tc-bar-down');
  const indexRule = rule(cssRaw, '.tc-index-line');
  const dotRule = rule(cssRaw, '.tc-index-dot');
  const hex = /#(?:[0-9a-f]{3}|[0-9a-f]{6})\b/i;
  present(upRule, /var\(--teal\)/, 'up bars use the teal token');
  ok(upRule.length > 0 && !hex.test(upRule), 'up bars use no raw hex colour');
  present(downRule, /var\(--danger\)/, 'down bars use the danger token');
  ok(downRule.length > 0 && !hex.test(downRule), 'down bars use no raw hex colour');
  present(indexRule, /var\(--ink\)/, 'the index line uses the ink token');
  ok(indexRule.length > 0 && !hex.test(indexRule), 'the index line uses no raw hex colour');
  present(dotRule, /var\(--teal\)/, 'index dots use the teal token');
  ok(dotRule.length > 0 && !hex.test(dotRule), 'index dots use no raw hex colour');
  present(css, /legend-up\s*\{\s*background\s*:\s*var\(--teal\)/, 'up legend swatch uses teal');
  present(
    css,
    /legend-down\s*\{\s*background\s*:\s*var\(--danger\)/,
    'down legend swatch uses danger'
  );
  present(css, /legend-index\s*\{\s*background\s*:\s*var\(--ink\)/, 'index legend swatch uses ink');
  present(
    css,
    /continuity-rewards-note\s*\{[\s\S]{0,300}var\(--line-soft\)/,
    'the reward panel keeps the quiet Paper & Ink surface'
  );
  present(
    css,
    /continuity-rewards-note\[hidden\]\s*\{\s*display\s*:\s*none\s*;?\s*\}/,
    'the reward panel stays hidden until records arrive'
  );
  present(
    css,
    /continuity-rewards-note li\s*\{[\s\S]{0,200}var\(--mono\)/,
    'reward rows keep the compact mono ledger style'
  );

  /* ---------- topic-check pay waiver copy ---------- */
  present(app, /All topic checks signed/, 'the pay deck names the signed-check state');
  present(
    app,
    /you may end the class now and keep full session pay/,
    'a fully signed plan tells the trainer that ending early keeps full pay'
  );
  present(app, /topicChecksComplete/, 'the pay deck reads the server-owned topic-check gate');

  /* ---------- privacy and safety invariants ---------- */
  [
    ['trainer/index.html', htmlRaw],
    ['trainer/app.js', appRaw],
    ['trainer/sections.css', cssRaw],
  ].forEach(function (entry) {
    const name = entry[0];
    const source = entry[1];
    absent(source, /sessionStorage/i, name + ' never uses sessionStorage');
    absent(source, /<\s*iframe\b/i, name + ' never embeds an iframe');
    absent(
      source,
      /\b(?:authToken|accessToken|token|password)\s*[:=]\s*['"][^'"]{4,}['"]/i,
      name + ' has no token or password literal'
    );
    absent(source, /\bbearer\s+[A-Za-z0-9._-]{12,}/i, name + ' has no bearer credential');
    absent(source, /\bguaranteed\s+(?:return|income|payout)\b/i, name + ' never promises a return');
    absent(
      source,
      /\b(?:stock\s+market|share\s+price|trading\s+account)\b/i,
      name + ' never implies stock trading'
    );
    absent(
      source,
      /\b(?:students?|children|your child)\s+(?:will\s+)?(?:earn|are paid|get paid|receive pay)\b/i,
      name + ' has no student-facing pay copy'
    );
  });

  absent(htmlRaw, /href\s*=\s*["']#["']/i, 'trainer markup has no placeholder hash links');
  absent(
    appRaw,
    /setAttribute\s*\(\s*['"]href['"]\s*,\s*['"]#['"]|\.href\s*=\s*['"]#['"]/,
    'the trainer client never writes a placeholder hash link'
  );
  present(
    app,
    /\$\$\(\s*['"]a\[href="#"\]\s*['"]\s*\)/,
    'the existing placeholder-link guard is kept intact'
  );
  ok(
    (appRaw.match(/href="#"/g) || []).length === 1,
    'the only href-# reference is the existing guard'
  );
  present(html, /id="searchOverlay"/, 'the console overlay is still present');

  console.log('trainerPayInsights: ' + checks + ' assertions passed');
}

try {
  main();
} catch (error) {
  console.error(error && error.stack ? error.stack : error);
  process.exitCode = 1;
}
