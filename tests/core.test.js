/* اختبارات آلية ببيانات مصطنعة واضحة فقط — لا بيانات عميل حقيقية */
const assert = require('assert');
const C = require('../assets/core.js');
let passed = 0;
function t(name, fn) { fn(); passed++; console.log('✓', name); }

const state = {
  settings: { partners: [{id:'a',name:'شريك اختبار أ',pct:60},{id:'b',name:'شريك اختبار ب',pct:40}] },
  income: [{date:'2030-01-05',cash:6000,card:4000,unclassified:0,amount:10000},{date:'2030-01-20',amount:5000},{date:'2030-02-03',cash:2000,card:0,amount:2000,archived:true}],
  expenses: [{date:'2030-01-10',desc:'مصروف اختبار',amount:1000},{date:null,year:2030,month:1,desc:'بلا يوم',amount:500}],
  fixed: [{name:'بند اختبار',annual:12000},{name:'فارغ',annual:null},{name:'مؤرشف',annual:99999,archived:true}],
  workers: [{name:'عامل اختبار',costs:{salary:24000,passport:1200},iqamaExpiry:'2030-01-20'}],
  distributions: []
};
t('مجموع النسب', () => assert.strictEqual(C.partnersPctTotal(state.settings.partners), 100));
t('الثابتة الشهرية (محل+عمال)÷12', () => assert.strictEqual(C.fixedMonthlyTotal(state), (12000+25200)/12));
t('ملخص الشهر: دخل ومتغيرة وصافي', () => {
  const s = C.monthSummary(state, 2030, 1);
  assert.strictEqual(s.income, 15000); assert.strictEqual(s.incomeCash, 6000);
  assert.strictEqual(s.incomeCard, 4000); assert.strictEqual(s.incomeUnclassified, 5000);
  assert.strictEqual(s.variable, 1500);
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
t('ملخص السنة نقدًا وشبكة وغير مصنّف', () => { const y = C.yearSummary(state, 2030);
  assert.strictEqual(y.income, 15000); assert.strictEqual(y.incomeCash, 6000);
  assert.strictEqual(y.incomeCard, 4000); assert.strictEqual(y.incomeUnclassified, 5000);
  assert.strictEqual(y.net, 10400); });
t('قيد قديم بمبلغ واحد غير مصنّف لا يُخترع تصنيفه', () => {
  assert.deepStrictEqual(C.incomeParts({amount:750}),
    {cash:0,card:0,unclassified:750,total:750,classified:false});
  assert.strictEqual(C.incomeTotal({cash:100,card:50,amount:999}), 150);
});
t('تحقق الدخل: نقد فقط وشبكة فقط وكليهما ورفض الصفر والسالب', () => {
  assert.deepStrictEqual(C.validateIncome('250',''),
    {ok:true,cash:250,card:0,unclassified:0,amount:250,total:250});
  assert.strictEqual(C.validateIncome('', '300').total, 300);
  assert.strictEqual(C.validateIncome('100','50').total, 150);
  assert.strictEqual(C.validateIncome('','').ok, false);
  assert.strictEqual(C.validateIncome('0','0').code, 'INC-01');
  assert.strictEqual(C.validateIncome('-1','50').code, 'INC-04');
  assert.strictEqual(C.validateIncome('abc','50').ok, false);
});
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
  assert.strictEqual(p.totals.income, 700); assert.strictEqual(p.totals.incomeUnclassified, 700);
  assert.strictEqual(p.income[0].cash, 0); assert.strictEqual(p.income[0].card, 0);
  assert.strictEqual(p.totals.expenses, 300);
  assert.strictEqual(p.expenses[0].date, null); assert.strictEqual(p.expenses[0].month, 1);
  assert.strictEqual(p.totals.fixedMonthly, (1200+24000)/12);
});
t('استيراد بعمودي نقدًا وشبكة', () => {
  const sheets = { 'الدخل اليومي': [
    ['التاريخ','نقدًا','شبكة','ملاحظة'],
    ['2030-03-01', 400, 600, 'اختبار'],
    ['2030-03-02', 250, '', ''],
    ['2030-03-03', '', 150, '']
  ]};
  const p = C.parseWorkbook(sheets, 2030);
  assert.strictEqual(p.counts.income, 3);
  assert.strictEqual(p.totals.incomeCash, 650); assert.strictEqual(p.totals.incomeCard, 750);
  assert.strictEqual(p.totals.incomeUnclassified, 0); assert.strictEqual(p.totals.income, 1400);
  assert.strictEqual(p.income[0].amount, 1000);
});
t('استيراد شبكة أشهر بصفّي نقدًا وشبكة', () => {
  const inc = []; inc[5] = [null,'نقدًا']; inc[6] = [null,'شبكة'];
  inc[5][3] = 200; inc[6][3] = 300;
  const p = C.parseWorkbook({ 'الدخل اليومي': inc }, 2030);
  assert.strictEqual(p.counts.income, 1);
  assert.strictEqual(p.income[0].cash, 200); assert.strictEqual(p.income[0].card, 300);
  assert.strictEqual(p.income[0].amount, 500);
});
t('استيراد فارغ لا يخترع بيانات', () => {
  const p = C.parseWorkbook({}, 2030);
  assert.deepStrictEqual(p.counts, {income:0,expenses:0,fixed:0,workers:0});
});
console.log('\n' + passed + '/' + passed + ' اختبارًا ناجحًا');
