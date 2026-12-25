/* اختبارات آلية ببيانات مصطنعة واضحة فقط — لا بيانات عميل حقيقية */
const assert = require('assert');
const C = require('../assets/core.js');
let passed = 0;
function t(name, fn) { fn(); passed++; console.log('✓', name); }

const state = {
  settings: { partners: [{id:'a',name:'شريك اختبار أ',pct:60},{id:'b',name:'شريك اختبار ب',pct:40}] },
  income: [{date:'2030-01-05',amount:10000},{date:'2030-01-20',amount:5000},{date:'2030-02-03',amount:2000,archived:true}],
  expenses: [{date:'2030-01-10',desc:'مصروف اختبار',amount:1000},{date:null,year:2030,month:1,desc:'بلا يوم',amount:500}],
  fixed: [{name:'بند اختبار',annual:12000},{name:'فارغ',annual:null},{name:'مؤرشف',annual:99999,archived:true}],
  workers: [{name:'عامل اختبار',costs:{salary:24000,passport:1200},iqamaExpiry:'2030-01-20'}],
  distributions: []
};
t('مجموع النسب', () => assert.strictEqual(C.partnersPctTotal(state.settings.partners), 100));
t('الثابتة الشهرية (محل+عمال)÷12', () => assert.strictEqual(C.fixedMonthlyTotal(state), (12000+25200)/12));
t('ملخص الشهر: دخل ومتغيرة وصافي', () => {
  const s = C.monthSummary(state, 2030, 1);
  assert.strictEqual(s.income, 15000); assert.strictEqual(s.variable, 1500);
  assert.strictEqual(s.fixed, 3100); assert.strictEqual(s.net, 10400); assert.strictEqual(s.cashBox, 10400);
});
t('شهر بلا دخل: لا ثابتة والمؤرشف خارج الحساب', () => {
  const s = C.monthSummary(state, 2030, 2);
  assert.strictEqual(s.income, 0); assert.strictEqual(s.fixed, 0); assert.strictEqual(s.net, 0);
});
t('حصص الشركاء من الصافي', () => {
  const sh = C.sharesFor(state, 10400);
  assert.strictEqual(sh[0].amount, 6240); assert.strictEqual(sh[1].amount, 4160);
});
t('ملخص السنة', () => { const y = C.yearSummary(state, 2030);
  assert.strictEqual(y.income, 15000); assert.strictEqual(y.net, 10400); });
t('تنبيه إقامة قبل 30 يومًا', () => {
  const a = C.iqamaAlerts(state, '2030-01-01');
  assert.strictEqual(a.length, 1); assert.strictEqual(a[0].days, 19);
  assert.strictEqual(C.iqamaAlerts(state, '2029-01-01').length, 0);
});
t('استيراد عام ببنية مشابهة (بيانات مصطنعة)', () => {
  const sheets = { 'الدخل اليومي': [], 'المصاريف اليومية': [], 'المصاريف الثابتة': [], 'مصاريف العمال': [] };
  sheets['الدخل اليومي'][6] = []; sheets['الدخل اليومي'][6][3] = 700; // يناير يوم 1
  sheets['المصاريف اليومية'][10] = [null,null,null,'بيان اختبار',300];
  sheets['المصاريف الثابتة'][6] = [null,null,'بند اختبار',1200];
  sheets['مصاريف العمال'][2] = []; sheets['مصاريف العمال'][2][7] = 'عامل اختبار';
  sheets['مصاريف العمال'][4] = []; sheets['مصاريف العمال'][4][7] = 24000;
  const p = C.parseWorkbook(sheets, 2030);
  assert.deepStrictEqual(p.counts, {income:1,expenses:1,fixed:1,workers:1});
  assert.strictEqual(p.totals.income, 700); assert.strictEqual(p.totals.expenses, 300);
  assert.strictEqual(p.expenses[0].date, null); assert.strictEqual(p.expenses[0].month, 1);
  assert.strictEqual(p.totals.fixedMonthly, (1200+24000)/12);
});
t('استيراد فارغ لا يخترع بيانات', () => {
  const p = C.parseWorkbook({}, 2030);
  assert.deepStrictEqual(p.counts, {income:0,expenses:0,fixed:0,workers:0});
});
console.log('\n' + passed + '/' + passed + ' اختبارًا ناجحًا');
