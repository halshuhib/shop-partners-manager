/* اختبارات إقلاع المدير والمزامنة الآمنة — بيانات مصطنعة واضحة فقط */
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const C = require('../assets/core.js');
let passed = 0;
function t(name, fn) { fn(); passed++; console.log('✓', name); }
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

t('إعدادات فارغة لا تُفعّل مزامنة', () => {
  assert.strictEqual(C.validFirebaseConfig({apiKey:'',authDomain:'',projectId:''}), false);
  assert.strictEqual(C.effectiveFirebaseConfig({apiKey:'',authDomain:'',projectId:''}, null, false), null);
});
t('المضمّنة تعمل دون لصق العميل', () => {
  const embedded = {apiKey:'k', authDomain:'d', projectId:'p'};
  assert.strictEqual(C.effectiveFirebaseConfig(embedded, null, false), embedded);
});
t('تجاوز المدير يتقدم على المضمّنة', () => {
  const embedded = {apiKey:'k1', authDomain:'d1', projectId:'p1'};
  const override = {apiKey:'k2', authDomain:'d2', projectId:'p2'};
  assert.strictEqual(C.effectiveFirebaseConfig(embedded, override, false), override);
});
t('إيقاف الجهاز يلغي المضمّنة والتجاوز', () => {
  const cfg = {apiKey:'k', authDomain:'d', projectId:'p'};
  assert.strictEqual(C.effectiveFirebaseConfig(cfg, cfg, true), null);
});
t('غريب بلا عضوية: بانتظار التفعيل لا مدير', () => {
  assert.strictEqual(C.activationDecision(null, 'uid-stranger', {managerUid:'uid-manager'}), 'pending');
});
t('المطابق لـ bootstrap وحده ينشئ عضوية مدير', () => {
  assert.strictEqual(C.activationDecision(null, 'uid-manager', {managerUid:'uid-manager'}), 'bootstrap-manager');
});
t('غياب bootstrap: لا مدير لأي أحد', () => {
  assert.strictEqual(C.activationDecision(null, 'uid-manager', null), 'bootstrap-missing');
  assert.strictEqual(C.activationDecision(null, 'uid-manager', {}), 'bootstrap-missing');
});
t('عضو فاعل يدخل، والمؤرشف لا يدخل', () => {
  assert.strictEqual(C.activationDecision({role:'partner'}, 'u1', null), 'active');
  assert.strictEqual(C.activationDecision({role:'manager'}, 'u2', null), 'active');
  assert.strictEqual(C.activationDecision({role:'partner', archived:true}, 'u1', null), 'archived');
  assert.strictEqual(C.activationDecision({role:'manager', archived:true}, 'u2', null), 'archived');
});
t('عضوية بدور غير معروف: بانتظار التفعيل', () => {
  assert.strictEqual(C.activationDecision({role:'admin'}, 'u3', {managerUid:'u3'}), 'pending');
});
t('القواعد: bootstrap قراءة للمسجلين وكتابة ممنوعة من العميل', () => {
  const rules = read('docs/firestore.rules');
  assert.ok(rules.includes('match /system/bootstrap'));
  assert.ok(/match \/system\/bootstrap \{[^}]*allow read: if signedIn\(\);[^}]*allow write: if false;/s.test(rules));
});
t('القواعد: إنشاء مدير ذاتيًا مقيد بمطابقة managerUid', () => {
  const rules = read('docs/firestore.rules');
  assert.ok(rules.includes("get(bootstrapPath()).data.get('managerUid', '') == request.auth.uid"));
  assert.ok(rules.includes('isBootstrapManager() && request.auth.uid == uid'));
  assert.ok(!rules.includes("request.resource.data.role == 'manager' || isManager()"));
});
t('القواعد: بقية العضويات للمدير، لا حذف، ولا أرشفة ذاتية للمدير', () => {
  const rules = read('docs/firestore.rules');
  assert.ok(rules.includes("isManager() && request.resource.data.get('role', '') in ['manager', 'partner']"));
  assert.ok(/match \/members\/\{uid\} \{[\s\S]*allow delete: if false;/.test(rules));
  assert.ok(rules.includes("request.resource.data.get('archived', false) == true"));
});
t('القواعد: المؤرشف وغير المسجل بلا وصول', () => {
  const rules = read('docs/firestore.rules');
  assert.ok(rules.includes("member().get('archived', false) != true"));
  assert.ok(rules.includes('match /{document=**} { allow read, write: if false; }'));
});
t('الواجهة: لا مدير تلقائي وشاشة انتظار تفعيل بالمعرّف', () => {
  const app = read('assets/app.js');
  assert.ok(!app.includes('أول حساب يدخل يصبح المدير'));
  assert.ok(!app.includes('أول دخول للمدير يربط حسابه كمدير'));
  assert.ok(app.includes('بانتظار التفعيل'));
  assert.ok(app.includes('حسابك غير مفعّل بعد، اطلب من المدير منحك الدور'));
  assert.ok(app.includes('pendingActivation'));
});
t('الإعدادات: إدارة أعضاء المزامنة للمدير', () => {
  const app = read('assets/app.js');
  ['أعضاء المزامنة','إضافة العضو وتفعيله','أرشفة العضوية','حفظ صلاحيات الأعضاء','nmUid']
    .forEach(x => assert.ok(app.includes(x), x));
});
t('config.js مضمّن ومحمّل قبل app.js، والإصدار v0.1.2', () => {
  const cfg = read('assets/config.js');
  assert.ok(/apiKey: '[^']+'/.test(cfg) && /projectId: '[^']+'/.test(cfg));
  const index = read('index.html');
  assert.ok(index.indexOf('assets/config.js') < index.indexOf('assets/app.js'));
  assert.ok(index.includes('v0.1.2'));
});
t('إنشاء حساب جديد: زر سحابي فقط ونموذج بعينين وسياسة معلنة', () => {
  const app = read('assets/app.js');
  assert.ok(app.includes("id=\"liSignup\">إنشاء حساب جديد</button>"));
  assert.ok(app.includes('function renderSignup()'));
  assert.ok(app.includes("pwField('rgPass'") && app.includes("pwField('rgPass2'"));
  assert.ok(app.includes('سياسة كلمة المرور: 8 أحرف على الأقل'));
  assert.ok(app.includes('رجوع إلى تسجيل الدخول'));
  // الزر داخل فرع effectiveFirebaseConfig فلا يظهر في الوضع المحلي
  assert.ok(/effectiveFirebaseConfig\(\) \? '<button[^']*liSignup/.test(app));
});
t('إنشاء الحساب لا يمنح دورًا وينتهي بانتظار التفعيل', () => {
  const app = read('assets/app.js');
  const seg = app.slice(app.indexOf('async function cloudSignup'), app.indexOf('async function loadCloudData'));
  assert.ok(seg.includes('createUserWithEmailAndPassword(email, pass)'));
  assert.ok(seg.includes("pendingActivation = { email, uid: cred.user.uid, reason: 'pending' }"));
  assert.ok(seg.includes('signOut()'));
  assert.ok(!seg.includes("collection('members')") && !seg.includes('role'));
});
t('أخطاء إنشاء الحساب عربية برموز: مكرر وضعيفة وبريد وتأكيد', () => {
  const app = read('assets/app.js');
  ['AUTH-20','AUTH-21','AUTH-22','AUTH-23','auth/email-already-in-use','auth/weak-password','auth/invalid-email']
    .forEach(x => assert.ok(app.includes(x), x));
});
console.log('\n' + passed + '/' + passed + ' اختبار أمان ناجحًا');
